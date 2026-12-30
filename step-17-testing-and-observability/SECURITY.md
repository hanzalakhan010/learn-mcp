# Security: Stockroom sales server, step 17

Carried over from step 16, where it was written. Step 17 changes four things, marked **step 17** below.

Written before any code changed, by reading the step 15 server against the MCP [security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) and [authorization security considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations).

## What we protect

| Asset | Where it lives |
| --- | --- |
| Each company's orders, customers, prices, reports, policies and playbook | Neon, shared or dedicated database |
| Who belongs to which company, and their role | D1 |
| Sign-in sessions, access tokens and refresh tokens | D1 and the user's client |
| Drafts and webhook subscriptions, including each webhook's signing secret | Durable Objects |
| Worker secrets, and the database password inside Hyperdrive | Cloudflare |
| The record of who did what | Neon, `audit_log` |

## Who might attack it

1. **An outsider with no account**: guesses passwords, floods the server, or lures a user to a fake consent page.
2. **A user of another company**: has a valid token, and tries guessed IDs, copied confirmations and other companies' names.
3. **A member who wants more**: calls admin tools, or keeps working after being removed or demoted.
4. **Someone who only writes text**: puts instructions in a customer name, product name, policy or display name, hoping the model obeys them.
5. **A bad or compromised client**: changes the state it is asked to send back, or uses a token meant for another server.

## Ways in

- **HTTP pages**: sign-in, consent, company choice, invitation.
- **`/mcp`**: 29 tools, 4 widget resources, 2 skills, and the Tasks and Events methods. There are no prompts.
- **Outgoing requests**: webhook delivery, and fetching client metadata documents.
- **Background work**: import queue, events queue, both dead-letter queues, the report Workflow, and the event sweep alarm. These run with no request token.

## Risks, ranked

Ranked by harm multiplied by how easily it happens.

| # | Risk | State in step 15 |
| --- | --- | --- |
| R1 | An instruction hidden in data makes the model change something | Text is returned unmarked, and a value with a line break can fake a new row. Nothing asks the user before a write. |
| R2 | A destructive or irreversible tool runs without the user agreeing | No confirmation anywhere. `update_company_playbook` also claims it is not destructive. |
| R3 | A confirmation is changed, replayed, or used by someone else | No confirmations exist yet |
| R4 | One company reaches another's data: guessed IDs, a company name in text, a shared cache | Guarded by the token's company, row-level security and company-prefixed names. One delete in `add_policy_document` relies on row-level security alone. |
| R5 | A removed or demoted person's background job keeps acting | Fixed in step 15 for imports and reports. Needs tests here too. |
| R6 | A token for another server, from another issuer, or expired is accepted | Checked by Better Auth, but never tested |
| R7 | One stolen or over-broad token can do everything | A single scope, `mcp:tools`, covers every tool |
| R8 | The user's token is passed on or leaks | Nothing forwards it, but the raw token is handed to every tool |
| R9 | Password guessing, or one user flooding the server | Only writes are limited |
| R10 | A secret or personal data shows up in logs, errors or results | Logs include raw database messages, which can quote customer data |
| R11 | Nobody can tell afterwards who did what | No audit log |
| R12 | The server is made to call an internal address (SSRF) | Webhook URLs are checked on every send, with no redirects |
| R13 | The consent page is framed, or hides where the code will be sent | No security headers. The page does not show the redirect host. |
| R14 | Oversized or malformed input | Most inputs are limited. An impossible date such as 2026-02-30 passes the check, reaches the database and makes a whole import batch retry until it is given up. |

**Step 17 adds one risk, R15: anyone could make sign-in and `/mcp` fail for everybody on a Worker instance**, just by being its first visitor and opening a page that ends quickly. It happened on the live server by accident.

## Fixes and proof

Each test name below is in `test/`. Run everything with `npm test`.

