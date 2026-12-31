-- Step 17 gets its own least-privilege connector role, without altering
-- earlier migrations (the same pattern as 007 to 016).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step17_connector'
  ) THEN
    CREATE ROLE stockroom_step17_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step17_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step17_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages, imports, import_rows,
     reports
  TO stockroom_step17_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step17_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages, imports, import_rows,
     reports,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step17_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step17_connector;
-- Same rights as step 15 on the outbox: events are recorded, never erased.
GRANT SELECT, INSERT, UPDATE ON event_outbox TO stockroom_step17_connector;
-- The audit log: add and read only, as in step 16.
GRANT SELECT, INSERT ON audit_log TO stockroom_step17_connector;
