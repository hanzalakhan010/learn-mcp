Live MCP URL: https://learn-mcp-step-07.hanzalakhan010.workers.dev/mcp

# Step 07 notes

## Verification

- `npm run typecheck`: passed
- `npm run build`: passed
- `npm test`: 30 tests passed
- `test/tenancy/`: 21 cross-tenant tests passed
- `npm run smoke`: passed against the deployed Worker
- Shared Hyperdrive: query caching disabled
- Enterprise Hyperdrive: query caching disabled
- Migration parity: migrations 001 through 005 are applied to shared, shared-test, enterprise and enterprise-test

## Architecture evidence

- The company is selected during OAuth and fixed in the access token.
- Membership and role are checked in D1 on every MCP request.
- Shared companies use forced RLS through the shared Hyperdrive binding.
- Enterprise companies use the dedicated Hyperdrive binding with the same schema.
- Settings cache keys start with `org:<orgId>:` and are invalidated on update.
- No tool accepts a company ID or user ID.

## Client evidence

- Claude (`claude.png`): Account A reported the shared tier, returned its own exact order, and returned zero rows for Account B's exact order.
- ChatGPT (`chatgpt.png`): Account B reported the enterprise tier, returned its own exact order, and returned zero rows for Account A's exact order.
- Settings stayed separate: Account A used USD/month 1/threshold 1111; Account B used PKR/month 7/threshold 2222.

## Practice questions

Practice: 1 B, 2 B, 3 A, 4 C, 5 C, 6 B, 7 A, 8 C, 9 C, 10 B, 11 B, 12 D, 13 C, 14 D, 15 D

Score: 4/15

### What I need to revisit

- Choosing isolation by customer: shared tables with RLS for most companies and a dedicated database for enterprise requirements.
- Re-checking current membership and role before delayed background work writes anything.
- Applying migrations to every shared and dedicated database with one migration runner.
- Proving a test can catch a leak by planting a fault, rather than trusting coverage alone.
- Tenant fairness: per-company limits for noisy neighbours, followed by a dedicated tier when needed.
- Architecture enforcement: agent instructions plus a CI check that blocks boundary violations.
- Per-company SSO: link the company's OIDC provider to its organization instead of creating another Worker URL.
- Company closure: stop sign-ins and remove data from every store, not only the D1 organization row.
- Schema-per-tenant trade-offs: stronger separation than shared tables, but repeated migrations and catalog growth.
- Keeping tier selection inside the tenant router so tools remain tier-agnostic.
- Making removal effective on the next request through a live membership check.

## Reflection

What I learned: I learned how shared tables, separate schemas and dedicated databases provide different levels of tenant isolation, and why Stockroom uses shared tables with RLS by default and a dedicated database for enterprise companies.

What was hard and how I got past it: The KV settings leak was hard to understand at first. A global `settings` key lets companies overwrite each other, so I got past it by building every cache key with the tenant helper, such as `org:<orgId>:settings`.

What I will learn next on my own: I will learn how to enforce tenant fairness with per-company limits and prevent one noisy neighbour from slowing down everyone else.
