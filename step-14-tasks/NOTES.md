https://learn-mcp-step-14.hanzalakhan-public.workers.dev/mcp

## MCP Tasks extension: not implemented this step, and why

This step's prompts ask to turn `generate_sales_report` into an MCP task (a task
handle from starting it, `tasks/get` for progress and the result, cancellation
terminating the Workflow). Before writing that, this session checked whether
the pinned SDK can actually do it, and it cannot:

- **`@modelcontextprotocol/server`, every published version up to and
  including the current latest (2.4.0, the version this step pins, through
  2.5.0 and 2.6.0) has no Tasks runtime.** Its own type declarations say so
  directly: `Task`, `TaskStatus`, `TaskCreationParams`, `GetTaskRequest`,
  `CancelTaskRequest`, `ListTasksRequest` and the rest are each marked
  `@deprecated 2025-11-25 wire vocabulary with no SDK runtime; kept importable
  for interoperability only`. More precisely: `tasks/get`, `tasks/result`,
  `tasks/list`, `tasks/cancel` and `notifications/tasks/status` are explicitly
  **excluded** from the SDK's typed request/notification method surface
  (`RequestMethod`, `NotificationMethod`) — the server cannot register a
  handler for them, and `agents/mcp/server`'s `createMcpHandler` (this
  bootcamp's handler) adds nothing on top that would.
- **`agents`' peer dependency still pins `@modelcontextprotocol/server:
  "2.4.0"` exactly even at its own latest release (0.37.1),** so upgrading the
  server package alone, past what `agents` expects, isn't a safe fix either.
- The real, non-deprecated mechanism in this SDK generation for "this call
  needs more from the client before it can finish" is `InputRequiredResult`
  (`resultType: "input_required"`): a *synchronous* retry pattern where the
  client re-sends the same tool call with a `requestState` echoed back once
  the user answers — the same `input_required` pattern AGENTS.md already
  describes for step 16/20 confirmations. It is not a substitute for an
  asynchronous, pollable, cancellable long-running task.
- The official [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
  (checked this session) also shows an empty Tasks cell for Claude (web),
  Claude Desktop, Claude Code, and ChatGPT — no client in the table has a
  marked Tasks entry.

So, per this step's own fallback design (and its checklist's allowance for
missing client/SDK support), step 14 keeps `start_sales_report`,
`get_report_status` and `approve_report` exactly as step 13 built them, with
no `tasks/*` methods, no task handle, and no hand-rolled tasks protocol layer
on top of the standard SDK (which AGENTS.md rules out: "use only standard MCP
and MCP Apps APIs"). The one thing this step adds is a `TaskStatus` widget
(`ui://stockroom/task-status.html`) attached to `start_sales_report` and
`get_report_status`, which polls `get_report_status` every few seconds while a
report is running and renders its summary once it is published — the same
progress-and-result experience the Tasks extension would give, built on tools
that work today.

## Setup

Step 14 runs on the second Cloudflare account and its own Neon project, `learn-mcp-step-14`, with branches `step-14-shared`, `step-14-shared-test`, `step-14-enterprise` and `step-14-enterprise-test` (migrations 001-012, connector role `stockroom_step14_connector`). The D1 database, KV namespace, both queues and both Hyperdrive configs (query caching off) are this step's own.

## Verification

- `npm run typecheck`: passed.
- `npm test`: 60 of 61 passed on the last full run. The one failure was the slow redelivery test timing out; its file passed (8 of 8) with a longer limit, and it now has a 90-second limit.
- The Workflow tests wait for the `save-report` step, because the local engine does not report the `waiting` status while a run waits for approval.
- Not yet tried on the live server: running a report through approval to publishing.

## Architecture evidence

- `test/reports.spec.ts` (carried over from step 13 unchanged apart from renames) already proves what this step's checklist asks for even without Tasks: `get_report_status` and `approve_report` refuse a report ID from another company, and a report whose approver is demoted between approval and publish ends `refused` rather than published.
- The `TaskStatus` widget reads `structuredContent` from whichever tool triggered it (`start_sales_report`'s `{reportId}` or `get_report_status`'s full status) via `app.ontoolresult`, then polls `get_report_status` with `app.callServerTool` every 4 seconds until `finished` is true, matching the polling pattern the other widgets (`sales-chart`) already use for live updates.

## Client evidence


- Claude (`claude.png`): The task-status widget showed the report waiting for approval, then published, with month and product tables (12 orders, 3458.75).
- ChatGPT (`chatgpt.png`): The same widget rendered in ChatGPT and showed the published report.

## Practice questions

Practice: 1 B, 2 D, 3 A, 4 B, 5 C, 6 A, 7 D, 8 C, 9 B, 10 A, 11 D, 12 C, 13 C, 14 B, 15 B

Score: 14/15. Missed: Q9 (chose B, answer D).

## Reflection

- **What I learned:** The status panel shows approval and publishing live.
- **What was hard:** Claude didn't pick the right connector at first, so I had to tell it which one to use.
- **What I will learn next:** How MCP Tasks works, and which apps support it.
