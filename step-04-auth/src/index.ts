import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { getAuth } from "./auth";
import { resolveIdentity, type Identity } from "./identity";
import { consentPage, signInPage, signUpPage } from "./pages";

const noteIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Use a note id from list_notes or create_note.")
  .describe("The id of the note.");

const noteCategorySchema = z.enum(["call", "email", "meeting", "other"]);

const storedNoteSchema = z.object({
  id: z.string(),
  account: z.string(),
  content: z.string(),
  category: noteCategorySchema,
  createdAt: z.string(),
});

type StoredNote = z.infer<typeof storedNoteSchema>;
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
  return failure(`${action} failed: ${detail}. Try again, or use another notes tool.`);
}

function notePrefix(identity: Identity): string {
  return `org:${identity.orgId}:user:${identity.userId}:note:`;
}

function noteKey(identity: Identity, id: string): string {
  return `${notePrefix(identity)}${id}`;
}

function noteIdFromKey(prefix: string, key: string): string {
  return key.slice(prefix.length);
}

async function readStoredNote(
  kv: KVNamespace,
  identity: Identity,
  id: string,
): Promise<{ status: "ok"; note: StoredNote } | { status: "missing" } | { status: "corrupt" }> {
  const raw = await kv.get(noteKey(identity, id), "text");
  if (raw === null) return { status: "missing" };
  try {
    const parsed = storedNoteSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return { status: "corrupt" };
    return { status: "ok", note: parsed.data };
  } catch {
    return { status: "corrupt" };
  }
}

