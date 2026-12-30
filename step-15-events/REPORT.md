# Step 15 report: Events

Written by Claude on 2026-12-23. This covers what was built, why, how it was tested, what went wrong and what there is to learn from it. `NOTES.md` is the short version for graders.

**Live server:** https://learn-mcp-step-15.hanzalakhan-public.workers.dev/mcp

## 1. Where it stands

| Item | State |
| --- | --- |
| Code | Finished |
| Automated tests | 101 of 101 pass |
| Deployed | Yes, on the second Cloudflare account |
| Live smoke test | Passes |
| Real webhooks over the internet | Passed before the final text-only deploy. Not rerun since: the free tunnel service timed out |
| Six prompts in real Claude, from the command line | 6 of 6 pass |
| ChatGPT | Works: orders, events, the report and the widgets. Screenshots saved |
| Real event subscription in ChatGPT | **Not possible on the Free plan.** Both events are listed there |
| claude.ai or Claude Desktop, with a screenshot | Works on claude.ai: one order, both events and the chart. `claude.png` is saved |
| Commit, tag and push | **Not done** |
| Reflection and defence video | **Not done**, and they have to be yours |

## 2. What the step is about

Until step 14, the server only spoke when a client asked it something. In step 15 the server can speak first: "a new order came in", or "this month's sales passed your threshold". The [MCP Events extension](https://modelcontextprotocol.io/extensions/overview) defines how a client subscribes and how the server delivers.

There are two events:

| Event | When it is sent | What it carries |
| --- | --- | --- |
| `order.created` | An order is created by a tool | Order ID, total, customer name |
| `sales.threshold_reached` | A month's sales reach the company's threshold, once per month and threshold | Month, total, threshold |

They are small on purpose. The model gets enough to decide what to do next and looks up the rest with a tool. No email addresses are sent.

## 3. What was built

### The path of one event

1. `create_order` opens one database transaction. It writes the order **and** a row in the `event_outbox` table.
2. The transaction commits. The tool then puts the event's ID on a Cloudflare Queue and answers the user.
3. The queue consumer picks up the ID and claims the row, so a second copy of the message does nothing.
4. It asks the company's Durable Object who has subscribed, and checks in the sign-in database that each person is still a member.
5. It signs the event and posts it to each subscriber's URL.
6. If a post fails, that delivery goes back on the queue and is tried again.

### Files

| File | Its job |
| --- | --- |
| `src/events/definitions.ts` | The two events and their payloads |
| `src/events/outbox.ts` | Writing, publishing and claiming event rows |
| `src/events/company-events.ts` | The Durable Object holding one company's subscriptions, and the alarm that finds lost events |
| `src/events/extension.ts` | Connects the SDK's Events support to our storage and membership check |
| `src/events/webhook-sender.ts` | Checks a URL, then posts to it |
| `src/events/consumer.ts` | Handles the events queue and its dead-letter queue |
| `src/events/tools.ts` | `list_recent_events`, for clients that cannot receive events |
| `db/migrations/015_step15_event_outbox.sql` | The outbox table, with forced row-level security |

### Two security gaps from step 14, also fixed

- **Imports:** membership was checked once per batch. Someone removed halfway through still had the rest of their rows written. It is now checked before every row.
- **Reports:** "is this person still an admin?" and "publish" were two separate Workflow steps. If publishing failed and was retried, the first answer was reused. They are now one step, so every retry asks again.

### Cloud resources

- **Cloudflare:** the Worker, a D1 database, a KV namespace, four queues, two Durable Object classes, one Workflow and two Hyperdrive configs.
- **Neon:** the project `learn-mcp-step-15` with a shared and an enterprise branch.

Hyperdrive now has 8 of the free plan's 10 configs in use. Step 16 needs two, which fills it. Step 17 will need another account, or an old step's configs removed.

## 4. How it was tested

| Check | Command | What it proves |
| --- | --- | --- |
| Automated tests | `npm test` | The rules hold, including failures that are hard to cause for real |
| Smoke test | `npm run smoke` | The deployed server works from sign-up to a finished order |
| Live webhooks | `npm run live:events` | Real delivery over the internet |
| Real Claude | `npm run check:claude` | Claude picks the right tools from the descriptions |

**Live webhooks.** Two new companies subscribed, each with a URL on this computer reached through a temporary Cloudflare tunnel:

- Both URLs answered the server's verification challenge.
- Both events arrived with valid signatures.
- Neither company received the other's events.
- Nothing arrived after unsubscribing.

**Speed.** The first 17 events recorded on the live server were all delivered. On average that took 9 to 11 seconds from the start of the order's transaction, and 12.4 seconds at most. Part of that is probably the queue waiting to fill a batch. `create_order` itself took 4.7 and 6.3 seconds in two measured runs. I have not looked into why.

**Do the tests catch real mistakes?** I broke the code on purpose and checked that a test failed:

| What I broke | Result |
| --- | --- |
| Membership check before sending | Test failed, as it should |
| Private-address check | Test failed, as it should |
| Membership check for each import row | Test failed, as it should |
| Admin check on a publish retry | Test failed, as it should |
| Threshold lock | **Test still passed.** The test was too weak, so I rewrote it, and it then failed as it should |

## 5. The copy-paste problem

`npm run check:claude` replaces pasting prompts into Claude by hand. It:

1. signs up a test user and fills their company with demo data;
2. connects real Claude to the live server;
3. sends every prompt in `evals/client-prompts.json`;
4. compares the tools Claude called with the ones expected;
5. saves the results and Claude's full answers in `evals/claude-results.md`.

To test something new, add a line to the prompts file. It uses your existing Claude sign-in, so it needs no API key, but it counts towards your plan's usage. The same script can be copied into later steps, and it already does much of what step 17's evals need.

It does not replace everything:

- It uses Claude Code, not claude.ai, so it does not show the widgets or prove that claude.ai works.
- There is no version for ChatGPT. Claude tested it through the browser, after you signed in.
- The step still asks for a screenshot from each app.

Each step has a new URL, so claude.ai and ChatGPT need a new connection and sign-in every time. That part is yours, because I cannot type passwords or open Claude's connector settings. Once you have signed in, I can send the prompts and take the screenshots.

## 6. What went wrong, and why

| Problem | Cause | Fix |
| --- | --- | --- |
| The threshold test failed | The demo data already had an order in the month I chose | Used an empty month |
| The first deploy was refused | A new Worker cannot be created without its required secret | Sent the secret together with the deploy |
| The smoke test stopped at product search | The demo products had no embeddings. Step 12 stopped at the same place | Ran `npm run embed` for the demo company |
| Claude "failed" the create-order prompt | It used the draft tools, which also creates the order. My expected answer was too narrow | Accepted both ways |
| ChatGPT said our plugin has no events | It looks for them in a different place from the MCP spec ([OpenAI's guide](https://developers.openai.com/plugins/build/mcp-events)). I had read that guide and missed this | The server now advertises them in both places, and ChatGPT lists them |
| Live checks failed after the last deploy | This computer's network could not look up Neon's address for a few minutes. The server was fine | Waited, reran, and both passed |
| Hyperdrive "already exists" | Both configs were already there, and I had wrongly said they were missing | Checked the full list and used them |

## 7. What to learn from this

**1. You cannot save to a database and send a message in one go.** If you save first, a crash can lose the message. If you send first, the order might roll back after you announced it. The answer is the **transactional outbox**: save the message as a row in the same transaction, and send it afterwards. The same idea applies to emails, payments and any other system you have to notify.

**2. "Exactly once" delivery is not realistic. "At least once, and safe to repeat" is.** Queues can deliver twice. So every event has an ID that never changes, and handling it a second time does nothing.

**3. Two correct requests can be wrong together.** Take a threshold of 100 and two orders of 60 at the same moment. Each one sees only its own 60, so neither announces the crossing. The fix is a lock per company and month (`pg_advisory_xact_lock`), so the second order waits and then counts both.

**4. A passing test proves nothing until you have seen it fail.** The first test for that lock passed with the lock removed. Two tests for the step 14 fixes had the same weakness. Breaking the code on purpose, called **mutation testing**, is how all three were found.

**5. Permission is a question about now, not about when the work began.** Background work can run minutes or days later. Check membership right before each write or send. In a Workflow, a finished step's answer is saved and reused on a retry, so a check in its own step goes stale. Put the check and the action in the same step.

**6. A URL from a user is dangerous.** If the server posts to any URL it is given, someone can point it at private systems. This is **SSRF** (server-side request forgery). The defences here are https only, public addresses only, no redirects and a time limit. One gap remains: the name is looked up once for the check and again for the send, and the answer could change in between.

**7. Choose the store by the job.** Orders and events are in Neon because they must be saved together. Subscriptions are in a Durable Object because one company's list needs a single consistent owner. Sending goes through a queue so that a slow receiver never slows down an order.

**8. Always give clients a second way.** Client support for Events is still uneven. `list_recent_events` gives the same information to every client, so the feature is useful today.

**9. Tests cannot see everything.** All the tests passed while the live product search was broken, because the problem was missing data in the real database. You need tests for the rules, a smoke test for the real setup, and a check with a real model for the tool descriptions.

**10. Following the spec does not mean every client can use it.** Our events were correct and tested, and ChatGPT still could not see them. It follows an earlier draft and looks in another place. Try each real client early, and read what it asks for.

**11. Do not advertise what you cannot do.** My first fix also told older clients about events, and a new test showed they would then get an error. The server now tells only the clients that can use them.

**12. Check what the model claims.** ChatGPT said "order created" while an order form with an unpressed button was still on screen. The database showed exactly one order, so it was true, but only the database could prove it.

**13. Say it in the text, not only in the structured data.** On claude.ai the model told us it received only event counts, although the full details were in `structuredContent`. ChatGPT and the `claude` command had both hidden this. The draft tools had the same gap, so Claude could not see what was already in a draft before submitting it.

### Questions to check yourself

1. Why is the event row written before the commit, but the queue message sent after it?
2. What would go wrong if subscriptions were kept in the Worker's memory?
3. Why does a bulk import skip `order.created` but still count towards the threshold?
4. Someone is removed from the company while their webhook is waiting to be retried. What happens, and where in the code?

## 8. Known limits

- The DNS gap described in point 6.
- If an import hits a database error partway through and the user is removed before the retry, a row can show as failed although its order exists.
- The SDK's Events support is still marked experimental and may change.
- ChatGPT's webhook rules still differ from the MCP spec in two details. A real subscription needs a [paid ChatGPT plan](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt), so this is not proven.
- When ChatGPT creates an order itself, it can also leave a filled-in order form on screen. Pressing its button would create a second order.
- The live checks leave test accounts and companies on the server, with `@example.com` addresses.

## 9. What is left for you

1. **Your own words:** the reflection in `NOTES.md` and the defence video of up to five minutes. Section 7 is good preparation, but do not paste it in.
2. **GitHub Desktop:** review, commit, tag `step-15-done` and push.
