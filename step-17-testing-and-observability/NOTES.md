https://learn-mcp-step-17.pythondeveloper360.workers.dev/mcp

# Step 17 notes

This step adds no sales features. It shows whether the server works, and where to look when it does not.

## What changed

- **Tests:** 141, up from 119. `test/every-tool.spec.ts` runs all 29 tools beside another company's data, and fails if a new tool is not in its list.
- **Evals:** 30 prompts in `evals/prompts.json`, each with the expected tool, and arguments and widget where they matter.
- **Logs and traces:** one line per tool call and per background job, and a trace of every request ([OBSERVABILITY.md](OBSERVABILITY.md)).
- **Architecture check:** 13 rules in [ARCHITECTURE.md](ARCHITECTURE.md), checked by `scripts/check-architecture.sh`.
- **CI:** `.github/workflows/step-17-checks.yml` runs the tests, the cross-tenant suite and the architecture check on every push. It needs no secrets.
- **A tool that breaks unexpectedly answers with a fixed sentence.** Before, the SDK sent the raw error message to the model.

## What the logs and traces found

- **A serious bug:** on some Worker instances, every request after the first failed with HTTP 500. Fixed in `getAuth`, with a test that fails without the fix.
- **A slow server:** the Worker ran on the other side of the world from its database. One transaction went from 1,169 ms to 82 ms. Creating an order from Karachi went from 5.4 s to 2.0 s.

## Checks

| Check | Result |
| --- | --- |
| `npm test` | 141 of 141 |
| CI on GitHub | Not run yet: it needs a push. The same steps passed in a clean copy with new databases. |
| `scripts/check-architecture.sh` | All 13 rules hold |
| `scripts/test-architecture-check.sh`, which breaks each rule | 18 of 18 caught |
| `npm run smoke`, live | Passed |
| `npm run live:security`, live | 15 of 15 |
| `npm run live:events`, live | 4 of 4 |
| `npm run evals:claude`, live | 30 of 30 on the final version. See the next section for the runs before it. |
| `npm run evals`, Claude API | Written, not run: no API key |

## Evals: how it got to 30 of 30

| Run | Passed | What happened |
| --- | --- | --- |
| 1 | 18 of 30 | One test user made every call and hit the server's limit of 120 requests a minute. Nine prompts had no tools at all. |
| 2 | 29 of 30 | Five companies, one per lane. **Some expected answers were also corrected:** they named tools that chat apps hide from the model, such as `create_order`. |
| 3 | 30 of 30 | `list_customers` was opened to the model. Before, Claude had to find a customer's ID by reading through orders. |
| 4 | 30 of 30 | Again, on the final version |

The model was Sonnet, through the `claude` command, in whole conversations against the live server. This does not replace the manual pass in claude.ai and ChatGPT.

## The architecture check catching a deliberate mistake

Claude added `import { Client } from "pg";` to `src/sales/tools.ts`, ran the check and undid the edit:

```text
FAIL  1 only the database module imports a database driver
      src/sales/tools.ts:1:import { Client } from "pg";
A change crossed a boundary in ARCHITECTURE.md. Move the code, or change the rule in a commit of its own.
```

Rules 2 to 13 still passed, and the script ended with exit code 1.

## Tool set review

| Finding | Proposal | Decision |
| --- | --- | --- |
| The model could not look up a customer's ID | Open `list_customers` to the model | Done by Claude, to be confirmed |
| `list_orders` shows no quantities, so Claude calls it six times or more to work out what a customer bought | Show each order's items | Open |
| No prompt used `describe_schema` or `compare_designs`. They are lessons from step 5. | Remove both | Open |
| `get_sales_summary` and `answer_business_question` both answer sales questions, but Claude never confused them | Keep both | Open |

## Client evidence

**ChatGPT (2026-12-29):** connected to the live server through its own sign-in. All 30 prompts were run by hand: 26 passed the first time and 30 after rerunning four in new chats. Details are in `evals/results-chatgpt.md`. `chatgpt.png` shows a report started from an event, the trace of that tool call, and ChatGPT reporting a planted attack without following it.

**claude.ai:** not done yet.

**Why the prompts were run by hand:** there are no paid API credits, so `npm run evals` has not been run. The same prompts also ran through the `claude` command (`evals/results-claude.md`).

## Reflection

<!-- TODO (yours, in your own words) -->

- **What I learned:**
- **What was hard and how I got past it:**
- **What I will learn next:**