function createServer(env: Env, identity: Identity) {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });
  const prefix = notePrefix(identity);

  async function listStoredNotes(limit = 50, cursor: string | null = null) {
    const notes: StoredNote[] = [];
    let nextCursor: string | null = cursor;
    let truncated = false;
    do {
      const remaining = limit - notes.length;
      const page = await env.NOTES.list({
        prefix,
        limit: Math.min(remaining, 50),
        cursor: nextCursor,
      });
      for (const key of page.keys) {
        if (notes.length >= limit) break;
        const result = await readStoredNote(env.NOTES, identity, noteIdFromKey(prefix, key.name));
        if (result.status === "ok") notes.push(result.note);
      }
      nextCursor = page.list_complete ? null : page.cursor;
      truncated = nextCursor !== null;
    } while (!truncated && notes.length < limit);
    notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { notes, cursor: nextCursor, truncated };
  }

  function noteResourceUri(id: string): string {
    return `note://${id}`;
  }

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listStoredNotes();
        return {
          resources: notes.map((note) => ({
            uri: noteResourceUri(note.id),
            name: `Note ${note.id}`,
            title: `${note.account} (${note.category})`,
            description: `Saved note for ${note.account} created at ${note.createdAt}.`,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "Stockroom note",
      description: "Read a saved Stockroom account note by id.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const parsedId = noteIdSchema.safeParse(id);
      if (!parsedId.success) {
        throw new Error("Invalid note id. Use a note id from list_notes or the note resources list.");
      }
      const result = await readStoredNote(env.NOTES, identity, parsedId.data);
      if (result.status === "missing") {
        throw new Error(
          `No note found with id "${parsedId.data}". Use list_notes or the note resources list.`,
        );
      }
      if (result.status === "corrupt") {
        throw new Error(
          `Note "${parsedId.data}" exists but cannot be read safely. Ask the user to recreate it or delete it.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            name: `Note ${result.note.id}`,
            title: `${result.note.account} (${result.note.category})`,
            mimeType: "application/json",
            text: JSON.stringify(result.note, null, 2),
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description: "Summarize saved Stockroom account notes, optionally filtered by tag/category.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional note category/tag to filter by, such as call or meeting."),
      }),
    },
    async ({ tag }) => {
      const { notes } = await listStoredNotes();
      const filtered = tag ? notes.filter((note) => note.category === tag) : notes;
      const heading = tag ? `Saved notes tagged "${tag}"` : "Saved notes";
      const body =
        filtered.length === 0
          ? "No notes found."
          : filtered
              .map(
                (note) =>
                  `- [${note.category}] ${note.account} (${note.id}, ${note.createdAt}): ${note.content}`,
              )
              .join("\n");
      return {
        description: tag ? `Summarize Stockroom notes tagged ${tag}.` : "Summarize saved Stockroom notes.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `${heading}:\n${body}\n\nSummarize the key points, action items, and any follow-ups.`,
            },
          },
        ],
      };
    },
  );

  server.registerTool(
    "list_notes",
    {
      description:
        "List saved Stockroom account notes. Use this when the user asks what notes exist, asks for recent notes, or needs a note id for get_note or delete_note. Returns a small page of notes; follow the cursor when more are available.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional().describe("Maximum number of notes to return, from 1 to 50. Defaults to 20."),
        cursor: z.string().min(1).max(512).optional().describe("Cursor from a previous list_notes call when more notes are available."),
      }),
      outputSchema: z.object({
        notes: z.array(storedNoteSchema),
        cursor: z.string().nullable(),
        truncated: z.boolean(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit, cursor }) => {
      try {
        const page = await env.NOTES.list({
          prefix,
          limit: limit ?? 20,
          cursor: cursor ?? null,
        });
        const notes = (
          await Promise.all(
            page.keys.map(async (key) => {
              const result = await readStoredNote(env.NOTES, identity, noteIdFromKey(prefix, key.name));
              return result.status === "ok" ? result.note : null;
            }),
          )
        ).filter((note): note is StoredNote => note !== null);
        notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const nextCursor = page.list_complete ? null : page.cursor;
        const summary = nextCursor
          ? `Found ${notes.length} note(s). More notes are available; call list_notes with the cursor.`
          : `Found ${notes.length} note(s).`;
        return success(summary, { notes, cursor: nextCursor, truncated: nextCursor !== null });
      } catch (error) {
        return failureFromError(error, "Listing notes");
      }
    },
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Read the full text of one saved note. Use this when the user asks for the details of a specific note and you already have its id from list_notes or create_note. Do not guess note ids.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({ note: storedNoteSchema }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        const result = await readStoredNote(env.NOTES, identity, id);
        if (result.status === "missing") {
          return failure(`No note found with id "${id}". Use list_notes to find a valid note id.`);
        }
        if (result.status === "corrupt") {
          return failure(`Note "${id}" exists but cannot be read safely. Ask the user to recreate it or delete it.`);
        }
        return success(`Retrieved note ${id} for ${result.note.account}.`, { note: result.note });
      } catch (error) {
        return failureFromError(error, "Reading the note");
      }
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Save a new Stockroom account note. Use this when the user asks to record a sales call, meeting, email, or other customer note. Store only what the user asks you to save and return the new note id.",
      inputSchema: z.object({
        account: z.string().trim().min(1).max(120).describe("Customer or account name, for example 'Karachi Foods'."),
        content: z.string().trim().min(1).max(2000).describe("The note itself, written as plain text."),
        category: noteCategorySchema.optional().describe("Kind of note. Defaults to 'call' when omitted."),
      }),
      outputSchema: z.object({ note: storedNoteSchema }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ account, content, category }) => {
      try {
        const note: StoredNote = {
          id: crypto.randomUUID(),
          account,
          content,
          category: category ?? "call",
          createdAt: new Date().toISOString(),
        };
        await env.NOTES.put(noteKey(identity, note.id), JSON.stringify(note));
        await server.sendResourceListChanged();
        return success(`Saved note ${note.id} for ${note.account}.`, { note });
      } catch (error) {
        return failureFromError(error, "Saving the note");
      }
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one saved note. Use this only when the user clearly asks to remove a note, and use the exact id returned by list_notes or create_note.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({ id: z.string(), deleted: z.literal(true) }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const raw = await env.NOTES.get(noteKey(identity, id), "text");
        if (raw === null) {
          return failure(`No note found with id "${id}". Use list_notes to find a valid note id.`);
        }
        await env.NOTES.delete(noteKey(identity, id));
        await server.sendResourceListChanged();
        return success(`Deleted note ${id}.`, { id, deleted: true as const });
      } catch (error) {
        return failureFromError(error, "Deleting the note");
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
    return withCors(Response.json({ name: "learn-mcp-step-04", mcp: "/mcp", ok: true }), request);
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