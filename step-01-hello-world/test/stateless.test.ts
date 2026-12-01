import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

function parseSseJson(text: string) {
  const dataLines = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .filter(Boolean);
  const last = dataLines.at(-1);
  if (!last) throw new Error(`No SSE data in response: ${text}`);
  return JSON.parse(last) as { result?: { content?: Array<{ type: string; text: string }> } };
}

async function callGreet(name: string) {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: name,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
      },
    }),
  });

  expect(response.ok).toBe(true);
  const bodyText = await response.text();
  const body =
    response.headers.get("content-type")?.includes("text/event-stream")
      ? parseSseJson(bodyText)
      : (JSON.parse(bodyText) as { result?: { content?: Array<{ type: string; text: string }> } });
  return body.result?.content?.[0]?.text ?? "";
}

describe("step-01 stateless MCP server", () => {
  it("handles 20 concurrent greet requests without mixing names", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Learner-${i + 1}`);

    const results = await Promise.all(
      names.map(async (name) => ({ name, text: await callGreet(name) })),
    );

    for (const { name, text } of results) {
      expect(text).toContain(`Hello, ${name}!`);
      for (const other of names) {
        if (other !== name) {
          expect(text).not.toContain(`Hello, ${other}!`);
        }
      }
    }
  });
});
