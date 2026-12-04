import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { neon } from "@neondatabase/serverless";
import { z } from "zod";
import { getAuth } from "./auth";
import { resolveIdentity, type Identity } from "./identity";
import { consentPage, signInPage, signUpPage } from "./pages";

type TextContent = { type: "text"; text: string };
type ToolSuccessResult<T extends Record<string, unknown>> = {
  content: [TextContent];
  structuredContent: T;
};
type ToolErrorResult = {
  isError: true;
  content: [TextContent];
};

function success<T extends Record<string, unknown>>(
  text: string,
  structuredContent: T,
): ToolSuccessResult<T> {
  return { content: [{ type: "text", text }], structuredContent };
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

function sqlClient(env: Env & { DATABASE_URL?: string }) {
  if (!env.DATABASE_URL || env.DATABASE_URL.length === 0) {
    throw new Error("DATABASE_URL is not set. Run `wrangler secret put DATABASE_URL` or add it to .dev.vars.");
  }
  return neon(env.DATABASE_URL);
}

function createServer(env: Env, identity: Identity) {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });
  const sql = sqlClient(env);
  const orgId = identity.orgId;

  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the normalized sales schema (tables, columns, and keys) for the current company's data model. Use this when the user asks how the database is structured, what tables exist, or to explain 1NF/2NF/3NF design. Read-only and scoped to the signed-in company context.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        schema: z.object({
          tables: z.array(
            z.object({
              name: z.string(),
              columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
              primaryKey: z.array(z.string()),
              foreignKeys: z.array(z.object({ column: z.string(), references: z.string() })),
            }),
          ),
        }),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const tables = await sql`
          SELECT table_name
          FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
          ORDER BY table_name
        `;
        const out: Array<{
          name: string;
          columns: Array<{ name: string; type: string; nullable: boolean }>;
          primaryKey: string[];
          foreignKeys: Array<{ column: string; references: string }>;
        }> = [];
        for (const t of tables as Array<{ table_name: string }>) {
          const cols = await sql`
            SELECT column_name, data_type, is_nullable
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ${t.table_name}
            ORDER BY ordinal_position
          `;
          const pkRows = await sql`
            SELECT kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
            WHERE tc.table_schema = 'public' AND tc.table_name = ${t.table_name} AND tc.constraint_type = 'PRIMARY KEY'
            ORDER BY kcu.ordinal_position
          `;
          const fkRows = await sql`
            SELECT kcu.column_name, ccu.table_name AS foreign_table_name, ccu.column_name AS foreign_column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
            JOIN information_schema.constraint_column_usage ccu
              ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
            WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public' AND tc.table_name = ${t.table_name}
            ORDER BY kcu.ordinal_position
          `;
          out.push({
            name: t.table_name,
            columns: (cols as Array<{ column_name: string; data_type: string; is_nullable: string }>).map((c) => ({
              name: c.column_name,
              type: c.data_type,
              nullable: c.is_nullable === "YES",
            })),
            primaryKey: (pkRows as Array<{ column_name: string }>).map((r) => r.column_name),
            foreignKeys: (fkRows as Array<{ column_name: string; foreign_table_name: string; foreign_column_name: string }>).map(
              (r) => ({ column: r.column_name, references: `${r.foreign_table_name}.${r.foreign_column_name}` }),
            ),
          });
        }
        const lines = out.map((t) => {
          const cols = t.columns.map((c) => `${c.name}:${c.type}${c.nullable ? "?" : ""}`).join(", ");
          const pk = t.primaryKey.length ? ` PK(${t.primaryKey.join(", ")})` : "";
          const fk = t.foreignKeys.length ? ` FK(${t.foreignKeys.map((f) => `${f.column}->${f.references}`).join(", ")})` : "";
          return `- ${t.name}: ${cols}${pk}${fk}`;
        });
        return success(`Described the public sales schema tables.\n${lines.join("\n")}`, { schema: { tables: out } });
      } catch (error) {
        return failureFromError(error, "Describing schema");
      }
    },
  );

  async function runBusinessQuestion(question: BusinessQuestion): Promise<{ rows: unknown[] }> {
    switch (question) {
      case "monthly_revenue": {
        const rows = await sql`
          SELECT date_trunc('month', o.order_date) AS month, sum(oi.quantity * oi.unit_price) AS revenue
          FROM orders o
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = ${orgId}
          GROUP BY 1
          ORDER BY 1
        `;
        return { rows: [...rows] };
      }
      case "top_products": {
        const rows = await sql`
          SELECT p.name, sum(oi.quantity) AS units_sold, sum(oi.quantity * oi.unit_price) AS revenue
          FROM order_items oi
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = ${orgId}
          GROUP BY p.product_id, p.name
          ORDER BY revenue DESC
          LIMIT 10
        `;
        return { rows: [...rows] };
      }
      case "top_customers": {
        const rows = await sql`
          SELECT c.name, c.email, sum(oi.quantity * oi.unit_price) AS revenue
          FROM orders o
          JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = ${orgId}
          GROUP BY c.customer_id, c.name, c.email
          ORDER BY revenue DESC
          LIMIT 10
        `;
        return { rows: [...rows] };
      }
      case "revenue_by_category": {
        const rows = await sql`
          SELECT cat.name AS category, sum(oi.quantity * oi.unit_price) AS revenue
          FROM order_items oi
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          WHERE oi.org_id = ${orgId}
          GROUP BY cat.category_id, cat.name
          ORDER BY revenue DESC
        `;
        return { rows: [...rows] };
      }
      case "orders_per_month": {
        const rows = await sql`
          SELECT date_trunc('month', order_date) AS month, count(*) AS orders
          FROM orders
          WHERE org_id = ${orgId}
          GROUP BY 1
          ORDER BY 1
        `;
        return { rows: [...rows] };
      }
      case "average_order_value": {
        const rows = await sql`
          SELECT avg(order_total) AS average_order_value
          FROM (
            SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS order_total
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            WHERE o.org_id = ${orgId}
            GROUP BY o.order_id
          ) t
        `;
        return { rows: [...rows] };
      }
      case "customers_by_city": {
        const rows = await sql`
          SELECT city, count(*) AS customer_count
          FROM customers
          WHERE org_id = ${orgId}
          GROUP BY city
          ORDER BY customer_count DESC, city ASC
        `;
        return { rows: [...rows] };
      }
      case "product_sales_count": {
        const rows = await sql`
          SELECT p.name, count(DISTINCT oi.order_id) AS orders_with_product
          FROM order_items oi
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = ${orgId}
          GROUP BY p.product_id, p.name
          ORDER BY orders_with_product DESC
        `;
        return { rows: [...rows] };
      }
      case "recent_orders": {
        const rows = await sql`
          SELECT o.order_id, o.order_date, c.name AS customer_name, sum(oi.quantity * oi.unit_price) AS total
          FROM orders o
          JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = ${orgId}
          GROUP BY o.order_id, o.order_date, c.name
          ORDER BY o.order_date DESC
          LIMIT 10
        `;
        return { rows: [...rows] };
      }
      case "revenue_by_customer": {
        const rows = await sql`
          SELECT c.name, c.email, sum(oi.quantity * oi.unit_price) AS revenue
          FROM orders o
          JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = ${orgId}
          GROUP BY c.customer_id, c.name, c.email
          ORDER BY revenue DESC
        `;
        return { rows: [...rows] };
      }
      default: {
        const _exhaustive: never = question;
        return _exhaustive;
      }
    }
  }

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of ten named sales questions for the signed-in company's data using fixed, parameterized SQL. Use this for business questions like monthly revenue, top products, top customers, revenue by category, orders per month, average order value, customers by city, product sales count, recent orders, or revenue by customer. Never accepts raw SQL.",
      inputSchema: z.object({
        question: businessQuestionSchema,
      }),
      outputSchema: z.object({
        question: businessQuestionSchema,
        rows: z.array(z.unknown()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        const result = await runBusinessQuestion(question);
        return success(
          `Answered: ${question}\nRows: ${result.rows.length}`,
          { question, rows: result.rows },
        );
      } catch (error) {
        return failureFromError(error, "Running business question");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Compare the same business question against the flat staging table and the normalized sales tables, showing differences and possible anomalies in the flat design. Use this to explain why normalization matters. Uses one of the same named questions as answer_business_question.",
      inputSchema: z.object({
        question: businessQuestionSchema,
      }),
      outputSchema: z.object({
        question: businessQuestionSchema,
        normalized: z.array(z.unknown()),
        flat: z.array(z.unknown()),
        notes: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        const normalized = await runBusinessQuestion(question);
        let flatRows: unknown[] = [];
        let notes =
          "Flat query ran against staging.flat_sales scoped by org_id. Compare results: the flat table repeats customer/product facts, so updates to a name in one row can leave others stale (update anomaly), deleting the last order line for a customer/product can erase that fact (delete anomaly), and inserting a new product before any sale is awkward. The normalized tables keep each fact once.";
        try {
          switch (question) {
            case "monthly_revenue": {
              const rows = await sql`
                SELECT date_trunc('month', order_date) AS month, sum(quantity * unit_price_at_sale) AS revenue
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY 1
                ORDER BY 1
              `;
              flatRows = [...rows];
              break;
            }
            case "top_products": {
              const rows = await sql`
                SELECT product_name, sum(quantity) AS units_sold, sum(quantity * unit_price_at_sale) AS revenue
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY product_name
                ORDER BY revenue DESC
                LIMIT 10
              `;
              flatRows = [...rows];
              break;
            }
            case "top_customers":
            case "revenue_by_customer": {
              const rows = await sql`
                SELECT customer_name, customer_email, sum(quantity * unit_price_at_sale) AS revenue
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY customer_name, customer_email
                ORDER BY revenue DESC
              `;
              flatRows = [...rows];
              break;
            }
            case "revenue_by_category": {
              const rows = await sql`
                SELECT category_name AS category, sum(quantity * unit_price_at_sale) AS revenue
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY category_name
                ORDER BY revenue DESC
              `;
              flatRows = [...rows];
              break;
            }
            case "orders_per_month": {
              const rows = await sql`
                SELECT date_trunc('month', order_date) AS month, count(DISTINCT order_id) AS orders
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY 1
                ORDER BY 1
              `;
              flatRows = [...rows];
              break;
            }
            case "average_order_value": {
              const rows = await sql`
                SELECT avg(order_total) AS average_order_value
                FROM (
                  SELECT order_id, sum(quantity * unit_price_at_sale) AS order_total
                  FROM staging.flat_sales
                  WHERE org_id = ${orgId}
                  GROUP BY order_id
                ) t
              `;
              flatRows = [...rows];
              break;
            }
            case "customers_by_city": {
              const rows = await sql`
                SELECT customer_city AS city, count(DISTINCT customer_email) AS customer_count
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY customer_city
                ORDER BY customer_count DESC, city ASC
              `;
              flatRows = [...rows];
              break;
            }
            case "product_sales_count": {
              const rows = await sql`
                SELECT product_name, count(DISTINCT order_id) AS orders_with_product
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY product_name
                ORDER BY orders_with_product DESC
              `;
              flatRows = [...rows];
              break;
            }
            case "recent_orders": {
              const rows = await sql`
                SELECT order_id, order_date, customer_name, sum(quantity * unit_price_at_sale) AS total
                FROM staging.flat_sales
                WHERE org_id = ${orgId}
                GROUP BY order_id, order_date, customer_name
                ORDER BY order_date DESC
                LIMIT 10
              `;
              flatRows = [...rows];
              break;
            }
            default:
              notes =
                "No flat comparison implemented for this question; showing normalized results only.";
          }
        } catch {
          notes =
            "staging.flat_sales is not available (migrations not applied). Apply db/migrations to compare. Showing normalized results.";
        }
        const text = [
          `Compared ${question} across designs.`,
          `Normalized rows: ${normalized.rows.length}`,
          `Flat rows: ${flatRows.length}`,
          `Notes: ${notes}`,
        ].join("\n");
        return success(text, {
          question,
          normalized: normalized.rows,
          flat: flatRows,
          notes,
        });
      } catch (error) {
        return failureFromError(error, "Comparing designs");
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      description:
        "List members of the signed-in user's company. Admin-only. Use this when an admin needs to see who belongs to the current company and what roles they have.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            id: z.string(),
            userId: z.string(),
            email: z.string().nullable(),
            name: z.string().nullable(),
            role: z.string(),
            createdAt: z.string(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (identity.role !== "owner" && identity.role !== "admin") {
        return failure("Forbidden: only company owners or admins can list company members.");
      }
      try {
        const result = await env.DB.prepare(
          `SELECT m."id" as id, m."userId" as userId, u."email" as email, u."name" as name, m."role" as role, m."createdAt" as createdAt
           FROM member m
           LEFT JOIN "user" u ON u."id" = m."userId"
           WHERE m."organizationId" = ?
           ORDER BY m."createdAt" ASC`,
        )
          .bind(identity.orgId)
          .all<{ id: string; userId: string; email: string | null; name: string | null; role: string; createdAt: string }>();
        const members = result.results ?? [];
        return success(`Found ${members.length} company member(s).`, { members });
      } catch (error) {
        return failureFromError(error, "Listing company members");
      }
    },
  );

  return server;
}

function isApiAuthPath(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

function isProtectedResourceMetadataPath(pathname: string): boolean {
  return (
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname.startsWith("/.well-known/oauth-protected-resource/")
  );
}

function isOAuthDiscoveryPath(pathname: string): boolean {
  return (
    pathname === "/.well-known/oauth-authorization-server" ||
    pathname.startsWith("/.well-known/oauth-authorization-server/") ||
    pathname === "/.well-known/openid-configuration" ||
    pathname.startsWith("/.well-known/openid-configuration/")
  );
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
  const cors = corsHeaders(request);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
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
  const cors = corsHeaders(request);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}

async function handlePublicRoutes(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const auth = getAuth(env);
  if (request.method === "OPTIONS" && isCorsPath(url.pathname)) {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method === "GET" && isOAuthDiscoveryPath(url.pathname)) {
    return proxyWellKnown(request, env);
  }
  if (isApiAuthPath(url.pathname) || isProtectedResourceMetadataPath(url.pathname)) {
    return withCors(await auth.handler(request), request);
  }
  if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
  if (request.method === "GET" && url.pathname === "/sign-up") return signUpPage();
  if (request.method === "GET" && url.pathname === "/consent") return consentPage();
  if (request.method === "GET" && url.pathname === "/") {
    return withCors(Response.json({ name: "learn-mcp-step-05", mcp: "/mcp", ok: true }), request);
  }
  return null;
}

const mcpHandler = createMcpHandler(
  async (ctx) => {
    const extra = ctx.authInfo?.extra as { identity?: Identity; env?: Env } | undefined;
    const identity = extra?.identity;
    const env = extra?.env;
    if (!identity?.userId || !identity?.orgId || !identity?.role || !env) {
      throw new Error("Authenticated identity is missing.");
    }
    return createServer(env, identity);
  },
  { route: "/mcp" } as never,
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const publicResponse = await handlePublicRoutes(request, env);
    if (publicResponse) return publicResponse;

    const url = new URL(request.url);
    if (url.pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }

    const auth = getAuth(env);
    const protectedMcp = requireMcpAuth(auth as any, async (req, accessTokenClaims) => {
      const sub = typeof accessTokenClaims.sub === "string" ? accessTokenClaims.sub : undefined;
      if (!sub) return withCors(new Response("Unauthorized", { status: 401 }), req);
      const identity = await resolveIdentity(env.DB, sub);
      if (!identity) {
        return withCors(Response.json(
          { jsonrpc: "2.0", error: { code: -32001, message: "No company membership found for this user." }, id: null },
          { status: 403 },
        ), req);
      }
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
} satisfies ExportedHandler<Env>;
