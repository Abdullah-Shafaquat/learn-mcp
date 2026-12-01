import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for a person by name.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The name of the person to greet."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to the Stockroom MCP server.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time. Optionally formats the time in a specific IANA timezone.",
      inputSchema: z.object({
        timezone: z
          .string()
          .optional()
          .describe("Optional IANA timezone, for example 'UTC' or 'America/New_York'."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const now = new Date();
      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: timezone ?? "UTC",
        }).format(now);
        return {
          content: [
            {
              type: "text",
              text: `Current time (${timezone ?? "UTC"}): ${formatted}`,
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone: "${timezone}". Try a value like "UTC" or "America/New_York".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Create the handler once at module scope; the factory builds a fresh McpServer per request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
