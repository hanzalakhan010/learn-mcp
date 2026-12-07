https://learn-mcp-step-01.hanzalakhan010.workers.dev/mcp

# Step 01: Hello World — notes

The live MCP endpoint is the URL on the first line (add `/mcp` in clients; it is already included above).

## Run locally

```bash
cd step-01-hello-world
npm install
npm run dev          # serves http://localhost:8787/mcp
```

Open the MCP Inspector (`npx @modelcontextprotocol/inspector`), choose **Streamable HTTP**, and connect it to `http://localhost:8787/mcp`. Both `greet` and `get_time` should be listed and callable.

## Test and type-check

```bash
npm test             # 5 tests in the Workers runtime
npm run typecheck    # wrangler types && tsc
```

The tests cover: listing both tools, `greet` returning the right name, 20 concurrent `greet` calls each keeping their own name (proof the server is stateless), `get_time` defaulting to UTC, and an unknown IANA zone returning a recoverable tool error.

## Deploy

```bash
npm run deploy       # wrangler deploy
```

The Worker is `learn-mcp-step-01` and the public endpoint is `https://learn-mcp-step-01.hanzalakhan010.workers.dev/mcp`.

`compatibility_date` is set to the date in UTC, not local time. Wrangler rejects a date ahead of UTC, and Karachi is ahead of UTC, so the local calendar can say a day that Cloudflare treats as the future.

## Tools

- `greet` — required `name`; returns a friendly greeting as text plus `structuredContent.greeting`.
- `get_time` — optional IANA `timezone` (defaults to UTC); returns `{ iso, timezone, formatted }`, or a tool error for an unknown zone.

## Practice

Answer key: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C. (If you have not answered them yet, answer first and replace this line with your own results.)

## Reflection

- **What I learned:** how a stateless remote MCP server works — one handler at module scope, but a fresh `McpServer` for every request, so nothing request-scoped can be shared between callers.
- **What was hard and how I got past it:** the new `workers.dev` subdomain failed TLS handshakes right after the first deploy; I waited a couple of minutes for Cloudflare to provision it and the live URL started working.
- **What I will learn next on my own:** tool design — how names, descriptions and input schemas change which tool the model chooses (Step 02).
