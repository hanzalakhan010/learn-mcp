# Plan: steps 15 to 18

Written 2026-12-22 from the step 14 code at `fdcdc75`. Step 15 is being built; see `step-15-events/NOTES.md`.

Build the steps in order, because each one copies the last. Finish, commit and tag a step before copying it.

## Settle these first

| # | Decision | Needed by | Recommendation |
| --- | --- | --- | --- |
| 1 | **Hyperdrive runs out at step 17.** The free plan allows 10 configs per account and each step uses 2. Steps 12 to 14 use 6 on the second account, so steps 15 and 16 bring it to 10. | Step 17 | Put steps 17 to 20 on a third free account. They need 2 + 4 + 2 + 2 = 10. The alternatives are Workers Paid, or deleting the configs of graded steps, which takes those servers offline. |
| 2 | **Claude API key** for the automated evals. | Step 17 | **Decided:** use a key if the total stays under $10. Set the limit on the key itself. Rough estimate for one full run (about 231,000 input and 7,000 output tokens, not measured): $0.03 on Haiku 5.5, $0.53 on Sonnet 5.6, $1.06 on Opus 5.6. Thinking adds output tokens, so measure one run before repeating it. |
| 3 | **Custom domain.** It needs a domain that is an active zone on the same Cloudflare account. | Step 18 | **Decided:** no domain. Stay on `workers.dev` and give the reason in `NOTES.md`, as the zero-cost guide does. |

Checked on the account on 2026-12-22: steps 12 to 14 use 6 Hyperdrive configs and 3 D1 databases.

D1 is fine: 3 databases used on the second account, and at most 5 more through step 18, against a limit of 10.

**CI is already red.** `step-08-retrieval.yml` failed on the last push because the fork has no GitHub Actions secrets. Step 17 needs secrets too, so fix both then.

## Every step

1. Copy the previous step using "Copying a step" in `AGENTS.md`.
2. Create its own D1, KV, queues, two Hyperdrive configs (caching off), and a Neon project with four branches, as in steps 12 to 14.
3. Add a migration for the step's connector role. Update the hardcoded tool lists in the tests and `smoke-production.ts`.
4. Build, typecheck, run all tests, deploy, run the smoke script.
5. **You:** enter secrets, run the `hyperdrive create` commands, test in Claude and ChatGPT, take screenshots, write the reflection, commit, tag and push.

---

## Step 15: Events

### What changed since step 14

Step 14 uses MCP SDK 2.4.0, which has no Events runtime. **SDK 2.6.0 has one** (`@modelcontextprotocol/server/ext/events`), marked experimental. Upgrade to `@modelcontextprotocol/server` and `client` 2.6.0 with `agents` 0.38.1, and pin them. `agents` 0.35.0 only accepts server 2.4.0.

Leave the hand-written Tasks code alone. 2.6.0 also has a Tasks runtime, but moving to it is not part of this step.

### Design

| Topic | Choice | Why |
| --- | --- | --- |
| Delivery | Webhook, plus the `list_recent_events` tool | ChatGPT supports webhook only. The SDK's poll buffer and push loops live in memory, which a stateless Worker cannot rely on. |
| Event type | `emitOnly: true`, `replay: false`, poll and push off | The SDK recommends no replay for serverless hosts, and it lets failed sends retry through our own queue. |
| Outbox | New Neon table `event_outbox` with forced RLS, written in the order's transaction | A rolled-back order sends nothing, and a committed one is never lost. It also feeds `list_recent_events`. |
| Subscriptions | One new Durable Object per company, `CompanyEvents` | The SDK must list all subscribers to an event. With one object per company, that list cannot include another company. |
| Lost queue sends | `CompanyEvents` sets an alarm before the order commits, then sweeps unpublished rows | A frequent cron would keep Neon awake and could use up its free compute hours. |
| Threshold | Existing `company_settings.sales_threshold`; 0 means off | No new setting needed. |
| Threshold sent once | Unique key on company, month and threshold, with a per-company lock in the transaction | Two orders at the same moment cannot both miss the crossing or both announce it. |

