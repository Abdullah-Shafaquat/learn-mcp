import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer, kv: KVNamespace) {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({ data: z.unknown() }),
    },
    async ({ data }) => {
      await kv.put(`bad:${crypto.randomUUID()}`, String(data));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
