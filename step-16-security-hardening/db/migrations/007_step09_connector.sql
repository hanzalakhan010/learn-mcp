-- The step 9 Neon branches inherit earlier migration history. Create a new
-- least-privilege connector role without rewriting the applied migrations.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step09_connector'
  ) THEN
    CREATE ROLE stockroom_step09_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step09_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step09_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings,
     policy_documents, policy_passages
  TO stockroom_step09_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step09_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     policy_documents, policy_passages,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step09_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step09_connector;
