CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id text NOT NULL,
  document_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id),
  UNIQUE (org_id, name)
);

CREATE TABLE policy_passages (
  org_id text NOT NULL,
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents (org_id, document_id)
    ON UPDATE CASCADE ON DELETE CASCADE
);

ALTER TABLE products
  ADD COLUMN description text,
  ADD COLUMN description_embedding vector(1024);

UPDATE products
SET description = CASE name
  WHEN 'Barcode Scanner' THEN
    'A wireless barcode scanner for tracking products in warehouses and refrigerated cold-storage rooms.'
  WHEN 'Receipt Paper' THEN
    'Thermal receipt paper rolls for point-of-sale printers and customer receipts.'
  WHEN 'Label Printer' THEN
    'A compact thermal printer for producing shipping, shelf and inventory labels.'
  WHEN 'Inventory Labels' THEN
    'Durable adhesive inventory labels that remain readable in damp and refrigerated storage.'
  WHEN 'Cash Drawer' THEN
    'A lockable point-of-sale cash drawer with configurable note and coin compartments.'
  ELSE 'Stockroom product: ' || name || '.'
END;

ALTER TABLE products
  ALTER COLUMN description SET NOT NULL;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY policy_documents_tenant ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY policy_passages_tenant ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- A copied branch has recorded step 7's migration checksums, so step 8 creates
-- its own connector role in a new migration instead of rewriting history.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step08_connector'
  ) THEN
    CREATE ROLE stockroom_step08_connector
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE neondb TO stockroom_step08_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step08_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items, company_settings,
     policy_documents, policy_passages
  TO stockroom_step08_connector;
GRANT SELECT
  ON staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  TO stockroom_step08_connector;
REVOKE TRUNCATE
  ON customers, categories, products, orders, order_items, company_settings,
     policy_documents, policy_passages,
     staging.flat_sales, staging.sales_1nf, staging.product_catalog_2nf
  FROM stockroom_step08_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging
  FROM stockroom_step08_connector;
