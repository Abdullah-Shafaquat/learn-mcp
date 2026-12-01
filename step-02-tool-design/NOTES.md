https://learn-mcp-step-02.abdullah-shafaquat.workers.dev/mcp

# Step 02: Designing Good Tools — KV Notes

## Run locally

From `step-02-tool-design/`:

```powershell
npm install
npm run dev
```

Local MCP URL:

```text
http://localhost:8787/mcp
```

## KV namespace

`wrangler.jsonc` binds the KV namespace as `NOTES`. To create a namespace in another Cloudflare account:

```powershell
npx wrangler kv namespace create NOTES
```

Copy the returned namespace id into `wrangler.jsonc`. Notes are stored in KV, not in Worker memory, so different Worker instances can read the same data.

## Test locally with MCP Inspector

In another terminal:

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector UI:

1. Select **Streamable HTTP**.
2. Connect to `http://localhost:8787/mcp`.
3. List tools and try:
   - `create_note` with `{"account": "Karachi Foods", "content": "called Ali, wants a price list on Friday", "category": "call"}`
   - `list_notes` with `{}`, or with `{"limit": 10}`
   - `get_note` with an `id` returned by `create_note` or `list_notes`
   - `delete_note` with an `id` returned by `create_note` or `list_notes`

## Check tool behavior

```powershell
npm test
```

The Vitest tests use Cloudflare's Workers test pool to create, list, read, and delete notes through KV. They also check recoverable errors for missing notes and send 10 concurrent `create_note` calls to make sure note contents do not mix across requests.

## Type-check

```powershell
npm run typecheck
```

This runs `wrangler types && tsc`. It regenerates `worker-configuration.d.ts` with the `NOTES: KVNamespace` binding before type-checking.

## Tool comparison

`src/bad-tool-design.ts` contains a deliberately bad `save` tool with a vague name, loose schema and no description. It is not imported by `src/index.ts`. `tool-comparison.md` explains why the real `create_note` tool is called more reliably.

## Deploy

```powershell
npm run deploy
```

Wrangler prints the deployed `/mcp` URL. The live URL for this step is at the top of this file.
