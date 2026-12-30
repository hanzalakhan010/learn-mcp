import { Client } from "pg";

const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000005";
const databaseUrl =
  process.env.SEED_DATABASE_URL ?? process.env.SHARED_MIGRATION_DATABASE_URL;
const targetOrgId = process.env.SEED_ORG_ID;

if (!databaseUrl) {
  throw new Error(
    "Set SEED_DATABASE_URL for the selected tenant database, or SHARED_MIGRATION_DATABASE_URL.",
  );
}
if (!targetOrgId || targetOrgId === "replace-with-your-verified-organization-id") {
  throw new Error("Set SEED_ORG_ID to the organization ID from your verified access token.");
}
if (targetOrgId === DEMO_ORG_ID) {
  console.log("The demo organization is already seeded by the migrations.");
  process.exit(0);
}

const client = new Client({ connectionString: databaseUrl });
client.on("error", (error) => {
  console.error("The Neon seed connection failed:", error.message);
});

await client.connect();
await client.query("BEGIN");

try {
  // Keep the same transaction-scoped tenant contract as the Worker even
  // though the bootstrap owner can administer the source demo rows.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
  await client.query(
    `INSERT INTO staging.flat_sales (
       org_id, order_id, order_date, customer_id, customer_name,
       customer_email, customer_city, product_ids, product_names,
       category_names, unit_prices, quantities
     )
     SELECT $1, order_id, order_date, customer_id, customer_name,
       customer_email, customer_city, product_ids, product_names,
       category_names, unit_prices, quantities
     FROM staging.flat_sales
     WHERE org_id = $2
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    [targetOrgId, DEMO_ORG_ID],
  );

  await client.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city)
     SELECT $1, customer_id, name, email, city
     FROM customers WHERE org_id = $2
     ON CONFLICT (org_id, customer_id) DO UPDATE
     SET name = EXCLUDED.name, email = EXCLUDED.email, city = EXCLUDED.city`,
    [targetOrgId, DEMO_ORG_ID],
  );
  await client.query(
    `INSERT INTO categories (org_id, category_id, name)
     SELECT $1, category_id, name
     FROM categories WHERE org_id = $2
     ON CONFLICT (org_id, category_id) DO UPDATE SET name = EXCLUDED.name`,
    [targetOrgId, DEMO_ORG_ID],
  );
  await client.query(
    `INSERT INTO products (
       org_id, product_id, category_id, name, current_price, description,
       description_embedding
     )
     SELECT $1, product_id, category_id, name, current_price, description,
       description_embedding
     FROM products WHERE org_id = $2
     ON CONFLICT (org_id, product_id) DO UPDATE
     SET category_id = EXCLUDED.category_id,
         name = EXCLUDED.name,
         current_price = EXCLUDED.current_price,
         description = EXCLUDED.description,
         description_embedding = EXCLUDED.description_embedding`,
    [targetOrgId, DEMO_ORG_ID],
  );
  await client.query(
    `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
     SELECT $1, order_id, customer_id, ordered_at
     FROM orders WHERE org_id = $2
     ON CONFLICT (org_id, order_id) DO UPDATE
     SET customer_id = EXCLUDED.customer_id, ordered_at = EXCLUDED.ordered_at`,
    [targetOrgId, DEMO_ORG_ID],
  );
  await client.query(
    `INSERT INTO order_items (
       org_id, order_id, line_no, product_id, quantity, unit_price
     )
     SELECT $1, order_id, line_no, product_id, quantity, unit_price
     FROM order_items WHERE org_id = $2
     ON CONFLICT (org_id, order_id, line_no) DO UPDATE
     SET product_id = EXCLUDED.product_id,
         quantity = EXCLUDED.quantity,
         unit_price = EXCLUDED.unit_price`,
    [targetOrgId, DEMO_ORG_ID],
  );

  await client.query("COMMIT");
  console.log(`Seeded Stockroom sales data for organization ${targetOrgId}.`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
