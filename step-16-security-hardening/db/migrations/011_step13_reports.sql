-- Step 13 stores generated sales reports in Neon under the same forced
-- row-level security as every other business table, and adds a dedicated
-- least-privilege connector role for step 13 without altering earlier
-- migrations (the same pattern as 007, 008, 009, and 010).
--
-- id is the Workflow instance ID: the Workflow's save-report step upserts
-- this row by that same ID, so a retried step is naturally idempotent.
CREATE TABLE reports (
  org_id text NOT NULL,
  id text NOT NULL,
  user_id text NOT NULL,
  year integer NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'errored')),
  summary jsonb,
  approved_by text,
  published_at timestamptz,
  refused_reason text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY reports_tenant ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step13_connector'
  ) THEN
    CREATE ROLE stockroom_step13_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step13_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step13_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages, imports, import_rows,
     reports
  TO stockroom_step13_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step13_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     company_playbooks, policy_documents, policy_passages, imports, import_rows,
     reports,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step13_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step13_connector;
