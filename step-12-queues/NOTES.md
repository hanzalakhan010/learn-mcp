https://learn-mcp-step-12.hanzalakhan-public.workers.dev/mcp

# Step 12 notes

This step ended up on a **second Cloudflare account** (`hanzalakhan.public@gmail.com`, bound to this folder with `cf auth activate second-account`) and a **second Neon project** (`learn-mcp-step-12`), because the original account had already hit its free-plan limits: 10/10 D1 databases and 10/10 Hyperdrive configs across steps 7–13. All of this step's resources (D1, KV, both queues, both Hyperdrive configs, all four Neon branches) now live together on that second account/project, which a single Worker's bindings require.

## Setup (done this session)

- D1 auth database `learn-mcp-step-12-auth` (`64fe67fc-31be-45b7-a31b-897f7aad9c33`), migrated (local + remote).
- KV namespace `learn-mcp-step-12-settings` (`72c7aca7c858449eb875485e85049f9e`).
- Queues `learn-mcp-step-12-order-imports` (`93f7629753d5436ca556e2b743f81d3b`) and its DLQ (`a0eabfe153d649cdbe8aec3f8e60563f`).
- Neon project `learn-mcp-step-12`, branches `step-12-shared`, `step-12-shared-test`, `step-12-enterprise`, `step-12-enterprise-test` (via `neonctl`, profile `agent`), migrations 001–010 applied, `stockroom_step12_connector` password set.
- Hyperdrive configs `learn-mcp-step-12-shared` (`b1622c04dfdd4f33906b973613b96c57`) and `learn-mcp-step-12-enterprise` (`921ccc39132943d5b6c78be89f5a2d13`), pointed at the pooled Neon endpoints (a derived non-pooled hostname failed with "Invalid database credentials"; the pooled one Hyperdrive sits in front of works fine).
- Deployed. `/mcp` is live and correctly returns 401 without a token.

## Verification

- `npm run typecheck`: passed.
- `npm test`: **56/56 passed**, twice in a row. Along the way this also caught and fixed three real bugs in the test files carried forward from step 11: a seed missing the required `products.description` column, two hardcoded "expected tool list" assertions (here and in `scripts/smoke-production.ts`) that didn't know about `bulk_import_orders`/`get_import_status`, and a table-count assertion that didn't know about the new `imports`/`import_rows` tables.
- `npm run smoke` (production): got partway — sign-up, client registration, and the seed step (after fixing `SEED_DATABASE_URL`, which still had the `.dev.vars.example` placeholder) all passed. It stops at `find_products`' semantic-search check: this fresh Neon project has never had product embeddings generated, and `npm run embed` hit its own pre-existing issue (an empty batch sent to Workers AI) unrelated to this step's own work — a step 8/9 (pgvector/retrieval) dependency, not part of step 12's submission checklist. Worth running `npm run embed` yourself before relying on `find_products` in Claude/ChatGPT.

## Architecture evidence

- `bulk_import_orders` validates the CSV (header, size, row limits) synchronously, writes one `imports` row, then sends the rows to `learn-mcp-step-12-order-imports` in batches of 50 inside a single `sendBatch` call, each message carrying the step 7 tenant envelope (`orgId`, `userId`, `requestId`).
- The queue consumer (`src/imports/consumer.ts`) re-checks the importing user's membership in D1 with `resolveTenant` before writing anything — never trusting the envelope alone. If the user is no longer a member, the whole import is marked `refused` with a reason, and the rows in that batch are marked failed without an insert attempt.
- Each row reuses `createSalesOrder` with a deterministic order ID (`<importId>-R<rowNumber>`), so a redelivered message (Queues' at-least-once delivery) can never create a duplicate order: a retry sees the existing order and returns it unchanged.
- `import_rows` counts are recomputed from the table itself on every batch, not incremented, so redelivery can't double-count either.
- The dead-letter queue (`...-order-imports-dlq`) has its own consumer that marks a batch's rows failed with "ran out of retries" and finishes the import, so an import whose messages exhaust their retries still completes instead of waiting the four days Queues keeps an unconsumed dead letter.
- `get_import_status` is scoped by `org_id` only (any member of the company can check an import a teammate started), matching how the rest of this server's tools are scoped.

## File uploads, looking ahead

This step's CSV travels as text inside the tool call and stays under 256 KB / 500 rows for that reason. Once a client supports the MCP File Uploads extension, `bulk_import_orders` would instead give the client a pre-signed upload target (for example to Cloudflare R2 under an `org:<orgId>:` key) and accept an upload reference instead of inline CSV text, so the bytes never pass through the model and the row limit could grow substantially.

## Client evidence


- Claude (`claude.png`): A 10-row import finished with 6 rows done and 4 failed (rows 3, 5, 8 and 10). Asked again, Claude listed each failed row with the reason from get_import_status.
- ChatGPT (`chatgpt.png`): The same CSV finished with 6 done and 4 failed, and ChatGPT listed each failed row with its reason.

## Practice questions

Practice: 1 B, 2 B, 3 A, 4 A, 5 D, 6 B, 7 A, 8 A, 9 D, 10 A, 11 B, 12 A, 13 B, 14 D, 15 C

Score: 12/15

Questions to revisit: 2, 4, 8

## Reflection

- **What I learned:** A queue is a bridge between two independent parts: the tool call hands over the rows, and a separate consumer processes them later.
- **What was hard:** All 10 rows failed because my new company had no sample data, and the status didn't say why. After seeding the data and fixing the status message, I could see each failed row and its reason.
- **What I will learn next:** I will learn Amazon SQS.
