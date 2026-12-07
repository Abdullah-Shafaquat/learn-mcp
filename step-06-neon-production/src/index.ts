import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { getAuth } from "./auth";
import { resolveIdentity, type Identity } from "./identity";
import { consentPage, signInPage, signUpPage } from "./pages";

type TextContent = { type: "text"; text: string };
type ToolSuccessResult<T extends Record<string, unknown>> = { content: [TextContent]; structuredContent: T };
type ToolErrorResult = { isError: true; content: [TextContent] };

function success<T extends Record<string, unknown>>(_summary: string, structuredContent: T): ToolSuccessResult<T> {
  return { content: [{ type: "text", text: JSON.stringify(structuredContent, null, 2) }], structuredContent };
}
function failure(text: string): ToolErrorResult {
  return { isError: true, content: [{ type: "text", text }] };
}
function failureFromError(error: unknown, action: string): ToolErrorResult {
  const detail = error instanceof Error ? error.message : String(error);
  return failure(`${action} failed: ${detail}. Try again.`);
}

const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "orders_per_month",
  "average_order_value",
  "customers_by_city",
  "product_sales_count",
  "recent_orders",
  "revenue_by_customer",
]);
type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

type DbEnv = Env & { DATABASE_URL?: string; HYPERDRIVE?: { connectionString: string } };
type SqlClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> };

function getConnectionString(env: DbEnv): string {
  const value = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!value) throw new Error("Database connection is not configured. Set HYPERDRIVE binding or DATABASE_URL.");
  return value;
}

async function withTenant<T>(env: DbEnv, orgId: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
  const mod = await import("pg");
  const client = new mod.Client({ connectionString: getConnectionString(env) });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client as unknown as SqlClient);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    await client.end();
  }
}
async function runBusinessQuestion(client: SqlClient, question: BusinessQuestion): Promise<{ rows: unknown[] }> {
  const q = async (text: string, values: unknown[] = []) => (await client.query(text, values)).rows as unknown[];
  switch (question) {
    case "monthly_revenue":
      return { rows: await q(`SELECT date_trunc('month', o.order_date) AS month, sum(oi.quantity * oi.unit_price) AS revenue
        FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        GROUP BY 1 ORDER BY 1`) };
    case "top_products":
      return { rows: await q(`SELECT p.name, sum(oi.quantity) AS units_sold, sum(oi.quantity * oi.unit_price) AS revenue
        FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        GROUP BY p.product_id, p.name ORDER BY revenue DESC LIMIT 10`) };
    case "top_customers":
      return { rows: await q(`SELECT c.name, c.email, sum(oi.quantity * oi.unit_price) AS revenue
        FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        GROUP BY c.customer_id, c.name, c.email ORDER BY revenue DESC LIMIT 10`) };
    case "revenue_by_category":
      return { rows: await q(`SELECT cat.name AS category, sum(oi.quantity * oi.unit_price) AS revenue
        FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
        GROUP BY cat.category_id, cat.name ORDER BY revenue DESC`) };
    case "orders_per_month":
      return { rows: await q(`SELECT date_trunc('month', order_date) AS month, count(*) AS orders FROM orders GROUP BY 1 ORDER BY 1`) };
    case "average_order_value":
      return { rows: await q(`SELECT avg(order_total) AS average_order_value FROM (
        SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS order_total
        FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        GROUP BY o.order_id) t`) };
    case "customers_by_city":
      return { rows: await q(`SELECT city, count(*) AS customer_count FROM customers GROUP BY city ORDER BY customer_count DESC, city ASC`) };
    case "product_sales_count":
      return { rows: await q(`SELECT p.name, count(DISTINCT oi.order_id) AS orders_with_product
        FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        GROUP BY p.product_id, p.name ORDER BY orders_with_product DESC`) };
    case "recent_orders":
      return { rows: await q(`SELECT o.order_id, o.order_date, c.name AS customer_name, sum(oi.quantity * oi.unit_price) AS total
        FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        GROUP BY o.order_id, o.order_date, c.name ORDER BY o.order_date DESC LIMIT 10`) };
    case "revenue_by_customer":
      return { rows: await q(`SELECT c.name, c.email, sum(oi.quantity * oi.unit_price) AS revenue
        FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        GROUP BY c.customer_id, c.name, c.email ORDER BY revenue DESC`) };
  }
}

