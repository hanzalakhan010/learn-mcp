# Step 17 tenancy decision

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
- Logs and traces: each line carries the company and request ID, so one company's activity can be found without opening its data. Log an error's type and short code, never its message, token claims, query arguments, rows, invitations, or email addresses.
- Future state and background work: Durable Object names use `org:<orgId>:user:<userId>` and every message carries `{ orgId, userId, requestId }`; handlers must re-check authority before consequential work.

- Events: each company has one `CompanyEvents` Durable Object, named `org:<orgId>:events`, holding its members' webhook subscriptions. The list an event is sent to is read from that object, so it cannot contain another company's subscriber. Each subscriber's membership is read from D1 again just before every send and every retry. `event_outbox` is under the same forced RLS as every other table.

## Company lifecycle

Creating an organization creates a shared-tier registry row. An admin may invite an email address and choose `admin` or `member`; this server does not send email. The invitation link is accepted only in a signed-in browser session whose verified email exactly matches the pending invitation. Removing a member takes effect on the next MCP request because membership is checked live.

Changing the active company does not mutate an existing connector token. The user selects a company during a new OAuth connection, and must disconnect and reconnect to switch. Closing a company is deliberately not exposed as a tool: it requires a reviewed operation that blocks sign-in, revokes access, deletes or retains data according to policy across D1, Neon, KV and dedicated resources, and records an audit event.

## Test evidence

Step 17, 2026-12-28: `npm test` passed 141 tests in 15 files, in the Workers runtime. The tests for each cross-tenant attack are listed in [SECURITY.md](SECURITY.md), risks R4 and R5. New in this step: `test/every-tool.spec.ts` runs all 29 tools as one company beside another company's marked data, and fails when a tool is missing from its list. CI runs the whole suite on every push.

From step 16:

- `audit_log` is under the same forced row-level security as every other business table, and an admin sees only their own company's entries.
- A confirmation made in one company is refused in another.
- Background work with no person behind it runs as `service:imports`, `service:reports` or `service:events`.
