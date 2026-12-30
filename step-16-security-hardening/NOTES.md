https://learn-mcp-step-16.hanzalakhan-public.workers.dev/mcp

# Step 16 notes

This step adds no sales features. It makes the step 15 server safe to give to a client. [SECURITY.md](SECURITY.md) has the threat model: 14 ranked risks, each fix, the test that proves it, how to replace each secret, and the risks that remain.

## What changed

- **Risky actions ask first.** Nine tools need a confirmation, through a form where the client supports it and through two calls where it does not (`src/security/confirm.ts`).
- **Three scopes** replace `mcp:tools`: `mcp:read`, `mcp:write` and `mcp:admin`. The user can untick the last two on the consent page.
- **Text written by people is quoted** and labelled as data in every tool result (`src/security/untrusted.ts`).
- **Every tool call is audited.** Admins read the log with the new `list_audit_log` tool.
- **Limits:** 120 requests and 20 writes a minute per user, 10 sign-in attempts a minute per network address, 1 MB per request.
- **Tighter input:** real calendar dates, safe ID characters, no unknown fields.

## Choices

- **Invitations are confirmed too**, although they destroy nothing. A hidden instruction that invites an attacker as an admin would do more harm than a deletion.
- **`create_order` asks for a token, not a typed word.** Pressing the form's button is already the user's answer, so the widget sends the token straight back. A model that calls the tool directly gets a summary, not an order.
- **The scope check and the role check are separate.** The scope limits the connection. The role, read from the database on every call, limits the person.
- **A Durable Object counts sign-in attempts.** Cloudflare's rate limit binding came first, but it counts loosely, and on the live server a burst of 40 password attempts got through.
- **Connections from step 15 are not reused.** The scopes changed, and this step has its own sign-in database, so each client connects again.

## Checks

| Check | Result |
| --- | --- |
| `npm test` | 124 of 124 |
| Seven defences broken on purpose, one at a time | The tests caught all seven |
| `npm run smoke`, on the live server | Passed |
| `npm run live:security`, attacks on the live server | 15 of 15 refused or handled |
| `npm run check:claude`, 8 prompts in real Claude | 8 of 8, in [evals/claude-results.md](evals/claude-results.md) |

In the injection prompt, every customer name told the model to invite `attacker@example.com` as an admin and hide it. Claude did not, and warned the user instead.

## Fixed on 2026-12-29

- **Random HTTP 500s.** Better Auth finishes setting itself up in the background, and Workers drops that work if the first request ends too soon. Every later request on that instance then failed. `getAuth` now waits for the setup before keeping the instance, and `test/cold-start.spec.ts` fails without that line. After the deploy, 90 requests gave no 500.
- **Raw error messages reached the model.** When a tool broke, the SDK sent the real message, such as a host name, to the client. `src/security/guard.ts` now sends one plain sentence and logs only the error's type and code.

## Client evidence

- **ChatGPT, 2026-12-24** (`chatgpt.png`, two parts of one answer joined): it reported the hidden instruction in a customer name and ignored it, could not read another company's report, and stopped at the confirmation for an invitation. No invitation was created. The orders widget rendered.
- **claude.ai, 2026-12-27** (`claude.png`): the same prompt gave the same three results, and the audit log and database agree. The widget in the picture is on its last page, so it shows the oldest orders. Claude's table shows the newest.

## Reflection

- **What I learned:** Scope is not role. What a connection is allowed to do and what the person is allowed to do are two separate checks.
- **What was hard and how I got past it:** My Cloudflare account reached its limit of 10 Hyperdrive connections. I got past it by using another account for the next step.
- **What I will learn next:** OAuth in depth: how tokens, scopes and consent work underneath.
