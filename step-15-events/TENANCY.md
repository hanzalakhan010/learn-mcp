# Step 15 tenancy decision

## Isolation models

| Model | Isolation | Cost and operations | Migrations | Noisy neighbours | Backups and compliance |
| --- | --- | --- | --- | --- | --- |
| Pool: shared schema with forced RLS | Logical isolation enforced by PostgreSQL on every business table | Lowest cost and one shared connection pool | Applied once per database | Shared compute; contain with per-company limits | Shared backup and recovery boundary; suitable for the standard tier |
| Bridge: schema per company | Separate namespaces, but one database and compute boundary | More catalog objects and routing complexity | Must be applied to every schema | Compute remains shared | Per-company restore is still operationally difficult |
| Silo: database per company | Strong database boundary | Highest cost and more bindings and lifecycle work | The same numbered migration set must reach every database | Dedicated compute can prevent interference | Best fit for contractual isolation, restore, residency, and compliance needs |

Stockroom uses the pool model by default: shared business tables, `org_id` in every key, forced row-level security, a connector role without `BYPASSRLS`, and one transaction-local `app.tenant_id`. Enterprise companies use the silo model through the `enterprise` Hyperdrive binding. Tool and skill code is identical for both tiers; only the database router sees the tier.

## Tenant boundaries

- OAuth: a user chooses a company after sign-in. The OAuth consent `referenceId` and access-token `org` claim are that exact company. Switching requires reconnecting.
- D1: Better Auth owns users, sessions, organizations, memberships, and invitations. The tenant registry maps each organization to `shared` or `enterprise`.
- Neon: every business row, company setting, and company playbook (`company_playbooks`) has `org_id`. All access goes through one tenant-scoped transaction under forced RLS.
- KV: cache keys are built with `tenantKey` as `org:<orgId>:settings` and `org:<orgId>:playbook`.
- MCP tools: no input schema accepts a company ID or user ID. Membership and role are read live on every request; `update_company_playbook` is admin-only.
- Skills over MCP (`io.modelcontextprotocol/skills`): attached per request with a tenant-scoped `SkillSource` and `cacheHint: { ttlMs: 0, cacheScope: "private" }`. Every caller sees the shared `monthly-sales-review` skill (which contains no company data) plus only their own `skill://stockroom/org/<orgId>/company-playbook/SKILL.md`. Admin-entered playbook text is rendered strictly as quoted data under a clear safety boundary, and any settings change updates the SHA-256 digest so clients re-approve before loading.
- Resources and prompts: only static MCP App widget resources (`ui://stockroom/...`) appear in `resources/list`, and `resources/read` on `skill://` URIs enforces the caller's tenant boundary. Prompts remain empty.
- Logs: log operation and connection errors only, never token claims, query arguments, rows, invitations, or email addresses.
- Future state and background work: Durable Object names use `org:<orgId>:user:<userId>` and every message carries `{ orgId, userId, requestId }`; handlers must re-check authority before consequential work.

- Events: each company has one `CompanyEvents` Durable Object, named `org:<orgId>:events`, holding its members' webhook subscriptions. The list an event is sent to is read from that object, so it cannot contain another company's subscriber. Each subscriber's membership is read from D1 again just before every send and every retry. `event_outbox` is under the same forced RLS as every other table.

## Company lifecycle

Creating an organization creates a shared-tier registry row. An admin may invite an email address and choose `admin` or `member`; this server does not send email. The invitation link is accepted only in a signed-in browser session whose verified email exactly matches the pending invitation. Removing a member takes effect on the next MCP request because membership is checked live.

Changing the active company does not mutate an existing connector token. The user selects a company during a new OAuth connection, and must disconnect and reconnect to switch. Closing a company is deliberately not exposed as a tool: it requires a reviewed operation that blocks sign-in, revokes access, deletes or retains data according to policy across D1, Neon, KV and dedicated resources, and records an audit event.

## Test evidence

Step 15, 2026-12-23: `npm test` passed 97 tests in 11 files. The list below is the earlier evidence, carried over from previous steps.

- Date: 2026-12-18 UTC
- Command: `npm test`
- Result: 44 tests passed across six test files in the Workers runtime (`workerd`).
- Skills extension result: `skills/list` and `skills/get` returned `cacheScope: "private"` and `ttlMs: 0` under MCP 2026-07-28, and `SkillsClient.read()` verified SHA-256 digests and frontmatter for `monthly-sales-review` (plus `references/review-template.md`) and `company-playbook`.
- Cross-tenant skill isolation: Alice (shared), Charlie (shared), and Bob (enterprise) each saw only their own `company-playbook` in `skills/list`, and cross-company `skills/get` and `resources/read` requests were refused.
- Digest rotation & prompt-injection defense: updating a company's playbook rotated its SHA-256 digest immediately, and admin-entered text was rendered strictly as `> ` quoted data under a safety boundary with fenced delimiters neutralized.
- Authority & validation: non-admin `member` calls to `update_company_playbook` were refused with Forbidden, and inputs over 600 characters or containing control characters were rejected.
- Database RLS: every business table is enforced under forced RLS with matching `USING` and `WITH CHECK` policies on `app.tenant_id`, and `stockroom_step15_connector` has `rolbypassrls = false`, `rolsuper = false`, and no `TRUNCATE` privilege.
- Durable Objects: `UserState` names begin with `org:<orgId>:user:<userId>`, built only from the verified tenant context. Drafts and exact write counters cannot be selected by tool input or shared across companies.
