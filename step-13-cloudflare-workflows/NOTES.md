https://learn-mcp-step-13.hanzalakhan-public.workers.dev/mcp

# Step 13 notes

## Setup still needed before this runs for real

- [ ] Create a Neon branch `step-13` from `step-12` (shared and enterprise), apply migrations 001–011 to all four (shared, shared-test, enterprise, enterprise-test), run `setup:connector` for `stockroom_step13_connector`'s password, and create `.dev.vars` from `.dev.vars.example`.
- [ ] Create this step's own Hyperdrive configs and replace the two placeholder IDs in `cloudflare.config.ts` (marked `TODO(step 13 setup)`).
- [ ] D1 auth DB, KV namespace and the carried-forward order-import queues: **done** — `learn-mcp-step-13-auth` (`605842b9-4f20-4304-a7a5-8ea8f22e6c53`), `learn-mcp-step-13-settings` KV (`c4bc906e2db74e119df066760c01752b`), `learn-mcp-step-13-order-imports` queue (`3d1f27f2e6614aac8e78074e91d7db99`) and its DLQ (`abb92cf70d4f4940b457bd24c58889aa`). Apply the D1 `migrations/` with `--local` first, then remote. The `generate-sales-report` Workflow needs no separate creation step: it is created on first deploy from `exports.workflow`/`bindings.workflow` in `cloudflare.config.ts`.
- [ ] Run `npm test` once the Neon branch exists — not run yet in this session, since no Neon credentials were available here. `test/reports.spec.ts` uses `introspectWorkflowInstance` (from `@cloudflare/vitest-plugin`, already a dependency) to drive the Workflow deterministically in tests.
- [ ] Deploy, then run the smoke test and the Claude/ChatGPT prompts in the README.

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

<!-- TODO: add what you observed in Claude and ChatGPT, and save screenshots as claude.png and chatgpt.png -->

- Claude (`claude.png`): …
- ChatGPT (`chatgpt.png`): …

## Practice questions

<!-- TODO: your own answers, then check against the answer key -->

## Reflection

<!-- TODO: in your own words — what you learned, what was hard and how you got past it, what you will learn next on your own -->
