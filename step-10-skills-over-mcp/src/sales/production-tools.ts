import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { withTenantDatabase } from "../db/client";
import type { Identity } from "../identity";
import {
  ORDER_FORM_URI,
  ORDERS_TABLE_URI,
  SALES_CHART_URI,
} from "../widget-resources";
import {
  customerDetailsSql,
  customerForOrderSql,
  listCustomersSql,
  listOrdersSql,
  listProductsSql,
  productDetailsSql,
  productsForOrderSql,
  salesSummarySql,
} from "./production-queries";

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const listOrdersInput = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    customerId: z.string().min(1).max(64).optional(),
    orderId: z.string().min(1).max(128).optional(),
    productId: z.string().min(1).max(64).optional(),
    cursor: z.string().min(1).max(512).optional(),
    pageSize: z.number().int().min(1).max(50).default(10),
  })
  .strict()
  .refine(
    ({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate,
    { message: "startDate must not be after endDate.", path: ["endDate"] },
  );

const orderRowSchema = z.object({
  order_id: z.string(),
  ordered_at: z.string(),
  customer_id: z.string(),
  customer_name: z.string(),
  line_count: z.number(),
  total: z.number(),
});
type OrderRow = z.infer<typeof orderRowSchema>;

const listOrdersOutput = z.object({
  orders: z.array(orderRowSchema),
  nextCursor: z.string().nullable(),
});

const summaryDimensionSchema = z.enum(["month", "product", "customer"]);
const summaryRowSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
type SummaryRow = z.infer<typeof summaryRowSchema>;

const salesSummaryOutput = z.object({
  dimension: summaryDimensionSchema,
  rows: z.array(summaryRowSchema),
});

const createOrderInput = z
  .object({
    customerId: z.string().min(1).max(64),
    saleDate: isoDateSchema.optional(),
    items: z
      .array(
        z
          .object({
            productId: z.string().min(1).max(64),
            quantity: z.number().int().min(1).max(10_000),
          })
          .strict(),
      )
      .min(1)
      .max(25),
  })
  .strict()
  .refine(
    ({ items }) => new Set(items.map((item) => item.productId)).size === items.length,
    { message: "Each product may appear only once.", path: ["items"] },
  );

const createOrderOutput = z.object({
  orderId: z.string(),
  customerId: z.string(),
  saleDate: isoDateSchema,
  lineCount: z.number(),
  total: z.number(),
});

const customerSchema = z.object({
  customerId: z.string(),
  name: z.string(),
});

const productSchema = z.object({
  productId: z.string(),
  name: z.string(),
  currentPrice: z.number(),
});

const catalogSearchInput = z.object({
  query: z.string().max(100).default(""),
  pageSize: z.number().int().min(1).max(25).default(10),
}).strict();

const prepareOrderInput = z
  .object({
    customerId: z.string().min(1).max(64).optional(),
    saleDate: isoDateSchema.optional(),
    items: z
      .array(
        z.object({
          productId: z.string().min(1).max(64),
          quantity: z.number().int().min(1).max(10_000),
        }).strict(),
      )
      .max(25)
      .default([]),
  })
  .strict()
  .refine(
    ({ items }) => new Set(items.map((item) => item.productId)).size === items.length,
    { message: "Each product may appear only once.", path: ["items"] },
  );

const preparedOrderOutput = z.object({
  saleDate: isoDateSchema.nullable(),
  customer: customerSchema.nullable(),
  items: z.array(productSchema.extend({ quantity: z.number().int() })),
  missingCustomerId: z.string().nullable(),
  missingProductIds: z.array(z.string()),
});

type CursorValue = { orderedAt: string; orderId: string };

function encodeCursor(value: CursorValue): string {
  return btoa(JSON.stringify(value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeCursor(cursor: string | undefined): CursorValue | null {
  if (!cursor) return null;
  try {
    const base64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const value = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as {
      orderedAt?: unknown;
      orderId?: unknown;
    };
    if (
      typeof value.orderedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value.orderedAt) ||
      typeof value.orderId !== "string" ||
      value.orderId.length === 0
    ) {
      return null;
    }
    return { orderedAt: value.orderedAt, orderId: value.orderId };
  } catch {
    return null;
  }
}

function formatRows(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "(no rows)";
  return rows
    .map((row) =>
      Object.entries(row)
        .map(([key, value]) => `${key}: ${value === null ? "null" : String(value)}`)
        .join("; "),
    )
    .map((line) => `- ${line}`)
    .join("\n");
}

function databaseError(tool: string, error: unknown) {
  console.error(`${tool} failed:`, error instanceof Error ? error.message : "database error");
  return {
    content: [
      {
        type: "text" as const,
        text: "Stockroom's sales database is temporarily unavailable. Try again later.",
      },
    ],
    isError: true,
  };
}

export function registerProductionSalesTools(server: McpServer, identity: Identity): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "Show orders table",
      description:
        "List the signed-in company's orders newest-first in an interactive table. Filter by YYYY-MM-DD dates, orderId, customerId or productId; pageSize 1–50 (default 10). Let the table widget handle later pages. Never accepts a company ID.",
      inputSchema: listOrdersInput,
      outputSchema: listOrdersOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
    },
    async ({
      startDate,
      endDate,
      customerId,
      orderId,
      productId,
      cursor,
      pageSize,
    }) => {
      const decoded = decodeCursor(cursor);
      if (cursor && !decoded) {
        return {
          content: [{ type: "text", text: "The pagination cursor is invalid. Start again without it." }],
          isError: true,
        };
      }

      try {
        const rows = await withTenantDatabase(identity, async (client) => {
          const result = await client.query<OrderRow>(listOrdersSql, [
            identity.orgId,
            startDate ?? null,
            endDate ?? null,
            customerId ?? null,
            orderId ?? null,
            productId ?? null,
            decoded?.orderedAt ?? null,
            decoded?.orderId ?? null,
            pageSize + 1,
          ]);
          return result.rows;
        });

        const hasNext = rows.length > pageSize;
        const orders = rows.slice(0, pageSize);
        const last = orders.at(-1);
        const nextCursor =
          hasNext && last
            ? encodeCursor({ orderedAt: last.ordered_at, orderId: last.order_id })
            : null;

        return {
          content: [
            {
              type: "text",
              text: `${orders.length} order${orders.length === 1 ? "" : "s"} in this page.\n${formatRows(orders)}\nnextCursor: ${nextCursor ?? "null"}`,
            },
          ],
          structuredContent: { orders, nextCursor },
        };
      } catch (error) {
        return databaseError("list_orders", error);
      }
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Show sales chart",
      description:
        "Aggregate revenue for the signed-in company and show an interactive chart. Dimension: month (time series), product (top products), or customer (top customers); limit 1–50 (default 12). Never accepts a company ID.",
      inputSchema: z
        .object({
          dimension: summaryDimensionSchema,
          limit: z.number().int().min(1).max(50).default(12),
        })
        .strict(),
      outputSchema: salesSummaryOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ dimension, limit }) => {
      try {
        const rows = await withTenantDatabase(identity, async (client) => {
          const result = await client.query<SummaryRow>(salesSummarySql[dimension], [
            identity.orgId,
            limit,
          ]);
          return result.rows;
        });
        return {
          content: [
            {
              type: "text",
              text: `Sales grouped by ${dimension}: ${rows.length} row${rows.length === 1 ? "" : "s"}.\n${formatRows(rows)}`,
            },
          ],
          structuredContent: { dimension, rows },
        };
      } catch (error) {
        return databaseError("get_sales_summary", error);
      }
    },
  );

  registerAppTool(
    server,
    "prepare_order",
    {
      title: "Open order form",
      description:
        "Open the interactive order-entry form for the signed-in company (read-only; never writes). Use when the user asks to place an order; prefill only established details (max 25 unique products, quantity 1–10,000, date YYYY-MM-DD). Never accepts a company ID.",
      inputSchema: prepareOrderInput,
      outputSchema: preparedOrderOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async ({ customerId, saleDate, items }) => {
      try {
        const prepared = await withTenantDatabase(identity, async (client) => {
          const customerResult = customerId
            ? await client.query<{ customerId: string; name: string }>(
                customerDetailsSql,
                [identity.orgId, customerId],
              )
            : null;
          const productIds = items.map((item) => item.productId);
          const productResult = productIds.length > 0
            ? await client.query<{
                productId: string;
                name: string;
                currentPrice: number;
              }>(productDetailsSql, [identity.orgId, productIds])
            : { rows: [] };
          const products = new Map(
            productResult.rows.map((product) => [product.productId, product]),
          );
          const resolvedItems = items.flatMap((item) => {
            const product = products.get(item.productId);
            return product ? [{ ...product, quantity: item.quantity }] : [];
          });
          return {
            saleDate: saleDate ?? null,
            customer: customerResult?.rows[0] ?? null,
            items: resolvedItems,
            missingCustomerId:
              customerId && customerResult?.rowCount !== 1 ? customerId : null,
            missingProductIds: productIds.filter((id) => !products.has(id)),
          };
        });

        return {
          content: [
            {
              type: "text",
              text: `Opened an order form with ${prepared.items.length} resolved product${prepared.items.length === 1 ? "" : "s"}. No order has been created.`,
            },
          ],
          structuredContent: prepared,
        };
      } catch (error) {
        return databaseError("prepare_order", error);
      }
    },
  );

  registerAppTool(
    server,
    "list_customers",
    {
      title: "Search customers for order form",
      description: "Search the signed-in company's customers for the order form.",
      inputSchema: catalogSearchInput,
      outputSchema: z.object({ customers: z.array(customerSchema) }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ query, pageSize }) => {
      try {
        const customers = await withTenantDatabase(identity, async (client) => {
          const result = await client.query<{ customerId: string; name: string }>(
            listCustomersSql,
            [identity.orgId, query, pageSize],
          );
          return result.rows;
        });
        return {
          content: [{
            type: "text",
            text: `${customers.length} matching customer${customers.length === 1 ? "" : "s"}.`,
          }],
          structuredContent: { customers },
        };
      } catch (error) {
        return databaseError("list_customers", error);
      }
    },
  );

  registerAppTool(
    server,
    "list_products",
    {
      title: "Search products for order form",
      description: "Search the signed-in company's products for the order form.",
      inputSchema: catalogSearchInput,
      outputSchema: z.object({ products: z.array(productSchema) }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ query, pageSize }) => {
      try {
        const products = await withTenantDatabase(identity, async (client) => {
          const result = await client.query<{
            productId: string;
            name: string;
            currentPrice: number;
          }>(listProductsSql, [identity.orgId, query, pageSize]);
          return result.rows;
        });
        return {
          content: [{
            type: "text",
            text: `${products.length} matching product${products.length === 1 ? "" : "s"}.`,
          }],
          structuredContent: { products },
        };
      } catch (error) {
        return databaseError("list_products", error);
      }
    },
  );

  registerAppTool(
    server,
    "create_order",
    {
      title: "Create a sales order",
      description:
        "Create one order for the signed-in company. Validates the customer and products, snapshots current catalog prices, and writes the order and all line items atomically.",
      inputSchema: createOrderInput,
      outputSchema: createOrderOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ customerId, saleDate, items }) => {
      const orderId = `ORD-${crypto.randomUUID()}`;
      const effectiveDate = saleDate ?? new Date().toISOString().slice(0, 10);

      try {
        const created = await withTenantDatabase(identity, async (client) => {
          const customer = await client.query(customerForOrderSql, [
            identity.orgId,
            customerId,
          ]);
          if (customer.rowCount !== 1) return null;

          const productIds = items.map((item) => item.productId);
          const products = await client.query<{
            product_id: string;
            current_price: number;
          }>(productsForOrderSql, [identity.orgId, productIds]);
          if (products.rowCount !== productIds.length) return null;

          const prices = new Map(
            products.rows.map((product) => [product.product_id, product.current_price]),
          );
          await client.query(
            `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
             VALUES ($1, $2, $3, $4::date)`,
            [identity.orgId, orderId, customerId, effectiveDate],
          );

          let total = 0;
          for (const [index, item] of items.entries()) {
            const price = prices.get(item.productId);
            if (price === undefined) return null;
            await client.query(
              `INSERT INTO order_items (
                 org_id, order_id, line_no, product_id, quantity, unit_price
               ) VALUES ($1, $2, $3, $4, $5, $6)`,
              [
                identity.orgId,
                orderId,
                index + 1,
                item.productId,
                item.quantity,
                price,
              ],
            );
            total += item.quantity * price;
          }

          return {
            orderId,
            customerId,
            saleDate: effectiveDate,
            lineCount: items.length,
            total: Math.round(total * 100) / 100,
          };
        });

        if (!created) {
          return {
            content: [
              {
                type: "text",
                text: "The customer or product was not found. No order was created.",
              },
            ],
            isError: true,
          };
        }

        return {
          content: [
            {
              type: "text",
              text: `Created order ${created.orderId} with ${created.lineCount} line${created.lineCount === 1 ? "" : "s"} for a total of ${created.total.toFixed(2)}.`,
            },
          ],
          structuredContent: created,
        };
      } catch (error) {
        return databaseError("create_order", error);
      }
    },
  );
}
