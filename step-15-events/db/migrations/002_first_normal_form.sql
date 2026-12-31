CREATE TABLE staging.sales_1nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO staging.sales_1nf (
  org_id, order_id, line_no, order_date, customer_id, customer_name,
  customer_email, customer_city, product_id, product_name, category_name,
  unit_price, quantity
)
SELECT
  f.org_id,
  f.order_id,
  product.ordinality::integer,
  f.order_date,
  f.customer_id,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  product.value,
  names.values[product.ordinality],
  categories.values[product.ordinality],
  prices.values[product.ordinality]::numeric(12, 2),
  quantities.values[product.ordinality]::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL
  unnest(string_to_array(f.product_ids, '|')) WITH ORDINALITY AS product(value, ordinality)
CROSS JOIN LATERAL
  (SELECT string_to_array(f.product_names, '|') AS values) AS names
CROSS JOIN LATERAL
  (SELECT string_to_array(f.category_names, '|') AS values) AS categories
CROSS JOIN LATERAL
  (SELECT string_to_array(f.unit_prices, '|') AS values) AS prices
CROSS JOIN LATERAL
  (SELECT string_to_array(f.quantities, '|') AS values) AS quantities;
