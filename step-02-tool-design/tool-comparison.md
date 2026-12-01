# Tool comparison: bad `save` vs. good `create_note`

The deliberately bad tool is in `src/bad-tool-design.ts`. It is not imported by `src/index.ts`, so clients never see it.

| Design point | Bad `save` | Good `create_note` |
| --- | --- | --- |
| Name | `save` could mean saving anything. | `create_note` states the action and the object, and fits the `list_notes`/`get_note`/`delete_note` family. |
| Description | Missing, so the model gets no guidance about when to call it. | Says to use it for sales calls, meetings, emails, or customer notes, and to return the new id. |
| Input schema | One `data` field accepts almost anything. | Requires `account` and `content` with length limits; `category` is an enum with a clear default. |
| Output | Returns only `"ok"`, with no id and no machine-readable result. | Returns structured `{ note }` plus a short text summary containing the new note id and account. |
| Safety hints | No annotations, so the host cannot tell that the tool writes data. | Sets `readOnlyHint: false` and `destructiveHint: false`. |
| Errors | Throws if KV fails, and gives no useful recovery advice. | Returns clear `isError` results with actionable messages instead of throwing. |

The good version is called more reliably because the model reads names, descriptions, and schemas before choosing a tool. `create_note` is specific, constrained, and consistent with the other notes tools, so the model is less likely to confuse it with reading, deleting, or unrelated actions. The tight schema also prevents bad calls early, and the structured result gives the model a note id it can use in the next turn.
