https://learn-mcp-step-01.abdullah-shafaquat.workers.dev/mcp

# Step 01: Hello World — Remote MCP Server

## Run locally

From `step-01-hello-world/`:

```powershell
npm install
npm run dev
```

Local MCP URL:

```text
http://localhost:8787/mcp
```

## Test locally with MCP Inspector

In another terminal:

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector UI:

1. Select **Streamable HTTP**.
2. Connect to `http://localhost:8787/mcp`.
3. List tools and call:
   - `greet` with `{"name": "Alish"}`
   - `get_time` with no arguments, or with `{"timezone": "UTC"}` / `{"timezone": "America/New_York"}`

## Check statelessness

```powershell
npm test
```

The Vitest test uses Cloudflare's Workers test pool and sends 20 concurrent `tools/call` requests to `greet` with different names, verifying that each response contains only its own name.

## Type-check

```powershell
npm run typecheck
```

This runs `wrangler types && tsc`.

## Deploy

```powershell
npm run deploy
```

Wrangler prints the deployed `/mcp` URL. The live URL for this step is at the top of this file.
