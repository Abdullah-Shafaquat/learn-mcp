import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const NOTE_KEY_PREFIX = "note:";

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

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function noteIdFromKey(key: string): string {
  return key.slice(NOTE_KEY_PREFIX.length);
}

async function readStoredNote(
  kv: KVNamespace,
  id: string,
): Promise<
  | { status: "ok"; note: StoredNote }
  | { status: "missing" }
  | { status: "corrupt" }
> {
  const raw = await kv.get(noteKey(id), "text");
  if (raw === null) return { status: "missing" };

  try {
    const parsed = storedNoteSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return { status: "corrupt" };
    return { status: "ok", note: parsed.data };
  } catch {
    return { status: "corrupt" };
  }
}

function createServer(env: Env) {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      description:
        "List saved Stockroom account notes. Use this when the user asks what notes exist, asks for recent notes, or needs a note id for get_note or delete_note. Returns a small page of notes; follow the cursor when more are available.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum number of notes to return, from 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .min(1)
          .max(512)
          .optional()
          .describe("Cursor from a previous list_notes call when more notes are available."),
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
          prefix: NOTE_KEY_PREFIX,
          limit: limit ?? 20,
          cursor: cursor ?? null,
        });
        const notes = (
          await Promise.all(
            page.keys.map(async (key) => {
              const result = await readStoredNote(env.NOTES, noteIdFromKey(key.name));
              return result.status === "ok" ? result.note : null;
            }),
          )
        ).filter((note): note is StoredNote => note !== null);

        notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const nextCursor = page.list_complete ? null : page.cursor;
        const summary = nextCursor
          ? `Found ${notes.length} note(s). More notes are available; call list_notes with the cursor.`
          : `Found ${notes.length} note(s).`;
        return success(summary, {
          notes,
          cursor: nextCursor,
          truncated: nextCursor !== null,
        });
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
        const result = await readStoredNote(env.NOTES, id);
        if (result.status === "missing") {
          return failure(
            `No note found with id "${id}". Use list_notes to find a valid note id.`,
          );
        }
        if (result.status === "corrupt") {
          return failure(
            `Note "${id}" exists but cannot be read safely. Ask the user to recreate it or delete it.`,
          );
        }
        return success(`Retrieved note ${id} for ${result.note.account}.`, {
          note: result.note,
        });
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
        account: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("Customer or account name, for example 'Karachi Foods'."),
        content: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The note itself, written as plain text."),
        category: noteCategorySchema
          .optional()
          .describe("Kind of note. Defaults to 'call' when omitted."),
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
        await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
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
        const raw = await env.NOTES.get(noteKey(id), "text");
        if (raw === null) {
          return failure(
            `No note found with id "${id}". Use list_notes to find a valid note id.`,
          );
        }
        await env.NOTES.delete(noteKey(id));
        return success(`Deleted note ${id}.`, { id, deleted: true as const });
      } catch (error) {
        return failureFromError(error, "Deleting the note");
      }
    },
  );

  return server;
}

function createHandler(env: Env) {
  return createMcpHandler(() => createServer(env), { route: "/mcp" });
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return createHandler(env)(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