The README's summary puts subscriptions and the last threshold in `UserState`. Its prompt 4 lets you choose, so explain this choice in `NOTES.md`.

### Build order

1. **Prove the risky part first.** Upgrade the packages, get the 69 existing tests passing, then register one event and list it from a client on a local Worker. If the SDK's Events runtime fails on Workers, hand-register the methods as step 14 did for Tasks.
2. Add the migration, then write outbox rows inside `createSalesOrder` (`src/sales/create-order.ts`). `create_order`, `submit_draft` and imports all go through it.
3. For CSV imports, skip `order.created` but still check the threshold. Otherwise one 500-row file sends 500 notifications.
4. Add an events queue and dead-letter queue. Messages carry the tenant envelope and event ID.
5. In the consumer, check each subscriber's membership in D1 just before sending, and drop anyone removed.
6. Write a webhook sender for Workers: https only, no private addresses, no redirects, 5-second timeout. The SDK's own sender is built for Node.
7. Add `list_recent_events`, and an example flow: threshold event, then `start_sales_report`, then the `TaskStatus` widget.

### Tests

- A rolled-back order leaves no event, and a failed queue send is recovered by the alarm.
- The same message delivered twice is sent once. A receiver can also drop copies by event ID.
- Two simultaneous orders crossing the threshold produce one event.
- Company B never receives or lists company A's events or subscriptions.
- A removed member stops receiving events.
- Private addresses, `http` URLs and redirects are refused.

### Risks

- **ChatGPT and the spec disagree** on two details: how `webhook-id` is set, and the error code for a failed callback. The SDK types follow the spec. Try a real ChatGPT subscription early.
- Claude on the web and Desktop show no Events entry in the client matrix. Use `list_recent_events` for `claude.png` and record the support status.

**You also need:** a project defence video.

---

## Step 16: Security hardening

Write `SECURITY.md` before changing code. These gaps are already visible in step 14:

| Gap | Where | Fix |
| --- | --- | --- |
| Membership is checked once per import batch, not per write | `src/imports/consumer.ts` | Re-check before each row |
| Publishing is a separate step from the authority check, so a retried publish can run after a demotion | `src/reports/workflow.ts` | Check and publish in the same step |
| One scope, `mcp:tools`, covers everything | `src/auth.ts`, `src/index.ts` | Add read, write and admin scopes with the SDK's `requireScopes`; keep the database role check |
| No confirmation on destructive tools | see below | Elicitation with sealed state |
| `update_company_playbook` overwrites text but says `destructiveHint: false` | `src/skills/playbook.ts` | Correct it |
| Deleting old policy passages relies on RLS alone | `src/retrieval/tools.ts` | Add `org_id` to the query |
| Only writes are rate limited | `src/user-state.ts` | Limit reads per user and sign-in per IP |
| No audit log | none | Add an `audit_log` table |

### Confirmations

| Tool | The user types |
| --- | --- |
| `remove_member` | The member's email |
| `add_policy_document`, only when replacing | The document ID |
| `update_company_playbook` | `replace` |
| `approve_report` | `publish` |
| `clear_draft` | `clear` |

Put this in one shared helper built on `createRequestStateCodec`, with a new secret, `CONFIRMATION_SECRET`. Bind the state to company, user, tool, arguments and a 5-minute expiry. Clients without elicitation use two calls. That is weaker, because the model could confirm for the user, so list it in `SECURITY.md` as a remaining risk.

### Build order

1. Threat model, ranked, including the step 15 webhooks and stored webhook secrets.
2. Token checks and scopes.
3. Confirmation helper, then the five tools.
4. Authority fixes in the consumer, the Workflow and events.
5. Input limits, untrusted-text marking and widget escaping.
6. Rate limits, audit log and secret rotation notes.
7. Link every risk in `SECURITY.md` to a passing test.

### Tests

