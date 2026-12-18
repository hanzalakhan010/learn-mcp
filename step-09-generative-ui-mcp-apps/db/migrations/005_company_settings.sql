CREATE TABLE company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL DEFAULT 'USD'
    CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start smallint NOT NULL DEFAULT 1
    CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY company_settings_tenant ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Step 07 gets its own least-privilege connector role. Migration 004 remains
-- byte-for-byte identical to Step 06 because the shared branch has already
-- recorded its checksum.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step07_connector'
  ) THEN
    CREATE ROLE stockroom_step07_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step07_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step07_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings
  TO stockroom_step07_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step07_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step07_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step07_connector;
