# Step 08 tenancy decision

## Isolation models

| Model | Isolation | Cost and operations | Migrations | Noisy neighbours | Backups and compliance |
| --- | --- | --- | --- | --- | --- |
| Pool: shared schema with forced RLS | Logical isolation enforced by PostgreSQL on every business table | Lowest cost and one shared connection pool | Applied once per database | Shared compute; contain with per-company limits | Shared backup and recovery boundary; suitable for the standard tier |
| Bridge: schema per company | Separate namespaces, but one database and compute boundary | More catalog objects and routing complexity | Must be applied to every schema | Compute remains shared | Per-company restore is still operationally difficult |
| Silo: database per company | Strong database boundary | Highest cost and more bindings and lifecycle work | The same numbered migration set must reach every database | Dedicated compute can prevent interference | Best fit for contractual isolation, restore, residency, and compliance needs |

Stockroom uses the pool model by default: shared business tables, `org_id` in every key, forced row-level security, a connector role without `BYPASSRLS`, and one transaction-local `app.tenant_id`. Enterprise companies use the silo model through the `enterprise` Hyperdrive binding. Tool code is identical for both tiers; only the database router sees the tier.

## Tenant boundaries

- OAuth: a user chooses a company after sign-in. The OAuth consent `referenceId` and access-token `org` claim are that exact company. Switching requires reconnecting.
- D1: Better Auth owns users, sessions, organizations, memberships, and invitations. The tenant registry maps each organization to `shared` or `enterprise`.
- Neon: every business row and company setting has `org_id`. All access goes through one tenant-scoped transaction.
- KV: settings cache keys are built as `org:<orgId>:settings`.
- MCP tools: no input schema accepts a company ID or user ID. Membership and role are read live on every request.
- Resources and prompts: this step exposes none. Unsupported paths stay unavailable rather than becoming an alternate data route.
- Logs: log operation and connection errors only, never token claims, query arguments, rows, invitations, or email addresses.
- Future state and background work: Durable Object names use `org:<orgId>:user:<userId>` and every message carries `{ orgId, userId, requestId }`; handlers must re-check authority before consequential work.

## Company lifecycle

Creating an organization creates a shared-tier registry row. An admin may invite an email address and choose `admin` or `member`; this server does not send email. The invitation link is accepted only in a signed-in browser session whose verified email exactly matches the pending invitation. Removing a member takes effect on the next MCP request because membership is checked live.

Changing the active company does not mutate an existing connector token. The user selects a company during a new OAuth connection, and must disconnect and reconnect to switch. Closing a company is deliberately not exposed as a tool: it requires a reviewed operation that blocks sign-in, revokes access, deletes or retains data according to policy across D1, Neon, KV and dedicated resources, and records an audit event.

## Test evidence

- Date: 2026-12-16 UTC
- Command: `npm test`
- Result: 30 tests passed across four test files in the Workers runtime.
- Shared-tier result: Alice's tools read and write only the shared test branch under her transaction-local company.
- Dedicated-tier result: Bob's tools route through the enterprise binding and cannot expose Bob-only markers to Alice.
- Planted missing-`WHERE` RLS result: a raw `SELECT org_id FROM orders` still returned only the transaction tenant.
- Removed-member and demoted-admin result: a removed member received HTTP 403 on the next request, and a demoted admin's settings update was refused.
- KV isolation result: settings were stored and read under distinct `org:<orgId>:settings` keys.
