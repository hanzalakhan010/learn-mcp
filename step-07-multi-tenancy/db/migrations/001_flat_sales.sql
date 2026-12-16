CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  source_row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_ids text NOT NULL,
  product_names text NOT NULL,
  category_names text NOT NULL,
  unit_prices text NOT NULL,
  quantities text NOT NULL,
  CHECK (org_id <> ''),
  UNIQUE (org_id, order_id)
);

COMMENT ON TABLE staging.flat_sales IS
  'Imported spreadsheet before normalization. Pipe-delimited cells intentionally demonstrate a 1NF violation.';

WITH demo(org_id) AS (
  VALUES ('00000000-0000-4000-8000-000000000005'::text)
)
INSERT INTO staging.flat_sales (
  org_id, order_id, order_date, customer_id, customer_name,
  customer_email, customer_city, product_ids, product_names,
  category_names, unit_prices, quantities
)
SELECT demo.org_id, values.*
FROM demo
CROSS JOIN (
  VALUES
    ('ORD-001', DATE '2026-01-15', 'CUS-001', 'Karachi Foods', 'orders@karachifoods.example', 'Karachi', 'PROD-001|PROD-002', 'Barcode Scanner|Receipt Paper', 'Hardware|Supplies', '149.00|24.50', '1|4'),
    ('ORD-002', DATE '2026-02-11', 'CUS-002', 'Lahore Traders', 'buying@lahoretraders.example', 'Lahore', 'PROD-003', 'Label Printer', 'Hardware', '219.00', '1'),
    ('ORD-003', DATE '2026-03-09', 'CUS-003', 'Islamabad Mart', 'procurement@islamabadmart.example', 'Islamabad', 'PROD-004', 'Inventory Labels', 'Supplies', '18.75', '8'),
    ('ORD-004', DATE '2026-04-18', 'CUS-001', 'Karachi Foods', 'orders@karachifoods.example', 'Karachi', 'PROD-002', 'Receipt Paper', 'Supplies', '25.00', '10'),
    ('ORD-005', DATE '2026-05-22', 'CUS-004', 'Peshawar Retail', 'owner@peshawarretail.example', 'Peshawar', 'PROD-005', 'Cash Drawer', 'Hardware', '89.00', '2'),
    ('ORD-006', DATE '2026-06-07', 'CUS-002', 'Lahore Traders', 'buying@lahoretraders.example', 'Lahore', 'PROD-001|PROD-004', 'Barcode Scanner|Inventory Labels', 'Hardware|Supplies', '145.00|18.75', '2|5'),
    ('ORD-007', DATE '2026-07-14', 'CUS-005', 'Quetta Supplies', 'sales@quettasupplies.example', 'Quetta', 'PROD-003', 'Label Printer', 'Hardware', '225.00', '1'),
    ('ORD-008', DATE '2026-08-03', 'CUS-003', 'Islamabad Mart', 'procurement@islamabadmart.example', 'Islamabad', 'PROD-002', 'Receipt Paper', 'Supplies', '24.50', '12'),
    ('ORD-009', DATE '2026-09-19', 'CUS-001', 'Karachi Foods', 'orders@karachifoods.example', 'Hyderabad', 'PROD-005', 'Cash Drawer', 'Hardware', '92.00', '1'),
    ('ORD-010', DATE '2026-10-12', 'CUS-004', 'Peshawar Retail', 'owner@peshawarretail.example', 'Peshawar', 'PROD-001', 'Barcode Scanner', 'Hardware', '149.00', '3'),
    ('ORD-011', DATE '2026-11-25', 'CUS-005', 'Quetta Supplies', 'sales@quettasupplies.example', 'Quetta', 'PROD-004|PROD-002', 'Inventory Labels|Receipt Paper', 'Supplies|Supplies', '19.25|25.00', '20|6'),
    ('ORD-012', DATE '2026-12-05', 'CUS-002', 'Lahore Traders', 'buying@lahoretraders.example', 'Lahore', 'PROD-003', 'Label Printer', 'Hardware', '219.00', '2')
) AS values (
  order_id, order_date, customer_id, customer_name, customer_email,
  customer_city, product_ids, product_names, category_names,
  unit_prices, quantities
);
