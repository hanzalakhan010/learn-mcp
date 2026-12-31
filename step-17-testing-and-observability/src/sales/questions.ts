import { z } from "zod";

export const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "top_customers",
  "orders_by_month",
  "average_order_value",
  "revenue_by_city",
  "category_revenue",
  "largest_orders",
  "products_never_sold",
  "customer_order_frequency",
]);

export type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

export type FixedQuestion = {
  summary: string;
  sql: string;
};

export const businessQuestions: Record<BusinessQuestion, FixedQuestion> = {
  monthly_revenue: {
    summary: "Revenue grouped by calendar month",
    sql: `
      SELECT to_char(o.ordered_at, 'YYYY-MM') AS month,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1`,
  },
  top_products: {
    summary: "Products ranked by revenue",
    sql: `
      SELECT p.product_id, p.name,
             sum(oi.quantity)::integer AS units,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1
      GROUP BY p.product_id, p.name
      ORDER BY revenue DESC, p.product_id
      LIMIT 10`,
  },
  top_customers: {
    summary: "Customers ranked by revenue",
    sql: `
      SELECT c.customer_id, c.name,
             count(DISTINCT o.order_id)::integer AS orders,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
      FROM customers c
      JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name
      ORDER BY revenue DESC, c.customer_id
      LIMIT 10`,
  },
  orders_by_month: {
    summary: "Order count grouped by calendar month",
    sql: `
      SELECT to_char(ordered_at, 'YYYY-MM') AS month,
             count(*)::integer AS orders
      FROM orders
      WHERE org_id = $1
      GROUP BY 1
      ORDER BY 1`,
  },
  average_order_value: {
    summary: "Average and total order value",
    sql: `
      WITH order_totals AS (
        SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS total
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
        GROUP BY o.order_id
      )
      SELECT count(*)::integer AS orders,
             round(avg(total), 2)::double precision AS average_order_value,
             round(sum(total), 2)::double precision AS total_revenue
      FROM order_totals`,
  },
  revenue_by_city: {
    summary: "Revenue grouped by the customer's current city",
    sql: `
      SELECT c.city,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
      FROM customers c
      JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE c.org_id = $1
      GROUP BY c.city
      ORDER BY revenue DESC, c.city`,
  },
  category_revenue: {
    summary: "Revenue grouped by product category",
    sql: `
      SELECT c.category_id, c.name,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS revenue
      FROM categories c
      JOIN products p ON p.org_id = c.org_id AND p.category_id = c.category_id
      JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      WHERE c.org_id = $1
      GROUP BY c.category_id, c.name
      ORDER BY revenue DESC, c.category_id`,
  },
  largest_orders: {
    summary: "Orders ranked by total value",
    sql: `
      SELECT o.order_id, to_char(o.ordered_at, 'YYYY-MM-DD') AS ordered_at,
             c.name AS customer,
             round(sum(oi.quantity * oi.unit_price), 2)::double precision AS total
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.ordered_at, c.name
      ORDER BY total DESC, o.order_id
      LIMIT 10`,
  },
  products_never_sold: {
    summary: "Catalog products with no matching order line",
    sql: `
      SELECT p.product_id, p.name
      FROM products p
      LEFT JOIN order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      WHERE p.org_id = $1 AND oi.product_id IS NULL
      ORDER BY p.product_id`,
  },
  customer_order_frequency: {
    summary: "Customers ranked by number of orders",
    sql: `
      SELECT c.customer_id, c.name, count(o.order_id)::integer AS orders
      FROM customers c
      LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name
      ORDER BY orders DESC, c.customer_id`,
  },
};

export const comparisonQuestionSchema = z.enum([
  "customer_cities",
  "monthly_revenue",
]);

export type ComparisonQuestion = z.infer<typeof comparisonQuestionSchema>;

export const comparisonQueries = {
  customer_cities_flat: `
    SELECT customer_id, customer_name,
           array_to_string(array_agg(DISTINCT customer_city ORDER BY customer_city), ', ') AS cities,
           count(DISTINCT customer_city)::integer AS city_count
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_id, customer_name
    ORDER BY customer_id`,
  customer_cities_normalized: `
    SELECT customer_id, name AS customer_name, city AS cities,
           1::integer AS city_count
    FROM customers
    WHERE org_id = $1
    ORDER BY customer_id`,
  monthly_revenue_flat: `
    SELECT to_char(f.order_date, 'YYYY-MM') AS month,
           round(sum(
             price.value::numeric * quantity.values[price.ordinality]::integer
           ), 2)::double precision AS revenue
    FROM staging.flat_sales f
    CROSS JOIN LATERAL
      unnest(string_to_array(f.unit_prices, '|')) WITH ORDINALITY AS price(value, ordinality)
    CROSS JOIN LATERAL
      (SELECT string_to_array(f.quantities, '|') AS values) AS quantity
    WHERE f.org_id = $1
    GROUP BY 1
    ORDER BY 1`,
} as const;
