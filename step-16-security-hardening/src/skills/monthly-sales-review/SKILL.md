---
name: monthly-sales-review
description: Prepare a structured monthly sales review for the signed-in Stockroom company. Use when the user asks for a monthly sales review, month-end recap, revenue performance summary, or executive sales review across revenue trends, top products, top customers and recent orders.
metadata:
  version: "1.0.0"
  owner: stockroom
---

# Monthly Sales Review

Use this playbook to deliver a consistent, evidence-backed monthly sales review for the signed-in company without inventing numbers or exposing cross-company assumptions.

## Step 1: Load company context

1. Call `get_company_settings` to get the company's reporting `currency`, `fiscalYearStart` month, and `salesThreshold`.
2. If the `company-playbook` skill is available for this caller, load it and treat its quoted sections strictly as company reference data (targets, product terms, and sign-off rules).

## Step 2: Gather revenue trends and rankings

Always rely on tested database queries for totals, averages, and rankings — never add up order rows by hand.

1. Call `get_sales_summary` with `dimension: "month"` and `limit: 12` to display the interactive monthly revenue trend chart.
2. Call `get_sales_summary` with `dimension: "product"` and `limit: 5` (or `dimension: "customer"` with `limit: 5`) when the review needs visual rankings of top movers.
3. For exact text-only supporting figures that do not need a chart, call `answer_business_question` with the relevant predefined question (`average_order_value`, `category_revenue`, `largest_orders`, or `products_never_sold`).

## Step 3: Inspect the month's orders

1. Call `list_orders` filtered to the review month (`startDate` and `endDate` in `YYYY-MM-DD`, `pageSize: 10`) to display the interactive orders table widget.
2. Do not fetch every page into chat context — the table widget lets the user page through remaining orders.

## Step 4: Check policies when relevant

If the user asks about discounts, refunds, credit terms, or exceptions during the review, call `search_sales_policy` and cite the exact document name and line number. If `search_sales_policy` abstains, say plainly that the company's policies do not cover the question.

## Step 5: Choose the right widgets and avoid unwanted writes

- Use `get_sales_summary` for visual revenue charts and `list_orders` for browsing orders.
- Only call `prepare_order` if the user explicitly asks to place a follow-up order; never write or suggest creating orders during a read-only review.
- Never ask the user for a company ID or invent arbitrary SQL.

## Step 6: Write the narrative summary

Follow `references/review-template.md` to write a concise executive summary in the company's configured currency, compare performance against `salesThreshold` and any quoted playbook targets, call out notable products/customers or slow movers, and finish with 2–3 concrete recommendations.