| # | Fix | Test that proves it |
| --- | --- | --- |
| R1 | Text written by people is put in quotes on one line, with control characters removed and a note above it (`src/security/untrusted.ts`). The server instructions say the same. Every destructive or irreversible tool asks first, so obeying hidden text changes nothing. | `security`: "shows an injected name as one quoted line of data", "changes nothing even when a model obeys the injected text" |
| R2 | `confirmAction` (`src/security/confirm.ts`) guards 9 tools, listed below | `security`: "acts only when the user types the exact word", "does nothing on the first call, acts once on the second, and refuses a third" |
| R3 | The state is signed, lasts 5 minutes, works once and is tied to the exact request | `security`: "refuses a confirmation that was changed, invented, stolen or used for something else", "refuses a confirmation after five minutes", "cannot be skipped by moving the state to the token path", "asks again when the thing being replaced has changed since" |
| R4 | Guessed IDs: every query names the company, under forced row-level security. Injected company names: no tool accepts one, and unknown fields are refused (**step 17:** `every-tool` tries this on all 29 tools, and fails if a new tool is not in its list). Shared caches: keys start with `org:<orgId>`, and skills are `cacheScope: "private"`. | `reports`: "refuses a report ID from another company". `security`: "refuses impossible dates, odd IDs, unknown fields…". `server-isolation`: "keeps settings cache entries isolated by company", "keeps Bob-only rows out of every tool when Alice calls it". `skills`: "isolates each company's playbook…" |
| R5 | Membership and role are read again right before each write | `imports`: "stops at the next row when the user is removed in the middle of a batch". `reports`: "refuses to publish when the approver is demoted between approval and publish". `events`: "stops sending the moment a subscriber is removed, including waiting retries" |
| R6 | `requireMcpAuth` checks signature, issuer, audience and expiry | `security`: "accepts a token this server signed, and nothing else" |
| R7 | Three scopes: `mcp:read`, `mcp:write`, `mcp:admin`. The consent page lets the user untick the last two. | `security`: "stops a read-only connection from calling any tool that changes something", "keeps the role check for someone whose connection has the admin scope" |
| R8 | The raw token stops at `src/index.ts`; tools get an empty string | No test. Checked by reading the code. |
| R9 | 10 sign-ins or sign-ups a minute per network address (`src/security/sign-in-attempts.ts`), 120 requests and 20 writes a minute per user | `security`: "limits password attempts per address" (40 at once), "opens again after a minute, and counts one IPv6 network as one address", "limits all requests from one user, and only that user". `user-state`: the write limit |
| R10 | Errors are logged as a type and a short code only (`src/observability/log.ts`). **Step 17:** a tool that breaks unexpectedly now answers with a fixed sentence. In step 16 the SDK sent the raw error message to the model, and most company, import and report tools had nothing to catch a database error first. | `security`: "never writes a message, token, secret or email to the logs". `every-tool`: "give the model a plain sentence when a tool breaks, and keep the real message out of both" |
| R11 | Every tool call is recorded: who, which tool, when, outcome, request ID. Never arguments or results. The database role can add rows but not change or delete them. An admin reads it with `list_audit_log`. | `security`: "records every kind of outcome, for this company only", "cannot be edited by the server's own database role" |
| R12 | Kept from step 15 | `events`: "refuses a host that resolves to a private address, at subscribe and at send", "does not follow a redirect" |
| R13 | Security headers on every page. The consent page shows the host the user will be sent back to. Company choice and invitation posts must come from our own pages. | `security`: "cannot be framed, and say where the user will be sent", "refuses a company choice posted from another site" |
| R14 | Real dates, safe ID characters, upper limits, no unknown fields, bodies up to 1 MB | `security`: "refuses impossible dates, odd IDs, unknown fields and oversized bodies" |
| R15 | **Step 17:** `getAuth` keeps an instance only after it has finished setting itself up (`src/auth.ts`) | `cold-start`: four kinds of first visitor. All four fail without the fix. |

To check that the tests can fail, I broke seven defences one at a time: the user, the arguments, single use, the form/token split and the typed word in confirmations, the write scope, and the quoting. The security tests caught each one.

## Scopes: what `requireScopes` checks

`requireScopes("mcp:write")` looks at the verified token's scopes before the tool runs. If the named scope is missing, the client gets HTTP 403 with `insufficient_scope`, so it can ask the user for more.

It leaves these to us:

- **Whether the token is genuine.** `requireMcpAuth` does that first.
- **The person's role.** A scope says what the connection may do, not who the user is. Admin tools also check the role read from D1 for this request, so a demoted admin with an `mcp:admin` token is refused.
- **Which company's data.** That comes from the token's company and row-level security.
- **Methods that are not tools.** `tasks/cancel` and `events/subscribe` have their own check in `src/security/guard.ts`.