- Wrong audience, wrong issuer, expired token, and missing scope.
- Confirmation state that is missing, changed, expired, or replayed from another user or company.
- Removal in the middle of an import, and demotion between approval and publish.
- An injected instruction causes no write. The CSV has no name column, so plant it in a customer name and a sign-up display name.
- No secret appears in logs, errors or tool results.

---

## Step 17: Testing, evals and observability

Vitest in the Workers runtime and a cross-tenant suite already exist, so most of the work is evals, logging, the architecture check and CI.

### Build order

1. **Test plan and gaps.** List every tool, widget, queue, Workflow and event against its tests, then fill the holes.
2. **Logging.** Wrap tool registration once so every call logs tool, user, company, duration, result and error type. Never log arguments.
3. **Traces.** Turn them on, and add spans around database, queue and Workflow calls. Stored traces have counted toward Cloudflare's observability usage since 2026-12-01, so check the free allowance first.
4. **Architecture check.** You decide each rule. Suggested:
   - Only `src/db/client.ts` imports the `pg` driver or calls `set_config`. `src/retrieval/search.ts` imports a type from `pg` today, so export that type from `db/client.ts`.
   - KV keys and Durable Object names come only from the tenant helpers.
   - No tool input has an `orgId` or `userId` field.
5. **Evals.** Write 30 prompts and the choice-only script, then a short read-only run through the MCP connector. Reuse the sign-in code in `smoke-production.ts` to get a token.
6. **Review the tool set.** There will be 28 tools. Look first at `describe_schema` and `compare_designs`, which are left over from step 5, and at the overlap between `list_orders`, `get_sales_summary` and `answer_business_question`.
7. **CI.** Run typecheck, tests, the cross-tenant suite and the architecture check on every push. Allow one run at a time, because runs share the test databases.

**You also need to:** add the four test database URLs as GitHub secrets, decide each tool change, and run the manual eval pass in both clients.

**Proof for `NOTES.md`:** the failure printed when a tool imports `pg` directly.

---

## Step 18: Deploy and test

### Design

| Topic | Choice |
| --- | --- |
| Environments | `cloudflare.config.ts` becomes a function of `mode` |
| Worker names | `learn-mcp-step-18-staging` and `learn-mcp-step-18` |
| Separate per environment | D1, KV, queues, Workflow, Durable Objects, Neon branches, Hyperdrive and secrets |
| Dev | Local only, so it needs no extra cloud resources |

**One correction to the README:** it says to build once. A `cf` build is tied to its mode, and deploying a staging build to production is refused. Build the same commit once per environment.

### Pipeline

1. Every push: typecheck, tests and architecture check.
2. Push to `main`: migrate and deploy staging.
3. Against staging: smoke test, cross-tenant suite and evals. Stop if the pass rate drops. Without an API key, record that the eval gate is manual.
4. You approve in GitHub.
5. Migrate and deploy production, then run the smoke test.

The current cross-tenant suite runs locally, so it needs a version that calls a deployed server as two test companies. Extend `smoke-production.ts` for this.

### Release and rollback

- Deploy the Durable Object classes in the first release. Cloudflare blocks a rollback past a Durable Object class change.
- Rollback does not undo database migrations, so each migration must also work with the previous version.
- Practise with a harmless second release: send it 10% of traffic, then 100%, then roll back to the first.
- Choose the final URL before connecting clients. Sign-in is tied to the address, so changing it means reconnecting.

**You also need to:** add a Cloudflare API token as a GitHub secret, set yourself as production approver, run the test plan in claude.ai, Claude Desktop and ChatGPT, and record a project defence video.

---

## Sources

- [MCP Events](https://modelcontextprotocol.io/extensions/events/overview), its [beta spec](https://github.com/modelcontextprotocol/ext-events) and the [client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- [ChatGPT MCP Events](https://developers.openai.com/plugins/build/mcp-events)
- [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and [Neon plans](https://neon.com/docs/introduction/plans)
- [`cf` modes](https://developers.cloudflare.com/cf/projects/#modes), [rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) and [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- SDK 2.6.0 type definitions, read from the published npm package
