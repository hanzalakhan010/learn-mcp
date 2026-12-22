https://learn-mcp-step-14.hanzalakhan-public.workers.dev/mcp

## MCP Tasks

`start_sales_report` returns an MCP task to clients that support the [Tasks extension](https://modelcontextprotocol.io/extensions/tasks/overview), and a plain report ID to all others. It was deployed on 2026-12-22. The screenshots below were taken before that, so they show only the plain tools.

- **Handle:** the task ID is the report ID, which is also the Workflow instance ID. The report row is saved as `running` before the reply, so a status check always finds it.
- **Where it lives:** `src/reports/tasks.ts`. The SDK (2.4.0) has types for Tasks but no runtime, so this file registers `tasks/get`, `tasks/update` and `tasks/cancel` with the SDK's `setRequestHandler`.
- **Support is checked on every request.** A client that did not declare Tasks never gets a task, and gets error `-32021` if it calls a `tasks/*` method.
- **Isolation:** another company's task ID gets the same answer as a missing one. Only the person who started the report, or an admin, can cancel it.
- **Cancelling** marks the report `cancelled`, then terminates the Workflow run. A finished or cancelled report cannot change afterwards.
- **Fallback:** `get_report_status`, `approve_report` and the `TaskStatus` widget work without Tasks.

| Report status | Task status |
| --- | --- |
| `running`, `awaiting_approval` | `working`, with a message |
| `published` | `completed`, with the report |
| `refused` | `completed`, with `isError: true` and the reason |
| `errored` | `failed` |
| `cancelled` | `cancelled` |

Two choices differ from the step's prompts:

- Waiting for approval shows as `working`, not `input_required`, because the admin who approves may not be the person whose client holds the task.
- There is no "more than a year" confirmation, because the tool only accepts one calendar year.

Client support, from the [client matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 2026-12-22: Claude on the web and Claude Code support Tasks. Claude Desktop and ChatGPT have no entry. I have not tried a task in a real client yet.

## Setup

Step 14 runs on the second Cloudflare account and its own Neon project, `learn-mcp-step-14`, with branches `step-14-shared`, `step-14-shared-test`, `step-14-enterprise` and `step-14-enterprise-test` (connector role `stockroom_step14_connector`). Migrations 001-013 are applied to all four; 013 adds the `cancelled` status that Tasks needs. The D1 database, KV namespace, both queues and both Hyperdrive configs (query caching off) are this step's own.

## Verification

- `npm run typecheck`: passed.
- Tests: all 69 passed on 2026-12-22, run in three groups at the same time. The tests need no Cloudflare sign-in, because remote bindings are off in `vitest.config.ts`.
- `test/report-tasks.spec.ts` covers the task from start to published report, clients without Tasks, another company's task ID, cancelling, who may cancel, a failed build, and a late save after a cancel.
- MCP's official Tasks client (`@modelcontextprotocol/ext-tasks` 0.2.3) also ran a report from start to published against the local server. That was a one-off check, not a saved test.
- The Workflow tests wait for the `save-report` step, because the local engine does not report the `waiting` status while a run waits for approval.

## Architecture evidence

- `test/reports.spec.ts` (carried over from step 13) proves the same isolation for the plain tools: `get_report_status` and `approve_report` refuse a report ID from another company, and a report whose approver is demoted between approval and publish ends `refused` rather than published.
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
