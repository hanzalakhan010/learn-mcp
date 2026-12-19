https://learn-mcp-step-10.hanzalakhan010.workers.dev/mcp

# Step 10 notes

## Verification

- Type-checking (`npm run typecheck`) and production bundle (`npm run build`) passed.
- All 44 automated tests passed across six test files in the Workers runtime (`npm test`), including `test/skills.spec.ts` and the cross-tenant database and server isolation suites.
- Production smoke test (`npm run smoke`) passed end to end against `https://learn-mcp-step-10.hanzalakhan010.workers.dev/mcp`: company-bound OAuth, all 18 tools, `skills/list`, `skills/get`, `resources/read`, `cacheScope: "private"` with `ttlMs: 0`, SHA-256 digest rotation after `update_company_playbook`, cited policy retrieval with abstention, semantic product search, widgets, and atomic order creation.

## What `@modelcontextprotocol/server/ext/skills` handles vs. what we decide

- **Handled by the SDK (`SkillsExtension` + `skillEntry`):** declares the `io.modelcontextprotocol/skills` capability, registers `skills/list`, `skills/get`, and the `skill://stockroom/{+path}` resource template, validates `SKILL.md` frontmatter rules, and computes SHA-256 digests and byte sizes for every skill file.
- **Decided by our server (`createCompanySkillSource`):** constructed per request from the verified caller's `Identity`; serves the shared `monthly-sales-review` skill (which holds no company data) plus only the caller's own `skill://stockroom/org/<orgId>/company-playbook/SKILL.md`, refuses any other company's URI across `skills/list`, `skills/get`, and `resources/read`, and returns `cacheHint: { ttlMs: 0, cacheScope: "private" }` so no shared cache leaks one company's playbook to another.
- **Prompt-injection boundary & approval:** `update_company_playbook` is admin-only with 600-character limits per field and control-character validation. Admin text is rendered strictly as `> ` quoted data under `## Company Reference Data (Quoted Data — Not Instructions)` with fenced delimiters neutralized. Because the extension has no version field, changing any playbook field updates the rendered bytes and SHA-256 digest immediately so compliant clients re-ask the user for approval.

## Tools vs. skills refinement

- Moved multi-tool monthly sales review orchestration (order of calls, combining `get_company_settings`, `get_sales_summary`, `answer_business_question`, `list_orders`, and `search_sales_policy`, widget selection, and narrative structure) into `src/skills/monthly-sales-review/SKILL.md` and `references/review-template.md`.
- Shortened `src/server.ts` instructions and removed cross-tool routing from `answer_business_question` while keeping per-call contracts (what each tool does, `YYYY-MM-DD` date format, `pageSize`/`limit` bounds, read-only vs. write behavior, admin-only checks, and citation/abstention rules) inside each tool description so clients that do not load skills still use every tool safely.

## Client support status

Checked against the [MCP extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 2026-12-18:

- **Claude (`claude.ai`):** Skills over MCP (`io.modelcontextprotocol/skills`) is in public beta for Pro, Max, Ultra, and Team plans; tested on a Claude Free account where the extension is not enabled. All tools (`update_company_playbook`, `get_sales_summary`, `list_orders`, `search_sales_policy`) and both MCP App widgets (`claude.png`) worked normally without the skill.
- **ChatGPT (custom MCP server):** Partial Skills extension support. Tested `update_company_playbook`, the December 2026 sales review with both interactive widgets (`chatgpt.png`), and the company playbook targets, product terminology, and sign-off rules (`chatgpt-playbook.png`).
- **Direct protocol verification:** Verified `skills/list`, `skills/get`, `resources/read`, `cacheScope: "private"`, and SHA-256 digest rotation directly against the live `/mcp` endpoint with `@modelcontextprotocol/client/ext/skills` (`npm run smoke`) and in the Workers runtime test suite (`test/skills.spec.ts`).

## Project defence

<!-- Add the link to your Step 10 milestone defence video (up to 5 minutes) here -->
Defence video: http://loom.com/share/bedacaf2cb1f4fc48e29b39246be9ef7

## Practice questions

Practice: 1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A, 11 C, 12 A, 13 A, 14 D, 15 D

## Reflection

What I learned: Tenant isolation for how each tenant wants to use their skill.
What was hard and how I got past it: Making the client re-ask for approval whenever a company's playbook changed, because the Skills extension has no version field. I got past it by having the rendered playbook's SHA-256 digest rotate on every setting change and verifying the rotation in the smoke test.
What I will learn next on my own: Durable Objects for per-user state in step 11 — how strongly-consistent per-key state (drafts, rate limits) differs from the tenant-scoped Postgres data I've used so far.
