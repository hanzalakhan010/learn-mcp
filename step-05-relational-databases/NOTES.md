Live MCP URL: https://learn-mcp-step-05.hanzalakhan010.workers.dev/mcp

# Step 05 notes

## Flat import and anomalies

`staging.flat_sales` preserves the spreadsheet shape so `compare_designs` can
show why it is unsafe as the source of truth. Customer, product and category
facts repeat on each order. Rows `ORD-001`, `ORD-006` and `ORD-011` also put
several products, prices and quantities into pipe-delimited cells.

- **Update anomaly:** `CUS-001` says Karachi on earlier orders but Hyderabad on
  `ORD-009`; changing only one row gives two answers for the customer's city.
- **Insert anomaly:** a product cannot be recorded until an order-shaped row
  supplies customer and order fields that do not describe the product.
- **Delete anomaly:** deleting the last order for a customer or product also
  deletes the only remaining copy of that entity's facts.

## First normal form

**Rule:** each cell contains one value and there are no repeating groups.

`product_ids`, `product_names`, `category_names`, `unit_prices` and
`quantities` violate 1NF because one cell may contain several pipe-delimited
values. Migration `002_first_normal_form.sql` splits those lists by matching
ordinal position and writes one `staging.sales_1nf` row per order line.

## Second normal form

**Rule:** every non-key fact depends on the whole composite key.

In an order line keyed by `(org_id, order_id, line_no)`, a product's name,
category and current catalog price depend on `(org_id, product_id)`, not the
whole order-line key. Migration `003_second_and_third_normal_form.sql` first
moves those facts to `staging.product_catalog_2nf`.

## Third normal form

**Rule:** a non-key fact must not depend on another non-key fact.

The customer's name, email and city depend on `customer_id`, not on the order.
The category name depends on the category, not on the product row. Migration
`003_second_and_third_normal_form.sql` finishes the design with one table per
entity: `customers`, `categories`, `products`, `orders` and `order_items`.

`order_items.unit_price` is a copy kept on purpose. It records the agreed sale
price, so changing `products.current_price` cannot rewrite historical revenue.

Every primary and foreign key begins with `org_id`. Even before row-level
security is added in step 6, Postgres cannot link an order, line, product or
customer to a row owned by another company.

## Entity relationship diagram

```mermaid
erDiagram
  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }
  CATEGORIES {
    text org_id PK
    text category_id PK
    text name
  }
  PRODUCTS {
    text org_id PK,FK
    text product_id PK
    text category_id FK
    text name
    numeric current_price
  }
  ORDERS {
    text org_id PK,FK
    text order_id PK
    text customer_id FK
    date ordered_at
  }
  ORDER_ITEMS {
    text org_id PK,FK
    text order_id PK,FK
    integer line_no PK
    text product_id FK
    integer quantity
    numeric unit_price
  }

  CUSTOMERS ||--o{ ORDERS : receives
  CATEGORIES ||--o{ PRODUCTS : groups
  ORDERS ||--|{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : sold_as
```

## Practice questions

Practice: 1 C, 2 A, 3 B, 4 C, 5 A, 6 C, 7 C, 8 C, 9 A, 10 C, 11 D, 12 C, 13 B, 14 B, 15 A

Score: 11/15 (73%). Review questions 3, 4, 7 and 8.

## Reflection

What I learned: I learned how to connect Neon to an MCP server and run fixed, parameterized SQL queries with guardrails.

What was hard and how I got past it: Getting the tools to return the actual schema and report values was hard. Testing in Claude and ChatGPT exposed the problem, then we fixed the text responses and added regression tests.

What I will learn next on my own: I will learn how Hyperdrive connects Cloudflare Workers to PostgreSQL and MySQL databases.