## Confirmations: what the bind function contains

The codec signs the state and checks its age, but ties it only to what `bind` returns. Ours returns these six values:

1. `form` or `token`, so a state made for the form cannot skip the typing step
2. The company ID
3. The user ID
4. The tool name
5. A SHA-256 digest of the arguments
6. The version of the thing being changed, where there is one

The codec cannot tell a first use from a second, so each state also has an ID that the user's Durable Object remembers for 10 minutes.

| Tool | The user types | Asked because |
| --- | --- | --- |
| `remove_member` | The member's email | Ends someone's access |
| `invite_member` | The invited email | Gives someone access |
| `add_policy_document`, when it replaces one | The document ID | The old text is lost |
| `update_company_playbook` | `replace` | The old text is lost |
| `approve_report` | `publish` | Cannot be unpublished |
| `clear_draft` | `clear` | The draft is lost |
| `submit_draft` | `submit` | No tool can cancel an order |
| `bulk_import_orders` | `import` | No tool can cancel the orders |
| `create_order` | Nothing: pressing the form's button is the answer | No tool can cancel an order |

A client without forms gets the two-call fallback: the first call returns a summary and a sealed token, and the second must send the token back. The token proves that the server asked, not that a person answered. In step 17's test, ChatGPT sent it back without asking in the chat, and the only human check was ChatGPT's own **Allow once** card.

## Background work

| Work | Acts as | Check before it acts |
| --- | --- | --- |
| Import rows | The user who started it | Membership, before every row |
| Report publishing | The admin who approved it | Membership and role, right before publishing |
| Webhook delivery | The subscriber | Membership, before every send and retry |
| Closing an import that failed or was refused | `service:imports` | Writes only that import's outcome |
| Marking a report refused | `service:reports` | Writes only that report's status |
| Finding unsent events | `service:events` | Reads and queues that company's events only |

## Rotating secrets

| Secret | How to replace it | Effect |
| --- | --- | --- |
| `CONFIRMATION_SECRET` | `npx cf workers secrets update CONFIRMATION_SECRET`, with a new `openssl rand -base64 32` value | Confirmations waiting for an answer stop working; the user is asked again |
| `BETTER_AUTH_SECRET` | The same command, then delete the rows in D1's `jwks` table: they are encrypted with the old secret. A new signing key is made at the next sign-in. Not tried on a live server. | Everyone signs in and reconnects |
| Neon connector password | Set a new `CONNECTOR_DATABASE_PASSWORD` in `.dev.vars`, run `npm run setup:connector`, then update both Hyperdrive configs | Queries fail between the last two steps, so do them together |
| Neon owner connection string | Reset the password in Neon, then update `.dev.vars` | Only scripts such as migrations use it |
| A webhook's signing secret | The subscriber unsubscribes and subscribes again with a new one | Only that subscription |

## Risks that remain

- **The fallback trusts the model to ask.** A client without forms gives the token to the model, which could send it back without asking the user. The result tells the model to ask, but nothing can force it.
- **Quoting is not a wall.** A model may still believe text in quotes. The confirmation is what stops the write.
- **Some writes do not ask first:** `add_to_draft`, `start_sales_report`, `update_company_settings`, a new policy document, and an event subscription, which sends order events to the address the client names.
- **Webhook DNS.** `fetch` looks the host up again after our check, so its answer could change in between.
- **A short gap** remains between reading a role in D1 and publishing in Neon, because one transaction cannot cover both.
- **Webhook signing secrets** are readable in the Durable Object, because the server needs them to sign.
- **Logs and traces are a new place where data lives (step 17).** They hold company, user and request IDs, tool names and timings for seven days, and anyone with access to the Cloudflare account can read them. Query strings are removed, because sign-in redirects carry one-time codes.
- **No email verification**, so an account can be created with someone else's address.
- **The sign-in limit is per network address.** An attack from many addresses is only slowed, and people who share one office address share its 10 attempts.
- **Audit rows are written just after the reply.** If the database is down at that moment, the entry goes to the Worker's logs instead.
- **Audit rows are never deleted.** A real client needs a retention period.
