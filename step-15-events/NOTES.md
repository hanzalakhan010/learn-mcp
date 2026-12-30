https://learn-mcp-step-15.hanzalakhan-public.workers.dev/mcp

# Step 15 notes

The server records two events, `order.created` and `sales.threshold_reached`, and sends them to subscribers by webhook. `list_recent_events` returns the same events to clients that cannot receive them.

## How an event travels

1. `createSalesOrder` writes the order and its event rows to Neon in one transaction (`src/events/outbox.ts`). If the order rolls back, so do its events.
2. After the commit, the event IDs go to the `learn-mcp-step-15-events` queue. If that fails, the order still succeeds and an alarm queues the event about a minute later.
3. The consumer (`src/events/consumer.ts`) claims the row, so a duplicate message is not sent twice, and sends it to the company's subscribers.
4. A failed send waits in the same queue and is tried again. The message holds no webhook secret.

Every event has an ID that never changes, so a receiver can drop a copy.

## Choices

- **SDK 2.6.0.** Step 14 used 2.4.0. Version 2.6.0 adds an Events runtime, still marked experimental, and needs `agents` 0.38.1. The Tasks code from step 14 is unchanged.
- **Webhook only.** Poll and push keep their place in memory, and this Worker keeps nothing in memory between requests.
- **Subscriptions live in one Durable Object per company** (`CompanyEvents`), not in each user's `UserState`. An event for the whole company then has one list to read, and that list cannot contain another company. The cost is that one object holds every member's subscriptions, so each person is limited to 20.
- **The threshold already sent is recorded in Neon**, not in a Durable Object. A unique key on month and threshold makes "only once" part of the order's own transaction. A lock per company and month stops two simultaneous orders from both missing the crossing.
- **The threshold is `salesThreshold`** in the company settings. 0, the default, turns the event off.
- **CSV imports do not send `order.created`**, because one file can hold 500 old orders. They still count towards the threshold.
- **An alarm finds lost events, not a timer that runs all day**, which would keep Neon awake and use up its free compute hours.

## Webhook safety

The URL comes from the client, so `src/events/webhook-sender.ts` checks it on every send: https on the normal port, a host name rather than an IP address, only public addresses in DNS, no redirects followed, and a 5-second limit.

One gap remains: `fetch` looks the name up again after the check, so a host could change its answer in between.

## Example flow

1. An admin sets `salesThreshold` with `update_company_settings`.
2. An order takes the month over it, and `sales.threshold_reached` is recorded and sent.
3. The model sees the event, or finds it with `list_recent_events`, which suggests `start_sales_report`.
4. After the user agrees, the report starts as a task and the `TaskStatus` widget shows its progress.

## Client support

From the [client matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 2026-12-22:

| Client | Events |
| --- | --- |
| Claude on the web, Claude Desktop | No entry |
| Claude Code | Poll and push, which this server does not offer |
| ChatGPT | Webhook |

[ChatGPT's guide](https://developers.openai.com/plugins/build/mcp-events) and the MCP spec differ on three details:

- **Where events are advertised.** The spec uses `capabilities.extensions`, and ChatGPT looks for a top-level `capabilities.events`. The server now sends both to clients on 2026-07-28 or later (`src/server.ts`).
- **How `webhook-id` is set**, and **the error code when a callback fails its check**. Here the server follows the spec, through the SDK.

## Client evidence

- **ChatGPT, 2026-12-23** (`chatgpt.png`): it set the threshold, created an order, read both events with `list_recent_events`, and started the report they suggest. The `TaskStatus` and sales chart widgets rendered.
- **ChatGPT events** (`chatgpt-events.png`): the plugin page lists both events. A real subscription was not possible: ChatGPT said it could not subscribe, and [event-triggered tasks](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt) are not available on the Free plan, which this account uses.
- **Claude on claude.ai, 2026-12-23** (`claude.png`): it set the threshold, created one order through the draft tools, read both events with `list_recent_events` and showed the sales chart. The client matrix has no Events entry for Claude, so there is no real subscription.
- **Found there and fixed:** Claude reported only event counts, because the details were only in `structuredContent`. The events, draft and order-form tools now repeat them in the text. The screenshot was taken before this fix.

## How to run the tests

The tests use two local Docker databases instead of Neon:

```bash
docker run -d --name step15-test-shared -e POSTGRES_USER=owner -e POSTGRES_PASSWORD=local -e POSTGRES_DB=neondb -p 127.0.0.1:55415:5432 pgvector/pgvector:pg17
```

```bash
docker run -d --name step15-test-enterprise -e POSTGRES_USER=owner -e POSTGRES_PASSWORD=local -e POSTGRES_DB=neondb -p 127.0.0.1:55416:5432 pgvector/pgvector:pg17
```

Fill in `.dev.vars` from `.dev.vars.example`, then run `npm run migrate`, `npm run setup:connector` and `npm test`.

## Verification

- `npm run typecheck` and `npm run build`: passed.
- `npm test`: 101 passed on 2026-12-29, 26 of them in `test/events.spec.ts`.
- The new tests cover rollback, a lost queue message, duplicates, two orders crossing the threshold together, retries, unsubscribing, private addresses, a removed member, and one company never receiving another's events.
- I removed the threshold lock, the membership check and the DNS check one at a time. The first lock test still passed, so it was rewritten. Now a test fails for each one.
- Two gaps carried over from step 14 are closed. An import checks membership before every row, and a report checks the approver again on every attempt to publish. The test for each one failed on the old code.
- Deployed again on 2026-12-29. `npm run smoke` passes against the live server.
- **Fixed in that deploy: random HTTP 500s.** Better Auth finishes setting itself up in the background, and Workers drops that work if the first request ends too soon. Every later request on that instance then failed. `getAuth` now waits for the setup before keeping the instance, and `test/cold-start.spec.ts` fails without that line. After it, 90 requests gave no 500.
- `npm run live:events` passes: two companies received real signed webhooks through a temporary tunnel, only their own, and none after unsubscribing. It needs Docker. It passed 4 of 4 on 2026-12-29, after the last deploy.
- `npm run check:claude`: 6 of 6 prompts called the expected tools in real Claude, through the `claude` command. Results are in `evals/claude-results.md`.
- Not done yet: a real subscription from a paid ChatGPT plan.

## Setup

- The demo products need embeddings once per database, or product search finds nothing: run `npm run embed` with `SHARED_POLICY_ORG_ID` and `ENTERPRISE_POLICY_ORG_ID` set to the demo company in `scripts/seed-demo.ts`.
- Second Cloudflare account. D1 `learn-mcp-step-15-auth`, KV `learn-mcp-step-15-settings`, and queues for imports and events, each with a dead-letter queue.
- Neon project `learn-mcp-step-15` with branches `step-15-shared` and `step-15-enterprise`, migrations 001 to 015 applied, and the connector role `stockroom_step15_connector`.

## Project defence

<!-- TODO (yours): add the link to your step 15 defence video, up to 5 minutes -->

## Reflection

- **What I learned:** With events, the server can speak first. It tells the app that something happened, instead of waiting to be asked.
- **What was hard and how I got past it:** In claude.ai the sales threshold was set, but the approval for the order timed out. I ran it again and approved it in time.
- **What I will learn next:** Event-driven design: when to use events instead of asking again and again.
