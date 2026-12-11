https://learn-mcp-step-03.hanzalakhan010.workers.dev/mcp

# Step 03: Resources and Prompts — notes

## The `summarize_notes` prompt

`src/prompts.ts` registers one prompt with an optional `tag` argument:

```ts
server.registerPrompt(
  "summarize_notes",
  {
    title: "Summarize notes",
    description: "Prepare a short summary of the saved notes, optionally only the notes with one tag.",
    argsSchema: z.object({ tag: z.string().trim().min(1).max(24).optional() }),
  },
  ({ tag }) => ({ messages: [/* instructions for the model */] }),
);
```

A prompt is only a message template: it runs no code and cannot call a tool. So its
message tells the model what to do next — call `list_notes`, read the matches with
`get_note`, and read any attached `note://{id}` resources instead of guessing their
contents, then write 3–5 bullets (or say that no notes match). Passing `tag` narrows
the request; omitting it summarizes all notes.

## Notes as resources, and the list-changed notification

`src/notes.ts` now owns the KV key layout, the note schema and the read/list
helpers, so tools and resources cannot disagree about storage. `src/resources.ts`
registers one resource template, `note://{id}`:

- `resources/list` returns every note with its title, category, tags and date.
- `resources/read` returns the full note as `text/plain`, including its metadata.
- A malformed or missing ID raises `ResourceNotFoundError` with a message that
  points back to `list_notes`, rather than an empty result.

`create_note` and `delete_note` call `onNotesChanged()` after the KV write.
`src/index.ts` wires that callback to `handler.notify.resourcesChanged()`. The
notification only reaches clients that hold a `subscriptions/listen` stream open
on the same stateless handler/isolate; with no listener it is a no-op. That is
acceptable here: the resource is still there on the next `resources/list`, and a
client can refresh or reconnect. The tools remain the reliable path in every
client.

## Why MCP prompts are rarely used today

Prompts are still in the 2026-07-28 specification and are **not deprecated**, but they
are a poor fit for how people use AI apps now:

- **The person has to choose them.** A prompt only loads when someone picks it from a
  prompt/slash menu. The model cannot discover it, decide it is relevant, or invoke it,
  and many users never open that menu.
- **The client has to build that UI.** Claude, Claude Desktop and ChatGPT expose
  prompts differently, and some surfaces do not show them at all. A server cannot
  rely on its prompt appearing where the user will find it.
- **A prompt is a static template.** It can insert arguments, but it cannot package a
  procedure with the files, examples and checks the model should load only when it
  needs them. That is the job skills do better.

Tools and resources remain the dependable path to the same data, which is why this
step keeps the notes tools even though resources and a prompt now exist.

## How a skill served over MCP (step 10) differs

| | MCP prompt | Skill over MCP |
| --- | --- | --- |
| **Who picks it** | The person, from a prompt/slash menu | The model, from the skills the server offers for this caller; the person or an admin approves the skill once |
| **When it loads** | When the person invokes it and the client calls `prompts/get` | When the model sees that the task matches: it reads the short skill metadata first, then loads the full instructions through `skills/get` / `resources/read` only if needed |
| **What travels** | One message template with arguments | Packaged know-how: instructions plus optional resources/scripts, served as `skill://` resources |
| **Updates** | The server changes the template, but the user must pick it again | The server updates the skill with the connector; there is no copy installed on each laptop |

**Why a skill travels better across clients.** It is built on the resource primitive
that MCP clients already understand, rather than on a client-specific prompt picker.
A Skills-aware client can discover and load it automatically, and a client without
the Skills extension can still fetch the same `skill://` content with
`resources/read`. The server also knows who is calling, so it can serve one shared
playbook to everyone and a per-company playbook only to that company, with
`cacheScope: "private"` on caller-specific lists and content.

This is not a claim of universal support: Skills over MCP is a beta extension
(Claude and Claude Code first, ChatGPT partial), so the tools stay as the portable
fallback. The difference is that the *procedure* now travels with the connector and
the model loads it at the moment it is relevant, instead of waiting for a person to
find a menu item.

## Tool, resource or prompt? A review of this server

The rule is **who chooses, and is it an action or addressed data?** The model chooses
tools, the app or user chooses resources to attach, and the person chooses prompts.

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | **Tool** | The model should be able to browse on request. It is a paged query returning summaries, not one fixed document with a stable address. |
| `get_note` | **Tool** | The model needs a way to read one note when someone asks by ID, including in clients that do not expose resources. |
| `create_note` | **Tool** | It is an action that writes data. Resources are read-only, and a prompt cannot write. |
| `delete_note` | **Tool** | It is a destructive action the model chooses only after a clear request, with `destructiveHint` and a recoverable error. |
| Note at `note://{id}` | **Resource** | A note is data with a fixed address that a person or host can attach to the conversation. Registered in `src/resources.ts` with a template list callback. |
| `summarize_notes` | **Prompt** | It is a repeatable task a person starts deliberately, with an optional tag typed at that moment. |
| Server `instructions` | **Neither** | It is server metadata, not a fourth primitive; it points the model at the three features above. |

### What should move

- **Nothing should be removed from the tools outright.** `get_note` and `list_notes`
  are the fallback path when a client hides resources, so the same note data should
  be reachable both as a tool and as a resource. That duplication is deliberate.
- **`note://{id}` is now a resource, and `get_note` stays.** The tool is for the
  model to fetch on demand; the resource is for the person/app to attach. The model
  does not automatically read resources, so the resource cannot replace the tool.
- **The summary procedure should move to a skill in step 10.** `summarize_notes` is
  the right teaching example for a prompt, but its useful part is the procedure
  (gather the notes, read them, cite titles, do not invent). A skill lets the model
  load that procedure when the task appears instead of waiting for someone to find a
  menu item. The prompt can remain as a thin shortcut, or be dropped once the skill
  exists.
- **Keep `create_note` and `delete_note` as tools.** They must never become
  resources: resources are read-only, and these two change or remove data.

## Client testing

- **Claude (claude.ai):** the Step 03 connector was added (the Step 02
  connector was removed first because the free plan allows one custom
  connector). `create_note` was gated behind an **Allow once** approval, which
  is expected for a write tool on a new connector. Running **Summarize notes**
  with `follow-up` from the prompt menu made Claude call `list_notes` and then
  `get_note` for each matching note, and it correctly cited both IDs. See
  `claude.png`.
- **ChatGPT (Plugins):** the server was added as a custom MCP app.
  `create_note` ran after approval and returned the note's ID and fields. The
  ChatGPT surface I tested exposed the **tools** (notably `create_note`) but did
  not surface an attach-menu for `note://` resources or a slash menu for
  `summarize_notes` in this build; where a client hides resources or prompts,
  the tools remain the portable path to the same data. See `chatgpt.png`.

## Practice

Practice: 1 D, 2 B, 3 D, 4 C, 5 C, 6 A, 7 B, 8 C, 9 D, 10 B

## Reflection

- **What I learned:** Resources live at a fixed URI the app attaches, while tools are called by the model — same data, two paths.
- **What was hard and how I got past it:** Claude couldn't tell two same-titled notes apart until I put IDs and tags in the `list_notes` text, not just `structuredContent`.
- **What I'll learn next on my own:** the MCP Inspector's Resources and Prompts tabs, to verify primitives a client doesn't surface.