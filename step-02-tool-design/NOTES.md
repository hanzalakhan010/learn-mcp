https://learn-mcp-step-02.hanzalakhan010.workers.dev/mcp

# Step 02: Designing Good Tools — notes

## What it does

Step 01's `greet` / `get_time` demo becomes a small **notes toolset** for Stockroom's
sales reps, stored in Cloudflare Workers KV (not in the Worker's memory, because any copy
of the Worker must read the same notes and memory does not survive between requests or
copies). The four tools are `list_notes`, `get_note`, `create_note` and `delete_note`.

## Run, test, deploy

```bash
cd step-02-tool-design
npm install
npm run dev          # local Worker (wrangler dev)
npm test             # Vitest, in the Workers runtime
npm run typecheck    # wrangler types && tsc
npm run deploy       # wrangler deploy -> the /mcp URL above
```

## The tools

| Tool | Kind | Annotations | Input |
| --- | --- | --- | --- |
| `list_notes` | read | `readOnlyHint` | optional `limit` (1–50) and `cursor` for paging |
| `get_note` | read | `readOnlyHint` | required `id` (UUID) |
| `create_note` | write | — | required `title`, `body`; optional `category` (enum) and `tags` (max 5) |
| `delete_note` | write | `destructiveHint` | required `id` (UUID) |

Design choices that make the model pick the right tool: names use the user's words
(`list_notes`, not `fetch`); descriptions say *what*, *when to use*, and *when not to*;
schemas reject bad input early (UUIDs, enums, length caps); errors say what to do next
("No note has ID … — call `list_notes` first") instead of throwing.

## Tool design comparison

`tool-design-comparison.md` in this folder contrasts the good `create_note` with a
deliberately bad `notes` tool (no description, `z.any()` schema, no annotations) and why
the good version gets called correctly far more often.

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D

## Reflection

- **What I learned:** Using annotations we can ask question from user, so user knows what tool is going to act on
- **What was hard and how I got past it:** KV namespace
- **What I will learn next on my own:** wrangler to build other cool stuff
