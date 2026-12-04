import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("step-05 MCP server", () => {
  it("returns 401 with protected resource metadata for unauthenticated /mcp", async () => {
    const response = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    const wwwAuth = response.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("resource_metadata=");
  });
});
