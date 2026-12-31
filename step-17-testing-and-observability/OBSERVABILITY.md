# Observability: where to look when something breaks

The server writes one JSON line for each tool call and each background job, and records a trace of every request. Cloudflare keeps both for seven days. The free plan stores 0.5 GB a day, so nothing is sampled out.

## What is recorded

| Record | Fields |
| --- | --- |
| `tool_call` | `tool`, `orgId`, `userId`, `requestId`, `outcome`, `durationMs`, and on failure `error` (its type) and `code` |
| `job` | `job`, `orgId`, `userId`, `requestId`, `outcome`, `durationMs` |
| A problem | A fixed sentence, the error's type and code |

**Outcomes** of a tool call are `ok`, `refused`, `rate_limited`, `confirmation_required` and `error`. A job can also be `retry` or `dropped`.

**Never recorded:** arguments, results, names, emails, tokens, or the text of an error, which can quote customer data. Query strings are removed, because sign-in redirects carry one-time codes.

**Spans we added** to Cloudflare's own: `tool <name>`, `db transaction`, `db connect`, `queue send`, `workflow create`, `workflow event` and `job <name>`.

## Where to look

| What you hear | Look for | Then |
| --- | --- | --- |
| "It says something went wrong" | `outcome` is `error` for that company | Read `error` and `code`, then open its trace |
| "It is slow" | The trace | Find the widest span |
| "My import never finished" | Jobs with the `requestId` of the `bulk_import_orders` call | `retry` means it is still trying. `dropped` means it gave up. |
| "My report is stuck" | Jobs starting with `report_` and the same `requestId` | A report waiting for approval is not stuck. See the delay below. |
| "I never got the webhook" | `event_publish` and `event_redeliver` jobs | The receiver may be refusing it |
| "It refused me" | `outcome` is `refused` | The company's own `list_audit_log` shows it too |
| HTTP 500, with no `tool_call` line | Level `error` | It failed before any tool ran |

A job has its own trace, separate from the call that started it. The `requestId` is what connects them.

## Commands

Ask Claude to run these from this folder.

- Live: `npx cf observability tail --worker learn-mcp-step-17`
- Stored: `npx cf o11y telemetry query`, with `--view events` for lines, `calculations` for counts and medians, and a filter such as `[{"key":"message","operation":"eq","type":"string","value":"tool_call"}]`
- In the browser: Cloudflare dashboard, **Workers & Pages**, `learn-mcp-step-17`, **Observability**

## Two things that look wrong but are not

- **Report logs arrive late.** Cloudflare delivers a Workflow's logs when the run goes to sleep, about five minutes after it starts waiting for approval. That run is then marked `canceled`.
- **`subscriptions/listen` requests are marked `canceled`.** The client closed its listening connection.

## What the first traces found

**1. Every later request on some instances failed with HTTP 500.** Better Auth sets itself up in the background. When the request that started it ended first, Workers dropped the work, and everything after it waited for a setup that never finished. `getAuth` now waits for it. `test/cold-start.spec.ts` fails without that line. This probably also explains the two unexplained 500s in step 16, but no logs were kept there.

**2. The Worker ran on the other side of the world from its database.** One transaction makes several round trips, at about 230 ms each from Singapore to Ohio. Two changes fixed it: `placement` in `cloudflare.config.ts` runs the Worker near the database, and the sign-in database was recreated in North America.

| Measured on 2026-12-28 | Before | After |
| --- | --- | --- |
| One database transaction, on the server | 1,169 ms | 82 ms (median of 50) |
| Sign-in lookup, on the server | 96 ms | 13 ms (median of 34) |
| `list_orders`, from Karachi | 1,492 ms | 923 ms |
| `create_order` with its confirmation, from Karachi | 5,447 ms | 1,977 ms |
| `get_company_settings`, from Karachi | 302 ms | 817 ms |

The last row is the price: a tool that needs no database now crosses the ocean once. The from-Karachi rows are medians of 3 to 6 calls.
