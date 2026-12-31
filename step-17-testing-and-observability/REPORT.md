# Step 17 report: Testing and observability

Written by Claude, last updated on 2026-12-28. `NOTES.md` is the short version for graders.

**Live server:** https://learn-mcp-step-17.pythondeveloper360.workers.dev/mcp

## 1. Where it stands

| Item | State |
| --- | --- |
| Code, tests, architecture check, documents | Finished |
| Deployed | Yes, on the third Cloudflare account |
| Live smoke, security and event checks | All pass |
| 30 prompts in real Claude, from the command line | 30 of 30 on the final version |
| 30 prompts through the paid Claude API | Written, **not run**: no API key |
| 30 prompts in ChatGPT, by hand | 26 on the first pass, 30 after rerunning four in new chats |
| 30 prompts in claude.ai | **Not done**: the connector does not show up in its chats yet |
| CI on GitHub | **Not run**: it needs a push |
| Commit, tag and push | **Not done** |
| Reflection | **Not done**, and it has to be yours |

## 2. What the step is about

Steps 1 to 16 built the server. This step answers two questions a client will ask: how do you know it works, and how will you know when it stops?

## 3. What was built

| Part | What it does | Where |
| --- | --- | --- |
| Test for every tool | Runs all 29 beside another company's data | `test/every-tool.spec.ts` |
| Evals | 30 real questions. Did the model pick the right tool? | `evals/`, `scripts/evals-claude.ts`, `scripts/evals-api.ts` |
| Logs | One line per tool call and job, with no customer data | `src/observability/log.ts` |
| Traces | Where the time went, step by step | `src/observability/trace.ts` |
| Architecture check | 13 boundaries that fail the build when crossed | `scripts/check-architecture.sh` |
| CI | Runs all of it on every push | `.github/workflows/step-17-checks.yml` |

## 4. The bug the logs found

After a deploy, a test user got an HTTP 500. The log named the reason within a minute: a promise "created by a request that has since ended".

1. The first request to a Worker instance created the sign-in library, which sets itself up in the background.
2. If that request ended quickly, Cloudflare dropped the unfinished setup.
3. The half-ready object was kept, so every later request on that instance failed.

Even opening a page that does not exist could trigger it. The fix is one line that waits for the setup. Four new tests fail without it.

Step 16's `getAuth` is built the same way, so its live server has this bug too. It probably explains the two unexplained 500s there.

## 5. The slowness the traces found

`create_order` had taken 4 to 6 seconds since step 15. The trace showed almost all of it was waiting for the database: the Worker ran in Singapore, and the database is in Ohio.

- Running the Worker near the database cut one transaction from 1,169 ms to 82 ms.
- The sign-in database was then the slow part, so it was recreated in North America: 225 ms became 13 ms.
- The price: from Karachi, a tool that needs no database is slower, 0.3 s before and 0.8 s now.

## 6. What went wrong on the way

- **The first eval run scored 18 of 30, and most failures were not wrong choices.** One test user hit the request limit. The script now says when a run was not connected.
- **Some expected answers were wrong.** They named tools that chat apps hide from the model. Correcting an answer key after seeing the results is risky, so `NOTES.md` lists it.
- **Report steps were not being logged.** The helper was written but never used. Reading the live logs showed the gap.
- **The local test databases had a password that did not match**, which would have failed in CI.
- **The logs were full of false alarms**: the database driver reported an error each time a connection closed normally.
- **The event check could not open its tunnel.** Connecting took 22 seconds here, and the tunnel program gives up after 15.

## 7. What there is to learn

1. **Tests check what you thought of. Logs show what you did not.** 137 passing tests missed a bug that broke the live server.
2. **Never keep something half-ready for the next request.** On Workers, work belongs to the request that started it.
3. **Measure before you optimise.** The guess for the slow order was heavy code. The cause was distance.
4. **Round trips multiply distance.** One trip of 230 ms is fine. Five in a row is over a second.
5. **Moving something closer to one thing moves it away from another.** Measure both.
6. **An eval tests the test too.** Look at why a prompt failed before changing the server.
7. **A model shows you what is missing.** Claude read through orders to find a customer's ID, because the right tool was hidden from it.
8. **A log line must be safe to leak.** Types, codes and IDs are enough to find a problem.
9. **A check you have never seen fail is not a check yet.** Each architecture rule was broken on purpose.
10. **A new chat for every prompt hides real behaviour.** In ChatGPT, three prompts went differently because of what came earlier in the same chat. The automated run could never show that.
11. **A confirmation token proves the server asked, not that a person answered.** ChatGPT received the token and used it straight away. The only human check was ChatGPT's own **Allow once** card.
12. **Test data is part of the test.** One prompt failed only because the company had no policy document.

## 8. Left for later

- The manual pass of the 30 prompts in claude.ai.
- The confirmation token does not prove that a person agreed (learning 11). Clients that support forms are not affected.
- Two decisions on the tool set, in `NOTES.md`.
- The live step 16 server still has the HTTP 500 bug and can still send a raw error message to the model.
- The first sign-in database, `learn-mcp-step-17-auth`, is unused and can be deleted. It holds only test users.
