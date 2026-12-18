https://learn-mcp-step-09.hanzalakhan010.workers.dev/mcp

# Step 09 notes

## Verification

- Type-checking passed.
- All 38 automated tests passed across five test files.
- The production Worker was deployed successfully.
- `list_orders` rendered the paginated React orders table.
- `get_sales_summary` rendered the interactive React sales chart.
- `prepare_order` rendered the React order form, searched customers and products through app-only tools, and created an order once while preventing duplicate submission.
- The widgets were tested with populated tenant-scoped data in both Claude and ChatGPT.
- Cross-tenant tests confirmed that widget tools use the verified signed-in company rather than a company ID supplied by the model or widget.

## Practice questions

Practice: 1 A, 2 A, 3 C, 4 C, 5 A, 6 C, 7 A, 8 C, 9 D, 10 C, 11 A, 12 A, 13 B, 14 C, 15 D

## Reflection

What I learned: How to render widgets and user interfaces with MCP.
What was hard and how I got past it: Understanding how different providers behave with the same MCP server. I got past it by testing the widgets in both providers and comparing their behaviour.
What I will learn next on my own: How to add more interactive charts.
