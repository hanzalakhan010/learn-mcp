import { z } from "zod";
import { withTenantDatabase } from "../db/client";
import { publishEvents, recordOrderEvents } from "../events/outbox";
import type { Identity } from "../identity";
import { customerForOrderSql, productsForOrderSql } from "./production-queries";

export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

export const createOrderInput = z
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

export type CreateOrderInput = z.infer<typeof createOrderInput>;

export const createOrderOutput = z.object({
  orderId: z.string(),
  customerId: z.string(),
  saleDate: isoDateSchema,
  lineCount: z.number(),
  total: z.number(),
});

export type CreatedOrder = z.infer<typeof createOrderOutput>;

async function readExistingOrder(
  identity: Identity,
  orderId: string,
): Promise<CreatedOrder | null> {
  return withTenantDatabase(identity, async (client) => {
    const result = await client.query<{
      orderId: string;
      customerId: string;
      saleDate: string;
      lineCount: number;
      total: number;
    }>(
      `SELECT o.order_id AS "orderId",
              o.customer_id AS "customerId",
              to_char(o.ordered_at, 'YYYY-MM-DD') AS "saleDate",
              count(oi.line_no)::integer AS "lineCount",
              round(sum(oi.quantity * oi.unit_price), 2)::double precision AS total
       FROM orders o
       JOIN order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE o.org_id = $1 AND o.order_id = $2
       GROUP BY o.order_id, o.customer_id, o.ordered_at`,
      [identity.orgId, orderId],
    );
    return result.rows[0] ?? null;
  });
}

export async function createSalesOrder(
  identity: Identity,
  input: CreateOrderInput,
  orderId = `ORD-${crypto.randomUUID()}`,
  // An import can hold 500 old orders, so it turns the order.created event off.
  { announce = true }: { announce?: boolean } = {},
): Promise<CreatedOrder | null> {
  const effectiveDate = input.saleDate ?? new Date().toISOString().slice(0, 10);

  const requestId = crypto.randomUUID();
  let eventIds: string[] = [];

  try {
    const created = await withTenantDatabase(identity, async (client) => {
      const customer = await client.query(customerForOrderSql, [
        identity.orgId,
        input.customerId,
      ]);
      if (customer.rowCount !== 1) return null;

      const productIds = input.items.map((item) => item.productId);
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
        [identity.orgId, orderId, input.customerId, effectiveDate],
      );

      let total = 0;
      for (const [index, item] of input.items.entries()) {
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

      const order = {
        orderId,
        customerId: input.customerId,
        saleDate: effectiveDate,
        lineCount: input.items.length,
        total: Math.round(total * 100) / 100,
      };
      eventIds = await recordOrderEvents(client, identity, requestId, { ...order, announce });
      return order;
    });
    // Only after the commit, so a rolled-back order can never send an event.
    await publishEvents(identity, requestId, eventIds);
    return created;
  } catch (error) {
    const postgresError = error as { code?: string };
    if (postgresError.code !== "23505") throw error;
    return readExistingOrder(identity, orderId);
  }
}
