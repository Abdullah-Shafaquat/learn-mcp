import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

type TextContent = { type: string; text: string };
type ToolResponseBody = {
  result?: {
    content?: TextContent[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: unknown;
};
type RpcResponseBody = {
  result?: Record<string, unknown>;
  error?: unknown;
};
type Note = {
  id: string;
  account: string;
  content: string;
  category: string;
  createdAt: string;
};

function parseSseJson<T>(text: string): T {
  const dataLines = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .filter(Boolean);
  const last = dataLines.at(-1);
  if (!last) throw new Error(`No SSE data in response: ${text}`);
  return JSON.parse(last) as T;
}

async function callRpc(method: string, params: Record<string, unknown> = {}) {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params,
    }),
  });

  const bodyText = await response.text();
  return response.headers.get("content-type")?.includes("text/event-stream")
    ? parseSseJson<RpcResponseBody>(bodyText)
    : (JSON.parse(bodyText) as RpcResponseBody);
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  return (await callRpc("tools/call", { name, arguments: args })) as ToolResponseBody;
}

function textOf(body: ToolResponseBody): string {
  return body.result?.content?.find((item) => item.type === "text")?.text ?? "";
}

function noteOf(body: ToolResponseBody): Note {
  const note = body.result?.structuredContent?.note;
  if (!note || typeof note !== "object") throw new Error("Expected a note result");
  return note as Note;
}

function notesOf(body: ToolResponseBody): Note[] {
  const notes = body.result?.structuredContent?.notes;
  if (!Array.isArray(notes)) throw new Error("Expected a notes list result");
  return notes as Note[];
}

describe("step-03 KV notes MCP server", () => {
  it("creates, lists, and reads notes through KV", async () => {
    const account = `KV Test ${crypto.randomUUID()}`;
    const content = "called Ali at Karachi Foods, wants a price list on Friday";

    const created = await callTool("create_note", { account, content, category: "call" });
    expect(created.result?.isError).toBeFalsy();
    const note = noteOf(created);
    expect(note.account).toBe(account);
    expect(note.content).toBe(content);
    expect(note.category).toBe("call");
    expect(note.id.length).toBeGreaterThan(0);

    const fetched = await callTool("get_note", { id: note.id });
    expect(fetched.result?.isError).toBeFalsy();
    expect(noteOf(fetched)).toMatchObject({ id: note.id, account, content });

    const listed = await callTool("list_notes", { limit: 50 });
    expect(listed.result?.isError).toBeFalsy();
    expect(notesOf(listed).some((item) => item.id === note.id)).toBe(true);
  });

  it("returns a recoverable error for an unknown note id", async () => {
    const missing = await callTool("get_note", { id: "missing-test-id" });
    expect(missing.result?.isError).toBe(true);
    expect(textOf(missing)).toContain("No note found");
    expect(textOf(missing)).toContain("list_notes");
  });

  it("deletes a note and then reports it as missing", async () => {
    const created = await callTool("create_note", {
      account: "Delete Test",
      content: "Remove this note after the test",
      category: "other",
    });
    const note = noteOf(created);

    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.result?.isError).toBeFalsy();
    expect(deleted.result?.structuredContent).toMatchObject({ id: note.id, deleted: true });

    const fetched = await callTool("get_note", { id: note.id });
    expect(fetched.result?.isError).toBe(true);
    expect(textOf(fetched)).toContain("No note found");
  });

  it("handles concurrent creates without mixing note contents", async () => {
    const accounts = Array.from(
      { length: 10 },
      (_, index) => `Concurrent-${index + 1}-${crypto.randomUUID()}`,
    );

    const created = await Promise.all(
      accounts.map((account) =>
        callTool("create_note", {
          account,
          content: `Unique content for ${account}`,
          category: "email",
        }),
      ),
    );
    const notes = created.map((body) => noteOf(body));

    for (let index = 0; index < accounts.length; index += 1) {
      const fetched = await callTool("get_note", { id: notes[index].id });
      const note = noteOf(fetched);
      expect(note.account).toBe(accounts[index]);
      expect(note.content).toBe(`Unique content for ${accounts[index]}`);
      expect(note.content).not.toContain(accounts[(index + 1) % accounts.length]);
    }
  });

  it("lists and reads notes as resources", async () => {
    const created = await callTool("create_note", {
      account: "Resource Test",
      content: "Resource content",
      category: "meeting",
    });
    const note = noteOf(created);

    const listed = await callRpc("resources/list");
    const resources = (listed.result?.resources as Array<Record<string, unknown>>) ?? [];
    expect(resources.some((resource) => resource.uri === `note://${note.id}`)).toBe(true);

    const read = await callRpc("resources/read", { uri: `note://${note.id}` });
    const contents = (read.result?.contents as Array<Record<string, unknown>>) ?? [];
    expect(contents[0]?.uri).toBe(`note://${note.id}`);
    expect(String(contents[0]?.text)).toContain("Resource content");
  });

  it("exposes summarize_notes prompt with optional tag filter", async () => {
    await callTool("create_note", {
      account: "Prompt Call",
      content: "Call about pricing",
      category: "call",
    });
    await callTool("create_note", {
      account: "Prompt Meeting",
      content: "Meeting about rollout",
      category: "meeting",
    });

    const prompts = await callRpc("prompts/list");
    const promptList = (prompts.result?.prompts as Array<Record<string, unknown>>) ?? [];
    expect(promptList.some((prompt) => prompt.name === "summarize_notes")).toBe(true);

    const got = await callRpc("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "meeting" },
    });
    const messages = (got.result?.messages as Array<Record<string, any>>) ?? [];
    const text = String(messages[0]?.content?.text ?? "");
    expect(text).toContain("Meeting about rollout");
    expect(text).not.toContain("Call about pricing");
  });
});
