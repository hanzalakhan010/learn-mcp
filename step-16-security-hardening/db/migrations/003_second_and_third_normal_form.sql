-- The first staging table below makes the 2NF step visible: product facts no
-- longer depend on only the product part of an order-line key. The public
-- tables then remove transitive dependencies to reach 3NF.
CREATE TABLE staging.product_catalog_2nf (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  current_price numeric(12, 2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, product_id)
);

INSERT INTO staging.product_catalog_2nf
SELECT DISTINCT ON (org_id, product_id)
  org_id, product_id, product_name, category_name, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_id, order_date DESC;

CREATE TABLE customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL,
  current_price numeric(12, 2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES categories (org_id, category_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  customer_id text NOT NULL,
  ordered_at date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES customers (org_id, customer_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id)
    REFERENCES orders (org_id, order_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  FOREIGN KEY (org_id, product_id)
    REFERENCES products (org_id, product_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_id)
  org_id, customer_id, customer_name, customer_email, customer_city
FROM staging.sales_1nf
-- The latest spreadsheet row wins during the one-time cleanup. Future writes
-- update this single customer row, eliminating the old update anomaly.
ORDER BY org_id, customer_id, order_date DESC;

INSERT INTO categories (org_id, category_id, name)
SELECT
  org_id,
  'CAT-' || lpad(dense_rank() OVER (PARTITION BY org_id ORDER BY category_name)::text, 3, '0'),
  category_name
FROM (
  SELECT DISTINCT org_id, category_name
  FROM staging.product_catalog_2nf
) AS unique_categories;

INSERT INTO products (org_id, product_id, category_id, name, current_price)
SELECT
  p.org_id, p.product_id, c.category_id, p.product_name, p.current_price
FROM staging.product_catalog_2nf AS p
JOIN categories AS c
  ON c.org_id = p.org_id AND c.name = p.category_name;

INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
SELECT DISTINCT org_id, order_id, customer_id, order_date
FROM staging.sales_1nf;

INSERT INTO order_items (
  org_id, order_id, line_no, product_id, quantity, unit_price
)
SELECT
  org_id, order_id, line_no, product_id, quantity, unit_price
FROM staging.sales_1nf;

COMMENT ON COLUMN order_items.unit_price IS
  'Sale price copied intentionally so historical revenue does not change with the product catalog.';
