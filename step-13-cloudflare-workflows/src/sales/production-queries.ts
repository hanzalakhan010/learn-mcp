export const listOrdersSql = `
  SELECT o.order_id,
         to_char(o.ordered_at, 'YYYY-MM-DD') AS ordered_at,
         o.customer_id,
         c.name AS customer_name,
         count(oi.line_no)::integer AS line_count,
         round(sum(oi.quantity * oi.unit_price), 2)::double precision AS total
  FROM orders o
  JOIN customers c
    ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN order_items oi
    ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.ordered_at >= $2::date)
    AND ($3::date IS NULL OR o.ordered_at <= $3::date)
    AND ($4::text IS NULL OR o.customer_id = $4)
    AND ($5::text IS NULL OR o.order_id = $5)
    AND ($6::text IS NULL OR EXISTS (
      SELECT 1
      FROM order_items product_filter
      WHERE product_filter.org_id = o.org_id
        AND product_filter.order_id = o.order_id
        AND product_filter.product_id = $6
    ))
    AND (
      $7::date IS NULL
      OR (o.ordered_at, o.order_id) < ($7::date, $8::text)
    )
  GROUP BY o.order_id, o.ordered_at, o.customer_id, c.name
  ORDER BY o.ordered_at DESC, o.order_id DESC
  LIMIT $9`;

export const salesSummarySql = {
  month: `
    SELECT to_char(o.ordered_at, 'YYYY-MM') AS label,
           count(DISTINCT o.order_id)::integer AS orders,
           round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
    FROM orders o
    JOIN order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE o.org_id = $1
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT $2`,
  product: `
    SELECT p.product_id AS id, p.name AS label,
           sum(oi.quantity)::integer AS units,
           round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
    FROM products p
    JOIN order_items oi
      ON oi.org_id = p.org_id AND oi.product_id = p.product_id
    WHERE p.org_id = $1
    GROUP BY p.product_id, p.name
    ORDER BY revenue DESC, p.product_id
    LIMIT $2`,
  customer: `
    SELECT c.customer_id AS id, c.name AS label,
           count(DISTINCT o.order_id)::integer AS orders,
           round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
    FROM customers c
    JOIN orders o
      ON o.org_id = c.org_id AND o.customer_id = c.customer_id
    JOIN order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE c.org_id = $1
    GROUP BY c.customer_id, c.name
    ORDER BY revenue DESC, c.customer_id
    LIMIT $2`,
} as const;

export const customerForOrderSql = `
  SELECT customer_id
  FROM customers
  WHERE org_id = $1 AND customer_id = $2`;

export const productsForOrderSql = `
  SELECT product_id, current_price::double precision AS current_price
  FROM products
  WHERE org_id = $1 AND product_id = ANY($2::text[])
  ORDER BY product_id`;

export const listCustomersSql = `
  SELECT customer_id AS "customerId", name
  FROM customers
  WHERE org_id = $1
    AND ($2::text = '' OR customer_id ILIKE '%' || $2 || '%' OR name ILIKE '%' || $2 || '%')
  ORDER BY name, customer_id
  LIMIT $3`;

export const listProductsSql = `
  SELECT product_id AS "productId", name,
         current_price::double precision AS "currentPrice"
  FROM products
  WHERE org_id = $1
    AND ($2::text = '' OR product_id ILIKE '%' || $2 || '%' OR name ILIKE '%' || $2 || '%')
  ORDER BY name, product_id
  LIMIT $3`;

export const customerDetailsSql = `
  SELECT customer_id AS "customerId", name
  FROM customers
  WHERE org_id = $1 AND customer_id = $2`;

export const productDetailsSql = `
  SELECT product_id AS "productId", name,
         current_price::double precision AS "currentPrice"
  FROM products
  WHERE org_id = $1 AND product_id = ANY($2::text[])
  ORDER BY product_id`;

// The query audit imports this registry. RLS is the enforcement boundary, but
// explicit predicates remain a reviewable defense against future policy errors.
export const tenantReadQueries = {
  list_orders: listOrdersSql,
  summary_month: salesSummarySql.month,
  summary_product: salesSummarySql.product,
  summary_customer: salesSummarySql.customer,
  create_order_customer: customerForOrderSql,
  create_order_products: productsForOrderSql,
  list_customers: listCustomersSql,
  list_products: listProductsSql,
  prepare_order_customer: customerDetailsSql,
  prepare_order_products: productDetailsSql,
} as const;
