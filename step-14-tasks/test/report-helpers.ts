import { env, exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as PostgresClient } from "pg";
import { MCP_URL } from "./auth-helpers";

export const REPORT_YEAR = 2021; // must stay at or below the current year, the cap in start_sales_report

export function claim(token: string, name: string): string {
  const encoded = token.split(".")[1];
  if (!encoded) throw new Error("Access token has no payload.");
  const payload = JSON.parse(
    atob(encoded.replace(/-/g, "+").replace(/_/g, "/")),
  ) as Record<string, unknown>;
  const value = payload[name];
  if (typeof value !== "string") throw new Error(`Access token has no ${name} claim.`);
  return value;
}

/** Seeds one category, product, customer and two orders in REPORT_YEAR for the given org. */
export async function seedReportData(orgId: string): Promise<void> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      `INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'CAT-REPORT', 'Report category')
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price, description)
       VALUES ($1, 'PROD-REPORT', 'CAT-REPORT', 'Report product', 20.00, 'A product used only by the report tests.')
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUST-REPORT', 'Report customer', $2, 'Report City')
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, `report-${orgId}@example.invalid`],
    );
    for (const [orderId, date, quantity] of [
      ["RPT-ORDER-1", `${REPORT_YEAR}-02-10`, 3],
      ["RPT-ORDER-2", `${REPORT_YEAR}-05-20`, 2],
    ] as const) {
      await database.query(
        `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
         VALUES ($1, $2, 'CUST-REPORT', $3::date)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, orderId, date],
      );
      await database.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, $2, 1, 'PROD-REPORT', $3, 20.00)
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [orgId, orderId, quantity],
      );
    }
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK");
    throw error;
  } finally {
    await database.end();
  }
}

export async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "step-14-report-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("Host", new URL(request.url).host);
      request.headers.set("Authorization", `Bearer ${token}`);
      return exports.default!.fetch(request);
    },
  });
  await client.connect(transport);
  return client;
}
