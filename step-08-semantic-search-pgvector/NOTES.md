Live MCP URL: https://learn-mcp-step-08.hanzalakhan010.workers.dev/mcp

# Step 08 notes

## Verification

- `npm run typecheck`: passed
- `npm test`: 36 tests passed
- `npm run build`: passed
- `npm run deploy`: passed
- `npm run smoke`: passed against the deployed Worker, including a cited policy answer, an abstention and product search
- `npm run embed`: loaded 10 real bge-m3 policy vectors and 5 product vectors into each production tenant database
- `npm run eval:retrieval`: found-in-top-three 10/10; correct abstentions 2/2
- Production similarity threshold: `0.55`
- `npm run eval:retrieval:test`: deterministic CI baseline 10/10 and 2/2 at its fixture-only threshold of `0.4`
- Product-code trial: lexical search corrected 2 of 3 vector-only misses, so `find_products` keeps measured hybrid search
- Tenant isolation: the suite proves a shared-table search cannot return another company's passage, and the server suite proves shared and dedicated companies receive only their own rule

## Index and cost evidence

- The measured table has 10 policy passages and an average stored vector size of 4,100 bytes.
- Without HNSW, PostgreSQL used the tenant primary-key index and an exact sort.
- With a temporary HNSW index, PostgreSQL still chose a sequential scan at this size.
- The experiment rolled the HNSW index back. Add it permanently only when the table is large enough for `EXPLAIN` to choose it and the question set still passes.
- `vector(1024)` costs about 4 KB per passage, or roughly 4 MB per 1,000 passages before indexes.
- Cloudflare listed bge-m3 at $0.0118 per million input tokens on 2026-12-17, with 10,000 free Neurons per day.

## Architecture evidence

- Workers AI creates both passage and question embeddings with `@cf/baai/bge-m3`.
- Neon stores and compares 1,024-dimensional vectors with pgvector.
- Every search runs through the request's `withTenantDatabase` transaction; no retrieval tool accepts a company or user ID.
- `policy_documents` and `policy_passages` use forced RLS with matching `USING` and `WITH CHECK` policies.
- Search results carry a document and line, and the tool explicitly abstains below the measured threshold.
- Unit tests and CI use a deterministic offline embedder; production never selects it.

## Client evidence

- Claude: created a three-passage policy document, cited `client-test-policy.md` line 1 for the new-customer discount, and abstained from the unsupported paid-vacation question.
- ChatGPT: created the same three-passage policy document, cited `client-test-policy.md` line 1 for the new-customer discount, and abstained from the unsupported paid-vacation question.

## Project defence

https://www.loom.com/share/539f1537c8f242ccb48e45478c2179d0

## Practice questions

Practice: 1 A, 2 D, 3 D, 4 C, 5 A, 6 A, 7 D, 8 B, 9 A, 10 B, 11 D, 12 C, 13 B, 14 A, 15 A

Score: 10/15

Questions to revisit: 3, 5, 9, 10 and 13.

## Reflection

What I learned: I learned how to use pgvector to answer questions from unstructured data such as documents, with citations and evidence for the answer.

What was hard and how I got past it: It was hard to understand where embeddings are created and how search keeps each company's data separate. I got past it by tracing the full flow: Workers AI turns text into vectors, Neon stores and compares them, and row-level security isolates each company. I then tested citations and abstention in both Claude and ChatGPT.

What I will learn next on my own: I will learn more about Cloudflare's Workers AI embedding API and reuse this tenant-scoped pattern so each user can safely save and search their own memories in another project.
