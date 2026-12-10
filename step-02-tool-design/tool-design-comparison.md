# Why the good notes tools get called correctly more often

The bad tool lives in `src/bad-tool-example.ts`. It is deliberately **not registered** in `registerTools()`, so it never appears in `tools/list`; it exists only so the two designs can be compared side by side.

## The bad version

```ts
server.registerTool(
  "notes",
  {
    // no title, no description, no annotations
    inputSchema: z.object({ data: z.any() }),
  },
  async ({ data }) => ({
    content: [{ type: "text", text: JSON.stringify(data) ?? "null" }],
  }),
);
```

## The good version

```ts
server.registerTool(
  "create_note",
  {
    title: "Create a note",
    description:
      "Save a new note for the sales team... Use this when the user asks to record, save or remember something. Do not use it to change an existing note...",
    inputSchema: z.object({
      title: z.string().trim().min(1, "Title is required...").max(120),
      body: z.string().min(1).max(10_000),
      category: z.enum(["client", "supplier", "order", "other"]).default("other"),
      tags: z.array(z.string().trim().min(1).max(24)).max(5).default([]),
    }),
    outputSchema: noteSchema,
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async (input) => {
    /* write to KV, return text + structuredContent */
  },
);
```

## What changes in practice

| Dimension | Bad `notes` | Good `create_note` | Why it matters |
| --- | --- | --- | --- |
| **Name** | One vague noun that could mean list, read, create or delete | Verb + object, in the user's words | Some clients load only tools whose names and descriptions match the user's request, so a vague name may never be shown to the model |
| **Description** | None, so the model guesses from the name | Says what it does, when to use it, and when not to | The description is the model's only instruction for choosing and filling the tool |
| **Schema** | `data: any` accepts every shape | Required fields, length limits, an enum and a tag cap | Bad calls are rejected before they run, with a message the model can act on |
| **Output** | A stringified blob with no contract | `outputSchema` plus `structuredContent` and a text summary | The model and any UI read the same reliable fields instead of parsing prose |
| **Annotations** | None | `readOnlyHint` / `destructiveHint` | Hosts can decide when to ask the user for confirmation |
| **Errors** | Late and opaque, or a success that says nothing | "Title is required…", "No note has ID … Call `list_notes`…" | The model recovers instead of inventing a different call |

## The result

`notes` is ambiguous: a user asking "save this for me" gives the model no way to know whether `notes` lists, reads, creates or deletes, and every argument passes validation, so a wrong call only fails once it is already running. `create_note` names the action, tells the model exactly when to choose it (and when to choose `list_notes` or `delete_note` instead), constrains the arguments, and returns a shaped result.

The model picks tools from names, descriptions and schemas — not from the code behind them. That is why the well-designed version is chosen correctly more often: the interface *is* the prompt.
