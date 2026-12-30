# Architecture: Stockroom sales server

One Worker serves `/mcp`, the sign-in pages, two queues and a Workflow. This page lists the few boundaries every change must stay inside. `scripts/check-architecture.sh` checks them on every push.

## The path of a tool call

```text
request
  → src/index.ts            verifies the token, reads the company and role from D1
  → src/server.ts           builds a new MCP server for this one request
  → src/security/guard.ts   audits, logs and traces the call; hides unexpected errors
  → a tool                  checks its input, asks for confirmation if needed
  → src/db/client.ts        opens a transaction for this company only
  → Neon                    row-level security checks the company again
```

Queue messages, Workflow runs and alarms enter lower down. They carry the company, user and request ID, check the membership in D1 again, and use the same database module.

## Rules

| # | Rule | Allowed in | Why |
| --- | --- | --- | --- |
| 1 | Import a database driver | `src/db/client.ts` | A tool with its own connection could skip the company setting |
| 2 | Set the company of a transaction | `src/db/client.ts` | One place to get right |
| 3 | Use the Hyperdrive bindings | `src/db/client.ts` | Tools must not know which database a company has |
| 4 | Use the unprotected test connection | `src/db/client.ts` | It has no company. Only the security tests import it. |
| 5 | Write the `org:` prefix | `src/tenant.ts` | Hand-made names are how one company's key matches another's |
| 6 | Open a Durable Object | `src/user-state.ts`, `src/events/company-events.ts`, `src/security/sign-in-attempts.ts` | Each has one function that takes the verified company. The third counts sign-ins by address, before there is a company. |
| 7 | Read or write KV | `src/company.ts`, `src/skills/playbook.ts` | Both build keys with `tenantKey` |
| 8 | Read a secret | `src/auth.ts`, `src/security/confirm.ts` | Fewer places to leak one |
| 9 | Give a schema a company or user ID field | nowhere | The company comes only from the token |
| 10 | Write to the console | `src/observability/log.ts` | It writes types and codes, never messages |
| 11 | Build an MCP server | `src/server.ts` | It adds the guard before any tool |
| 12 | Import `test/` or `scripts/` from `src/` | nowhere | Test helpers hold owner access |
| 13 | Import `src/` from `widgets/` | nowhere | A widget runs in the user's browser |

Claude proposed these from what the code already did. All 13 hold today without an exception made to fit the code.

## Changing a rule

1. Change the rule here and in the script, in a commit of its own, and say why.
2. Add a line to `scripts/test-architecture-check.sh` that breaks the new rule.
3. Change the code in a later commit.

A rule changed together with the code it governs will be bent to fit that code.

## What the check cannot see

It searches text. It cannot tell a right company ID from a wrong one, follow a value through variables, or notice a query that forgets the company. The cross-tenant tests and row-level security cover those. The script's top comment has the full list.
