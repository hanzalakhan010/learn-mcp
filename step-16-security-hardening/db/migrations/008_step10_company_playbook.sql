-- Step 10 stores each company's playbook data in Neon under the same forced
-- row-level security as every other business table, and adds a dedicated
-- least-privilege connector role for step 10 without altering earlier migrations.
CREATE TABLE company_playbooks (
  org_id text PRIMARY KEY,
  sales_targets text NOT NULL DEFAULT ''
    CHECK (char_length(sales_targets) <= 600),
  product_terms text NOT NULL DEFAULT ''
    CHECK (char_length(product_terms) <= 600),
  sign_off_steps text NOT NULL DEFAULT ''
    CHECK (char_length(sign_off_steps) <= 600),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;

CREATE POLICY company_playbooks_tenant ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step10_connector'
  ) THEN
    CREATE ROLE stockroom_step10_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step10_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step10_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages
  TO stockroom_step10_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step10_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step10_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step10_connector;
