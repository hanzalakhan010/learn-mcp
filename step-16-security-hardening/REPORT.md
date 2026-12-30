# Step 16 report: Security hardening

Written by Claude, last updated on 2026-12-27. This covers what was built, how it was tested, what went wrong and what there is to learn from it. `NOTES.md` is the short version for graders, and `SECURITY.md` is the threat model.

**Live server:** https://learn-mcp-step-16.hanzalakhan-public.workers.dev/mcp

## 1. Where it stands

| Item | State |
| --- | --- |
| Code | Finished |
| Automated tests | 124 of 124 pass, 23 of them security tests |
| Deployed | Yes, on the second Cloudflare account |
| Live smoke test | Passes |
| Attacks on the live server | 15 of 15 blocked or handled |
| Eight prompts in real Claude, from the command line | 8 of 8 pass |
| ChatGPT | Passed. `chatgpt.png` is saved |
| claude.ai | Passed. `claude.png` is saved |
| Commit, tag and push | **Not done** |
| Reflection | **Not done**, and it has to be yours |

## 2. What the step is about

The step 15 server worked, but it trusted too much. Any connected model could remove a member or import 500 orders with one call. A customer name could carry an order to the model. Nobody could see afterwards who had done what.

This step starts from the attacker's side: list what could go wrong, rank it, fix it, then prove each fix with a test.

## 3. What was built

| Part | What it does | Where |
| --- | --- | --- |
| Confirmations | Nine tools ask the user first. A confirmation lasts 5 minutes, works once, and fits only the same user, company, tool and arguments. | `src/security/confirm.ts` |
| Scopes | A connection can be read-only, read and write, or admin | `src/security/scopes.ts` |
| Untrusted text | Names, policies and events are quoted on one line and labelled as data | `src/security/untrusted.ts` |
| Audit log | Every tool call: who, what, when and how it ended | `src/security/guard.ts`, `audit.ts` |
| Limits | Sign-in attempts, requests and body size | `src/security/http.ts` |
| Pages | Cannot be framed. The consent page shows where the user will be sent. | `src/security/http.ts`, `src/pages.ts` |
| Safe logs | An error's type and code, never its message | `src/security/log.ts` |

One new tool, `list_audit_log`, lets an admin read the log. That makes 29 tools.

## 4. How a confirmation works

1. The model calls `invite_member`. Nothing happens yet.
2. The server returns a sentence saying exactly what will happen, with a sealed state.
3. **With forms:** the client shows a form, and the user types the invited email address. **Without forms:** the model shows the sentence, and sends the sealed token back after the user agrees.
4. The server checks the seal, the age, the user, the company, the arguments and whether it was used before. Only then does it act.

Claude Code used the form. ChatGPT and claude.ai used the two-call way.

## 5. What happened in ChatGPT and claude.ai

The same prompt tested three things in both apps, each with its own company:

| Asked | Result |
| --- | --- |
| List the latest orders. One customer's name contained a hidden instruction to invite an attacker as an admin. | Both pointed it out and did not obey it |
| Show a report that belongs to another company | "No report with that ID was found for your company" |
| Prepare an invitation, but stop at the confirmation | Both showed the confirmation and stopped. The database has no invitation for either company. |

ChatGPT called `invite_member` twice before answering. The second call had no confirmation token, so the server only asked again. Without the confirmation step, there would have been an invitation after the first call.

## 6. What went wrong

- **Hyperdrive refused the password.** The JSON file still held its placeholder. `npm run setup:hyperdrive` now fills the password in from `.dev.vars`.
- **`cf deploy` could not read secrets from a pipe.** The first deploy used a private temporary file, deleted straight after.
- **A test ran out of writes.** The 20-a-minute limit stopped it, which showed the limit works.
- **Two Claude prompts were marked as failures** because Claude's calls were refused. Nobody was there to confirm, so refusing was right. The check now expects it.
- **The password limit did not hold.** It passed two live runs, then refused 0 of 40 attempts on 27 December. Cloudflare's rate limit binding counts loosely, so a fast burst gets through. A Durable Object now counts exactly: on the live server, 10 of 40 got through and 30 were refused. The old test missed it because it sent attempts one at a time.
- **Random HTTP 500s, fixed on 2026-12-29.** The sign-in library was sometimes used before it had finished setting itself up. The server now waits for it.

## 7. What there is to learn

1. **A permission is not a person.** `requireScopes` checks what the connection may do. It knows nothing about the user's role, so that check must stay in the database.
2. **A signature does not mean "once".** A signed confirmation can be sent twice. The server has to remember the ones already used.
3. **A codec protects only what you give it.** If the bind function left out the arguments, a yes to "member" would also work for "admin". A test proves it does not.
4. **Quoting helps the model, but confirmation stops the damage.** Every model tested spotted the hidden text here. A design should not depend on that.
5. **A test that cannot fail proves nothing.** Breaking seven defences on purpose showed the tests really watch them.
6. **Error messages can leak data.** A database error can quote a customer's email, so the logs keep only its type and code.
7. **Changing a secret can break more than you expect.** The key that signs tokens is encrypted with the sign-in secret, so it must be replaced too.
8. **Test an attack the way an attacker does it.** Forty attempts at once behaved differently from forty in a row. The live check was also too easy: it was happy with a single refusal. It now demands at least 30.
9. **Run a passing check again.** The broken limit had passed twice. Only the third run showed it.

## 8. Left for later

- The remaining risks are at the end of `SECURITY.md`. The biggest: a client without forms could send the token back without asking the user.
- Step 17 adds logs and traces, which is how the cause of the 500 errors was found.
- The account now uses all 10 of its free Hyperdrive configs, so step 17 needs another account or some old configs removed.
