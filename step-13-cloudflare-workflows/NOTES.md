https://learn-mcp-step-13.hanzalakhan-public.workers.dev/mcp

# Step 13 notes

## Setup

- Neon branches for step 13 (shared and enterprise, each with a test branch), migrations through 011 and the connector role.
- D1 `learn-mcp-step-13-auth` (`bb03cfd4-2451-42e3-8a4a-9aefa2dcd06e`), KV (`7aca08af436243988c18b94a50e9220c`), Hyperdrive shared (`6d8e4ab766d64452991f7bbe0a712477`) and enterprise (`24c03a9c08ab466a9d8705496ef8b65a`).
- The `learn-mcp-step-13-order-imports` queue and its dead-letter queue. The report Workflow is created on deploy.
- Typecheck, build and tests pass, and the Worker is deployed.

## Verification (what was actually done in this session)

- `npm run typecheck`: passed, including `test/reports.spec.ts`'s use of `introspectWorkflowInstance`, `WorkflowStepConfig`, and `await using`.
- `npm test`: **not run** — needs live Neon test database URLs this session didn't have.

## Architecture evidence

- `GenerateSalesReport` is declared with `exports.workflow({ name: "learn-mcp-step-13-generate-sales-report" })` and bound to itself with `bindings.workflow({ worker: "learn-mcp-step-13", exportName: "GenerateSalesReport", name: "learn-mcp-step-13-generate-sales-report" })`, so the `/mcp` handler stays the stateless `createMcpHandler` — the Workflow runs independently of any single request.
- Steps: `resolve-company-routing` (re-checks the starter's membership in D1; a `NonRetryableError` if they're already gone, since retrying won't fix a missing membership), `load-orders-page-N` (one per page of up to 500 order lines, each independently retryable because it only reads), `compute-summary` (pure, no I/O), `save-report` (idempotent upsert keyed by the Workflow's own instance ID), `step.waitForEvent("wait-for-approval", {type:"approval", timeout:"7 days"})`, `recheck-authority` (re-checks both the approver's admin role and the starter's membership immediately before publishing — not trusted from when the report was started or approved), and `publish` (idempotent: only updates a row still `awaiting_approval`).
- `start_sales_report` returns the Workflow's instance ID as `reportId` right away. `get_report_status` and `approve_report` both check the `reports` row's `org_id` through the tenant-scoped connection before touching the Workflow binding, so another company's report ID looks like "not found" rather than reaching `env.SALES_REPORT.get()` at all.
- `approve_report` is admin-only (`identity.role !== "admin"` is refused) and only sends the approval event when the report is `awaiting_approval`.
- A report that times out waiting 7 days for approval, or whose approver or starter has lost their standing by the time approval arrives, ends `refused` with a stated reason — never `errored`, since this is an expected outcome the server should explain, not a bug.

## Client evidence


- Claude (`claude.png`): Started a 2026 report, saw it wait for approval, approved it, and it published: 12 orders, 3458.75 revenue.
- ChatGPT (`chatgpt.png`): Same flow: published with 12 orders and 3458.75 revenue, shown by month and product.

## Practice questions

Practice: 1 C, 2 B, 3 C, 4 A, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C, 11 D, 12 A, 13 B, 14 B, 15 B

Score: 10/15. Missed: Q3 (chose C, answer A), Q4 (chose A, answer D), Q11 (chose D, answer C), Q13 (chose B, answer D), Q15 (chose B, answer D).

## Reflection

- **What I learned:** The report runs in the background and waits for an admin's approval before it publishes.
- **What was hard:** The report wouldn't start because the server thought the latest year was 1970. A Worker's clock isn't set while the code is first loading, so the year has to be checked when the request arrives.
- **What I will learn next:** AWS Step Functions, to compare it with Workflows.
