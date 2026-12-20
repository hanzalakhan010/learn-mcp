https://learn-mcp-step-11.hanzalakhan010.workers.dev/mcp

# Step 11 notes

## Verification

- `npm run typecheck`: passed
- `npm test`: 48 tests passed across 7 test files, including `test/user-state.spec.ts` (the 20-simultaneous-writes rate-limit proof, submit idempotency, and the alarm clean-up)
- `npm run build`: passed
- Deployed to `https://learn-mcp-step-11.hanzalakhan010.workers.dev/mcp`; `/mcp` returns 401 without a token
- Durable Object namespace `learn-mcp-step-11_UserState` is live with SQLite storage (`use_sqlite: true`)
- `npm run smoke`: passed against the deployed Worker — full OAuth flow, all 18 tools (including `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`), skills, cited retrieval + abstention, RLS
- Neon migrations 001–009 applied to shared, shared-test, enterprise and enterprise-test
- Shared and enterprise Hyperdrive configs both created with query caching disabled
- Connector role `stockroom_step11_connector` configured on all four branches; connector URLs verified working

## Architecture evidence

- `UserState` is one Durable Object per signed-in user, named with the step-7 tenant helper: `org:<orgId>:user:<userId>` — never from tool input.
- The object holds the draft (`draft`) and the write window (`writes`) in its own SQLite storage; class fields are never trusted to survive a restart.
- The `/mcp` handler stays stateless (`createMcpHandler` + a per-request `createServer`); application state lives behind the verified user ID, not an MCP session.
- `submit_draft` reserves an order ID in the object first, writes the order to Neon, and clears the draft only after the order is saved — a retry reuses the same order ID, so it cannot double-create.
- Every write tool checks `consumeWrite` first (20 writes/minute), returning a `rate_limited` error with a `retryAt` time instead of a bare code.
- An alarm clears a draft left untouched for 24 hours, and re-arms itself if the draft is still fresh.
- The cross-tenant suite still passes: two users with the same user ID in different companies never share an object.

## Client evidence

<!-- TODO: add what you observed in Claude and ChatGPT, and save screenshots as claude.png and chatgpt.png -->

- Claude (`claude.png`): …
- ChatGPT (`chatgpt.png`): …

## Practice questions

Practice: 1 B, 2 D, 3 C, 4 C, 5 C, 6 C, 7 A, 8 A, 9 C, 10 D, 11 A, 12 A, 13 A, 14 C, 15 D

Score: 7/15

Questions to revisit: 1, 3, 5, 6, 8, 10, 11, 12

## Reflection

What I learned: Durable Objects can be used very effectively for per-person personalization or memories.

What was hard and how I got past it: Claude and ChatGPT were forced to call tools one at a time, so the rate-limit window kept refilling before I hit 20 calls. I got past it by proving the limit with the unit test's simultaneous calls.

What I will learn next on my own: Cloudflare Queues.
