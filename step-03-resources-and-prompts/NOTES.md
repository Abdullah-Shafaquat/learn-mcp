https://learn-mcp-step-03.abdullah-shafaquat.workers.dev/mcp

## Why MCP prompts are rarely used today vs. skills over MCP

MCP prompts are **user-controlled** templates: the host surfaces them as a slash command/menu item, the user picks one, fills in arguments, and the prompt returns a `messages[]` payload that gets inserted into the conversation. They load at the moment the user explicitly invokes them, and they are mainly useful when a client actually exposes prompt UX. In practice, prompt support and discoverability vary across clients, so a prompt can be technically correct but easy to miss.

**Skills over MCP** are a better fit for reusable agent procedures today because the agent/runtime chooses when a skill is relevant, loads its instructions on demand, and can combine it with tools/resources during normal work. Skills travel better as portable instruction packages, work well across agent workflows that already know how to load skills, and avoid depending on a client’s prompt menu. Prompts are still useful for simple, user-picked canned workflows; skills are better when you want the model to reliably pick up a procedure without the user hunting for a slash command.

## Feature classification

| Feature | MCP primitive | Reasoning |
|---|---|---|
| `list_notes` | Tool | Model-controlled action with parameters (`limit`, `cursor`) that the agent calls when it needs note ids or recent notes. |
| `get_note` | Tool | Model-controlled read by `id`; it has input chosen by the model and returns a tool result, not a browsable resource URI. |
| `create_note` | Tool | Model-controlled action with side effects: it writes a new note to KV. |
| `delete_note` | Tool | Model-controlled destructive action with side effects: it permanently removes a note from KV. |
| `note://{id}` resource template / notes resource listing | Resource | Application-controlled, URI-addressed data. The host/client decides when to browse or read it; reading returns resource contents, not a tool call. |
| `summarize_notes` | Prompt | User-controlled template exposed for explicit selection. It takes optional `tag` input and returns prompt messages that guide summarization, without performing side effects itself. |

## What should move (or stay)

- **`get_note` vs. `note://{id}`:** Both read a single note by ID. Keeping `get_note` as a tool is still practical because models reliably call tools across all clients (including clients without resource pickers), while `note://{id}` serves clients where the user or host explicitly attaches context.
- **`summarize_notes` -> Skill (`skill://`) in Step 10:** If this summarization workflow grows into a multi-step weekly reporting standard with formatting rules, moving it from a prompt to an MCP skill (`skill://`) would let the model load those instructions automatically across clients without relying on a prompt UI.

## Client testing observations (Claude vs. ChatGPT)

- **Claude (`Claude-Response.png`):** Exposes both the resource picker (`note://{id}`) and the `summarize_notes` prompt (including the optional `tag` input form) in the `+` attachment/connector menu, allowing explicit user selection.
- **ChatGPT (`ChatGPT-Response.png`):** Connects to the custom MCP server and invokes the notes tools (`list_notes`, `get_note`), but its custom MCP UI does not currently expose a resource picker or slash/prompt menu for `note://{id}` or `summarize_notes`.