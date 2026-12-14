https://learn-mcp-step-04.hanzalakhan010.workers.dev/mcp

# Step 04: Adding Authorization with Better Auth and D1 — notes

## What changed from Step 03

Step 03's notes server is now behind OAuth sign-in. The same four notes tools,
the `note://{id}` resource and the `summarize_notes` prompt survive, but now:

- `/mcp` is a protected resource. A request with no valid token gets a `401`
  with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="mcp:tools"`.
- Better Auth runs the OAuth 2.1 authorization server (`@better-auth/mcp` +
  `@better-auth/cimd` + the `jwt()` plugin) with Cloudflare D1 as its database
  (users, sessions, OAuth clients, consent, tokens).
- Every user belongs to a company (a tenant) with a role, via Better Auth's
  `organization()` plugin. A personal company is created on the user's first
  sign-in.
- Notes are scoped to the caller: every Workers KV key is
  `org:<orgId>:user:<userId>:note:<id>`, so one user can never reach another
  user's note even by guessing its ID.
- A new admin-only `list_company_members` tool shows a role check at work.

## How the identity reaches the tools

The access token carries the user's `sub` and a custom `org` claim (the
company, put there by a claims extension at token-issuance time). On every
`/mcp` request, `requireMcpAuth` verifies the token (signature, issuer,
audience, expiry, DPoP if bound, and the required `mcp:tools` scope), then
`resolveIdentity` reads the current role from the `member` table in D1 and
hands `{ userId, orgId, role }` to the per-request MCP server. The company is
never taken from a tool argument, and the role is re-checked on every call, so
a removed or demoted member loses access on their next request. `owner` counts
as admin for company administration.

## Client registration is CIMD-only

The spec prefers Client ID Metadata Documents over Dynamic Client
Registration, so the server advertises `client_id_metadata_document_supported:
true` and does **not** expose a `registration_endpoint`. Claude identifies
itself with `https://claude.ai/oauth/mcp-oauth-client-metadata` and ChatGPT with
`https://chatgpt.com/oauth/client.json`, which the server fetches and
validates. DCR stays off.

On Cloudflare Workers there is no Node DNS resolver to pin, so
`src/cimd-transport.ts` implements the metadata fetch the runtime can support:
HTTPS only, `redirect: "manual"`, refuses 301/302/303/307/308 but lets `304 Not
Modified` through (Better Auth revalidates cached documents with
`If-None-Match`). Each redirect case has a test.

## Files

- `src/auth.ts` — Better Auth instance per request origin (issuer and resource
  identifier follow the origin, so localhost works in dev and the workers.dev
  URL in production).
- `src/cimd-transport.ts` — the Workers CIMD fetch transport.
- `src/identity.ts` — token claims → `{ userId, orgId, role }`, role from D1.
- `src/pages.ts` — minimal `/sign-in` and `/consent` pages for the OAuth flow.
- `src/index.ts` — routes `/api/auth/*` and `/.well-known/*` to Better Auth,
  `/sign-in` and `/consent` to the pages, and `/mcp` through `requireMcpAuth`.
- `src/notes.ts`, `src/tools.ts`, `src/resources.ts`, `src/server.ts` — notes
  scoped to the caller; admin-only `list_company_members` added.
- `migrations/0001_better_auth.sql` — the Better Auth D1 schema.

## Secrets

`BETTER_AUTH_SECRET` is a Worker secret binding. Locally it comes from a
git-ignored `.dev.vars`; deployed it is set with `cf workers secrets update`.
Only `.dev.vars.example` (placeholder) is committed.

## Client testing

- **Claude (claude.ai):** connected `https://learn-mcp-step-04.hanzalakhan010.workers.dev/mcp`
  as a custom connector. OAuth sign-in showed the `/consent` page with client
  `https://claude.ai/oauth/mcp-oauth-client-metadata` and scopes
  `mcp:tools offline_access`; after approving, `create_note` ran and returned a
  note ID. Screenshots: `claude.png` (consent), `claude-2.png` (connected),
  `claude-3.png` (note created).
- **ChatGPT (Plugins):** connected as a custom MCP server; the consent page
  showed client `https://chatgpt.com/oauth/client.json` with scopes
  `openid email offline_access mcp:tools`; `create_note` succeeded and returned
  the saved note. Screenshots: `chatgpt.png` (app), `chatgpt-2.png` (note
  created).
- **MCP Inspector:** tested discovery metadata and the OAuth flow. The
  Inspector must be set to the **Modern (2026-07-28)** protocol era for this
  server. Because the server is CIMD-only, a public client was created by hand
  (via `/api/auth/oauth2/create-client` after signing in) and its `client_id`
  supplied to the Inspector.

## Practice

Practice: 1 C, 2 C, 3 D, 4 A, 5 B, 6 A, 7 B, 8 D, 9 C, 10 C, 11 B, 12 D, 13 C, 14 B, 15 A

## Defence

https://www.loom.com/share/cf0c414eeaf44556bb1bc43208cc8abc

## Reflection

- **What I learned:** CIMD and DCR — the two ways an MCP client registers itself. CIMD is how thousands of agents can authenticate to one server in parallel, without a shared secret.
- **What was hard and how I got past it:** making the defence video and presenting the work. I got past it by walking through the code once, then recording until it was clear.
- **What I'll learn next on my own:** using the MCP Inspector to fully test an MCP server end to end.
