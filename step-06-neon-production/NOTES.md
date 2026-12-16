# Step 06 notes

Live MCP URL: https://learn-mcp-step-06.hanzalakhan010.workers.dev/mcp

## What I built

- Production branch: `step-06`
- Local development branch: `step-06-dev`
- Automated test branch: `step-06-test`
- Hyperdrive config: `1240e9212eba4844b106da8c8a7cfcc3`
- Runtime role: `stockroom_step06_connector` with `NOBYPASSRLS`
- Tools added: `list_orders`, `get_sales_summary`, `create_order`

```mermaid
flowchart LR
    Token[Verified_company] --> ForTenant[forTenant_transaction]
    ForTenant --> Setting[Transaction_local_tenant]
    Setting --> Hyperdrive[Hyperdrive_cache_off]
    Hyperdrive --> Connector[Restricted_connector]
    Connector --> RLS[Forced_RLS]
    RLS --> Rows[Company_rows_only]
```

Hyperdrive pools database connections for short-lived Worker requests. Its
query cache is disabled because identical SQL text can run under different
transaction-local company settings; a shared cached result could otherwise
cross the tenant boundary.

The owner URL is used only by local migration and seed scripts. The deployed
Worker receives no Neon URL and connects only through the Hyperdrive binding.

## Row-level security proof

All five normalized tables and the three retained staging tables have RLS
enabled and forced. Every policy uses the same expression for `USING` and
`WITH CHECK`:

`org_id = current_setting('app.tenant_id', true)`

The tests prove:

- the connector is not a superuser, has no `BYPASSRLS`, and cannot `TRUNCATE`;
- a query outside `forTenant` fails closed;
- company A cannot read or insert company B rows in any tenant table;
- every data-returning tool shows the caller's own rows and no Bob-only marker;
- registered business reads keep an explicit `org_id` predicate as defense in depth.

## Fault exercise

| Planted fault | Check that caught it |
| --- | --- |
| `customers` policy changed to `WITH CHECK (true)` | The policy-shape assertion and cross-tenant insert test both failed. |
| `answer_business_question` moved outside `forTenant` | The tool data matrix and the existing own-company report test both failed because the query failed closed. |
| `list_orders` query removed its explicit `org_id` predicate | The static tenant-query audit failed while runtime RLS still isolated rows. |

Each fault was removed after its expected failing run. The final typecheck and
test suite run against the fault-free implementation. The final suite passed
22 tests.

## Production verification

The deployed smoke test completed a fresh OAuth flow, seeded only the new
account's company, listed all six tools, paged orders, requested a product
summary and created an order. Because the deployed Worker has no Neon
connection-string secret and `src/db/client.ts` reads only
`env.DATABASE.connectionString`, these successful database calls prove the
production path used the bound Hyperdrive configuration.

## Manual client checks

- `claude.png` shows two order pages, a product summary and a created order.
- `chatgpt.png` shows two order pages, a product summary and a created order.

## Practice question answers

My answers: B, C, D, C, B, B, C, C, B, A, C, D, D, B, B

Score: 7/15

Questions to review: 3, 4, 6, 7, 9, 10, 11 and 15.

## What I need to revisit

1. **Transaction-local tenant context (Question 3).** A pooled connection may
   serve different companies over time. Set the company inside a transaction
   with `set_config('app.tenant_id', orgId, true)`. The final `true` makes the
   setting transaction-local so it disappears at commit or rollback.
2. **Model-sized responses (Question 4).** Large result sets waste context and
   may be truncated. Use stable cursor pagination for lists and compact
   summaries for totals.
3. **How a Claude project thread reaches local work (Question 6).** A local
   thread works on the live local folder through Remote Control. Files merely
   added as context are copies, not a live editable project folder.
4. **Project-scoped MCP access (Question 7).** Give development tools the least
   access needed and scope them to this project. Do not expose an owner
   connection at user scope across every repository.
5. **Proving isolation (Question 9).** Use a company-by-table and
   company-by-tool data matrix. Plant known faults to prove the tests can fail;
   a green test that has never caught a fault is weaker evidence.
6. **Existence leaks (Question 10).** Return the same “not found” response for a
   missing row and another company's row. Different messages reveal that the
   other company's record exists.
7. **RLS write protection (Question 11).** `USING` controls which existing rows
   can be read or changed. `WITH CHECK` controls which new row values may be
   written. Both must enforce the same company expression.
8. **Why the connector role still matters (Question 15).** `FORCE ROW LEVEL
   SECURITY` makes the table owner follow policies, but the owner can still
   alter the schema, disable or drop policies, or truncate data. A restricted
   connector cannot undo those guards and has no `BYPASSRLS`.

### Topics I want to explore further

- **Hyperdrive query caching.** Learn how cache keys are formed and why a cache
  that cannot see `app.tenant_id` is unsafe for transaction-scoped
  multi-tenancy. This step disables query caching.
- **Failing closed when tenant context is missing (Question 12).**
  `current_setting('app.tenant_id', true)` returns `NULL` when the setting is
  absent. `org_id = NULL` is not true, so the policy returns no rows. This
  protects a forgotten setting, but not a wrongly selected company.
- **Owner-created views.** Explore `security_invoker` views so queries use the
  connector's RLS policies instead of silently running with owner rights.

## Reflection

What I learned: I learned how Hyperdrive pools database connections and can
cache query results at the edge. In this multi-tenant design, I also learned
why its query cache is disabled: the cache does not know the transaction-local
company setting and could return one company's result to another.

What was hard and how I got past it: Understanding the owner role in RLS was
hard. `FORCE ROW LEVEL SECURITY` makes the table owner follow policies, but the
owner can still change or drop those policies and alter the schema. The
separate connector role and the planted-fault tests helped me understand why
least privilege is still required.

What I will learn next on my own: I will explore Hyperdrive caching and RLS
roles further, including how `current_setting('app.tenant_id', true)` fails
closed when tenant context is missing and how owner-created views need
`security_invoker` so they do not bypass the caller's policies.