function createServer(env: DbEnv, identity: Identity) {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0" });
  const orgId = identity.orgId;

  server.registerTool(
    "describe_schema",
    {
      description: "Describe the normalized sales schema (tables, columns, keys) for the current company's data model. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ schema: z.object({ tables: z.array(z.object({ name: z.string(), columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })), primaryKey: z.array(z.string()), foreignKeys: z.array(z.object({ column: z.string(), references: z.string() })) })) }) }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const tables = (await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('customers','categories','products','orders','order_items') ORDER BY table_name`)).rows as Array<{ table_name: string }>;
          const out: Array<{ name: string; columns: Array<{ name: string; type: string; nullable: boolean }>; primaryKey: string[]; foreignKeys: Array<{ column: string; references: string }> }> = [];
          for (const t of tables) {
            const cols = (await client.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [t.table_name])).rows as Array<{ column_name: string; data_type: string; is_nullable: string }>;
            const pkRows = (await client.query(`SELECT kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema WHERE tc.table_schema='public' AND tc.table_name=$1 AND tc.constraint_type='PRIMARY KEY' ORDER BY kcu.ordinal_position`, [t.table_name])).rows as Array<{ column_name: string }>;
            const fkRows = (await client.query(`SELECT kcu.column_name, ccu.table_name AS foreign_table_name, ccu.column_name AS foreign_column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name=tc.constraint_name AND ccu.table_schema=tc.table_schema WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public' AND tc.table_name=$1 ORDER BY kcu.ordinal_position`, [t.table_name])).rows as Array<{ column_name: string; foreign_table_name: string; foreign_column_name: string }>;
            out.push({ name: t.table_name, columns: cols.map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })), primaryKey: pkRows.map((r) => r.column_name), foreignKeys: fkRows.map((r) => ({ column: r.column_name, references: `${r.foreign_table_name}.${r.foreign_column_name}` })) });
          }
          const lines = out.map((t) => `- ${t.name}: ${t.columns.map((c) => `${c.name}:${c.type}${c.nullable ? "?" : ""}`).join(", ")}${t.primaryKey.length ? ` PK(${t.primaryKey.join(", ")})` : ""}${t.foreignKeys.length ? ` FK(${t.foreignKeys.map((f) => `${f.column}->${f.references}`).join(", ")})` : ""}`);
          return success(`Described the public sales schema tables.\n${lines.join("\n")}`, { schema: { tables: out } });
        });
      } catch (error) { return failureFromError(error, "Describing schema"); }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description: "Answer one of ten named sales questions for the signed-in company's data using fixed, parameterized SQL. Never accepts raw SQL.",
      inputSchema: z.object({ question: businessQuestionSchema }),
      outputSchema: z.object({ question: businessQuestionSchema, rows: z.array(z.unknown()) }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const result = await runBusinessQuestion(client, question);
          return success(`Answered: ${question}\nRows: ${result.rows.length}`, { question, rows: result.rows });
        });
      } catch (error) { return failureFromError(error, "Running business question"); }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description: "Compare the same named business question against the flat staging table and the normalized sales tables. Read-only and tenant-scoped.",
      inputSchema: z.object({ question: businessQuestionSchema }),
      outputSchema: z.object({ question: businessQuestionSchema, normalized: z.array(z.unknown()), flat: z.array(z.unknown()), notes: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const normalized = await runBusinessQuestion(client, question);
          let flatRows: unknown[] = [];
          let notes = "Flat query ran against staging.flat_sales scoped by the current tenant. Compare results: the flat table repeats facts and can show update/delete/insert anomalies; normalized tables keep each fact once.";
          try {
            const q = async (text: string) => (await client.query(text)).rows as unknown[];
            switch (question) {
              case "monthly_revenue": flatRows = await q(`SELECT date_trunc('month', order_date) AS month, sum(quantity * unit_price_at_sale) AS revenue FROM staging.flat_sales GROUP BY 1 ORDER BY 1`); break;
              case "top_products": flatRows = await q(`SELECT product_name, sum(quantity) AS units_sold, sum(quantity * unit_price_at_sale) AS revenue FROM staging.flat_sales GROUP BY product_name ORDER BY revenue DESC LIMIT 10`); break;
              case "top_customers":
              case "revenue_by_customer": flatRows = await q(`SELECT customer_name, customer_email, sum(quantity * unit_price_at_sale) AS revenue FROM staging.flat_sales GROUP BY customer_name, customer_email ORDER BY revenue DESC`); break;
              case "revenue_by_category": flatRows = await q(`SELECT category_name AS category, sum(quantity * unit_price_at_sale) AS revenue FROM staging.flat_sales GROUP BY category_name ORDER BY revenue DESC`); break;
              case "orders_per_month": flatRows = await q(`SELECT date_trunc('month', order_date) AS month, count(DISTINCT order_id) AS orders FROM staging.flat_sales GROUP BY 1 ORDER BY 1`); break;
              case "average_order_value": flatRows = await q(`SELECT avg(order_total) AS average_order_value FROM (SELECT order_id, sum(quantity * unit_price_at_sale) AS order_total FROM staging.flat_sales GROUP BY order_id) t`); break;
              case "customers_by_city": flatRows = await q(`SELECT customer_city AS city, count(DISTINCT customer_email) AS customer_count FROM staging.flat_sales GROUP BY customer_city ORDER BY customer_count DESC, city ASC`); break;
              case "product_sales_count": flatRows = await q(`SELECT product_name, count(DISTINCT order_id) AS orders_with_product FROM staging.flat_sales GROUP BY product_name ORDER BY orders_with_product DESC`); break;
              case "recent_orders": flatRows = await q(`SELECT order_id, order_date, customer_name, sum(quantity * unit_price_at_sale) AS total FROM staging.flat_sales GROUP BY order_id, order_date, customer_name ORDER BY order_date DESC LIMIT 10`); break;
              default: notes = "No flat comparison implemented for this question; showing normalized results only.";
            }
          } catch {
            notes = "staging.flat_sales is not available. Showing normalized results.";
          }
          return success(`Compared ${question} across designs.\nNormalized rows: ${normalized.rows.length}\nFlat rows: ${flatRows.length}\nNotes: ${notes}`, { question, normalized: normalized.rows, flat: flatRows, notes });
        });
      } catch (error) { return failureFromError(error, "Comparing designs"); }
    },
  );

  server.registerTool(
    "list_orders",
    {
      description: "List recent orders for the signed-in company with totals. Read-only, paginated, tenant-scoped.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(10), offset: z.number().int().min(0).default(0) }),
      outputSchema: z.object({ orders: z.array(z.object({ order_id: z.string(), order_date: z.string(), customer_name: z.string(), total: z.string() })), limit: z.number(), offset: z.number(), hasMore: z.boolean() }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit, offset }) => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const rows = (await client.query(`SELECT o.order_id, o.order_date::text AS order_date, c.name AS customer_name, sum(oi.quantity * oi.unit_price)::text AS total
            FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id
            JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
            GROUP BY o.order_id, o.order_date, c.name ORDER BY o.order_date DESC, o.order_id DESC LIMIT $1 OFFSET $2`, [limit + 1, offset])).rows as Array<{ order_id: string; order_date: string; customer_name: string; total: string }>;
          const hasMore = rows.length > limit;
          const orders = hasMore ? rows.slice(0, limit) : rows;
          return success(`Listed ${orders.length} order(s).${hasMore ? " More results available." : ""}`, { orders, limit, offset, hasMore });
        });
      } catch (error) { return failureFromError(error, "Listing orders"); }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      description: "Get a sales summary for the signed-in company: total revenue, order count, average order value, and top product. Read-only and tenant-scoped.",
      inputSchema: z.object({}),
      outputSchema: z.object({ summary: z.object({ total_revenue: z.string().nullable(), order_count: z.number(), average_order_value: z.string().nullable(), top_product: z.string().nullable() }) }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const totals = (await client.query(`SELECT COALESCE(sum(order_total),0)::text AS total_revenue, count(*)::int AS order_count, avg(order_total)::text AS average_order_value FROM (SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS order_total FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id GROUP BY o.order_id) t`)).rows[0] as { total_revenue: string; order_count: number; average_order_value: string | null };
          const top = (await client.query(`SELECT p.name FROM order_items oi JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id GROUP BY p.product_id, p.name ORDER BY sum(oi.quantity * oi.unit_price) DESC LIMIT 1`)).rows[0] as { name: string } | undefined;
          const summary = { total_revenue: totals.total_revenue, order_count: totals.order_count, average_order_value: totals.average_order_value, top_product: top?.name ?? null };
          return success(`Sales summary: revenue ${summary.total_revenue}, orders ${summary.order_count}, average ${summary.average_order_value ?? "0"}, top product ${summary.top_product ?? "none"}.`, { summary });
        });
      } catch (error) { return failureFromError(error, "Getting sales summary"); }
    },
  );

  server.registerTool(
    "create_order",
    {
      description: "Create a new order for an existing customer in the signed-in company. Transactional: inserts the order and all items together, snapshots product prices, and rolls back on any error.",
      inputSchema: z.object({
        customer_id: z.string().min(1),
        order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        items: z.array(z.object({ product_id: z.string().min(1), quantity: z.number().int().min(1).max(1000) })).min(1).max(50),
      }),
      outputSchema: z.object({ order: z.object({ order_id: z.string(), customer_id: z.string(), order_date: z.string(), item_count: z.number(), total: z.string() }) }),
    },
    async ({ customer_id, order_date, items }) => {
      try {
        return await withTenant(env, orgId, async (client) => {
          const customer = (await client.query(`SELECT customer_id::text AS customer_id FROM customers WHERE customer_id=$1::bigint`, [customer_id])).rows[0] as { customer_id: string } | undefined;
          if (!customer) return failure("Customer not found for this company. Check customer_id.");
          const productIds = [...new Set(items.map((i) => i.product_id))];
          const products = (await client.query(`SELECT product_id::text AS product_id, catalog_price::text AS catalog_price FROM products WHERE product_id = ANY($1::bigint[])`, [productIds])).rows as Array<{ product_id: string; catalog_price: string }>;
          const priceById = new Map(products.map((p) => [p.product_id, p.catalog_price]));
          const missing = productIds.find((id) => !priceById.has(id));
          if (missing) return failure(`Product not found for this company: ${missing}.`);
          const orderId = String(Date.now()) + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
          await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2::bigint,$3::bigint,$4::date)`, [orgId, orderId, customer_id, order_date]);
          let total = 0;
          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const lineNo = i + 1;
            const unitPrice = priceById.get(item.product_id)!;
            await client.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2::bigint,$3,$4::bigint,$5,$6::numeric)`, [orgId, orderId, lineNo, item.product_id, item.quantity, unitPrice]);
            total += Number(unitPrice) * item.quantity;
          }
          const order = { order_id: orderId, customer_id, order_date, item_count: items.length, total: total.toFixed(2) };
          return success(`Created order ${orderId} with ${items.length} item(s), total ${order.total}.`, { order });
        });
      } catch (error) { return failureFromError(error, "Creating order"); }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      description: "List members of the signed-in user's company. Admin-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ id: z.string(), userId: z.string(), email: z.string().nullable(), name: z.string().nullable(), role: z.string(), createdAt: z.string() })) }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (identity.role !== "owner" && identity.role !== "admin") {
        return failure("Forbidden: only company owners or admins can list company members.");
      }
      try {
        const result = await env.DB.prepare(`SELECT m."id" as id, m."userId" as userId, u."email" as email, u."name" as name, m."role" as role, m."createdAt" as createdAt FROM member m LEFT JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ? ORDER BY m."createdAt" ASC`).bind(identity.orgId).all<{ id: string; userId: string; email: string | null; name: string | null; role: string; createdAt: string }>();
        const members = result.results ?? [];
        return success(`Found ${members.length} company member(s).`, { members });
      } catch (error) { return failureFromError(error, "Listing company members"); }
    },
  );

  return server;
}
function isApiAuthPath(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}
function isProtectedResourceMetadataPath(pathname: string): boolean {
  return pathname === "/.well-known/oauth-protected-resource" || pathname.startsWith("/.well-known/oauth-protected-resource/");
}
function isOAuthDiscoveryPath(pathname: string): boolean {
  return pathname === "/.well-known/oauth-authorization-server" || pathname.startsWith("/.well-known/oauth-authorization-server/") || pathname === "/.well-known/openid-configuration" || pathname.startsWith("/.well-known/openid-configuration/");
}
function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get("Origin") ?? "*";
  return {
    "Access-Control-Allow-Origin": origin === "null" ? "*" : origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") ?? "Authorization, Content-Type, MCP-Protocol-Version",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
function withCors(response: Response, request: Request): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
function isCorsPath(pathname: string): boolean {
  return pathname === "/mcp" || isApiAuthPath(pathname) || pathname.startsWith("/.well-known/");
}
async function proxyWellKnown(request: Request, env: Env): Promise<Response> {
  const auth = getAuth(env);
  const url = new URL(request.url);
  const upstreamUrl = new URL(`/api/auth${url.pathname}${url.search}`, url.origin);
  const upstream = await auth.handler(new Request(upstreamUrl.toString(), request));
  const headers = new Headers(upstream.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}
async function handlePublicRoutes(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const auth = getAuth(env);
  if (request.method === "OPTIONS" && isCorsPath(url.pathname)) return new Response(null, { status: 204, headers: corsHeaders(request) });
  if (request.method === "GET" && isOAuthDiscoveryPath(url.pathname)) return proxyWellKnown(request, env);
  if (isApiAuthPath(url.pathname) || isProtectedResourceMetadataPath(url.pathname)) return withCors(await auth.handler(request), request);
  if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
  if (request.method === "GET" && url.pathname === "/sign-up") return signUpPage();
  if (request.method === "GET" && url.pathname === "/consent") return consentPage();
  if (request.method === "GET" && url.pathname === "/") return withCors(Response.json({ name: "learn-mcp-step-06", mcp: "/mcp", ok: true }), request);
  return null;
}

const mcpHandler = createMcpHandler(
  async (ctx) => {
    const extra = ctx.authInfo?.extra as { identity?: Identity; env?: DbEnv } | undefined;
    const identity = extra?.identity;
    const env = extra?.env;
    if (!identity?.userId || !identity?.orgId || !identity?.role || !env) throw new Error("Authenticated identity is missing.");
    return createServer(env, identity);
  },
  { route: "/mcp" } as never,
);

export default {
  async fetch(request: Request, env: DbEnv, ctx: ExecutionContext): Promise<Response> {
    const publicResponse = await handlePublicRoutes(request, env);
    if (publicResponse) return publicResponse;
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
    const auth = getAuth(env);
    const protectedMcp = requireMcpAuth(auth as any, async (req, accessTokenClaims) => {
      const sub = typeof accessTokenClaims.sub === "string" ? accessTokenClaims.sub : undefined;
      if (!sub) return withCors(new Response("Unauthorized", { status: 401 }), req);
      const identity = await resolveIdentity(env.DB, sub);
      if (!identity) return withCors(Response.json({ jsonrpc: "2.0", error: { code: -32001, message: "No company membership found for this user." }, id: null }, { status: 403 }), req);
      const response = await mcpHandler.fetch(req, {
        authInfo: {
          token: req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
          clientId: typeof accessTokenClaims.azp === "string" ? accessTokenClaims.azp : "unknown-client",
          scopes: typeof accessTokenClaims.scope === "string" ? accessTokenClaims.scope.split(/\s+/).filter(Boolean) : [],
          expiresAt: typeof accessTokenClaims.exp === "number" ? accessTokenClaims.exp : undefined,
          resource: new URL(`${env.BETTER_AUTH_URL}/mcp`),
          extra: { identity, env } as unknown as Record<string, unknown>,
        },
      } as any);
      return withCors(response, req);
    }, { resource: `${env.BETTER_AUTH_URL}/mcp` });
    return withCors(await protectedMcp(request), request);
  },
} satisfies ExportedHandler<DbEnv>;
