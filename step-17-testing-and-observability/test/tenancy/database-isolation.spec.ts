import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import {
  unsafeRawSharedConnectionForSecurityTest,
  withTenantDatabase,
} from "../../src/db/client";
import type { TenantContext } from "../../src/tenant";
import {
  businessQuestions,
  comparisonQueries,
} from "../../src/sales/questions";
import { tenantReadQueries } from "../../src/sales/production-queries";
import { COMPANY_PLAYBOOK_QUERY_SQL } from "../../src/skills/playbook";
import { deterministicEmbedding } from "../../src/embeddings";
import { vectorLiteral } from "../../src/embedding-contract";
import { searchPolicyPassages } from "../../src/retrieval/search";

const COMPANY_A = "00000000-0000-4000-8000-000000000005";
const COMPANY_B = "00000000-0000-4000-8000-000000000006";

function sharedTenant(orgId: string): TenantContext {
  return {
    orgId,
    userId: "security-test-user",
    role: "admin",
    tier: "shared",
    databaseBinding: "shared",
  };
}

const tenantTables = [
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.product_catalog_2nf",
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "public.company_settings",
  "public.event_outbox",
  "public.company_playbooks",
  "public.policy_documents",
  "public.policy_passages",
  "public.imports",
  "public.import_rows",
  "public.reports",
  "public.audit_log",
] as const;

async function withOwner<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string })
    .TEST_OWNER_DATABASE_URL;
  const client = new Client({ connectionString: ownerUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function seedSecondCompany(): Promise<void> {
  await withOwner(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [COMPANY_B]);
      await client.query(
        `INSERT INTO staging.flat_sales (
           org_id, order_id, order_date, customer_id, customer_name,
           customer_email, customer_city, product_ids, product_names,
           category_names, unit_prices, quantities
         )
         SELECT $1, order_id, order_date, customer_id, customer_name,
           customer_email, customer_city, product_ids, product_names,
           category_names, unit_prices, quantities
         FROM staging.flat_sales WHERE org_id = $2
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO staging.sales_1nf
         SELECT $1, order_id, line_no, order_date, customer_id, customer_name,
           customer_email, customer_city, product_id, product_name,
           category_name, unit_price, quantity
         FROM staging.sales_1nf WHERE org_id = $2
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO staging.product_catalog_2nf
         SELECT $1, product_id, product_name, category_name, current_price
         FROM staging.product_catalog_2nf WHERE org_id = $2
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO customers
         SELECT $1, customer_id, name, email || '.company-b', city
         FROM customers WHERE org_id = $2
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO categories
         SELECT $1, category_id, name
         FROM categories WHERE org_id = $2
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO products (
           org_id, product_id, category_id, name, current_price, description
         )
         SELECT $1, product_id, category_id, name, current_price, description
         FROM products WHERE org_id = $2
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO orders
         SELECT $1, order_id, customer_id, ordered_at
         FROM orders WHERE org_id = $2
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query(
        `INSERT INTO order_items
         SELECT $1, order_id, line_no, product_id, quantity, unit_price
         FROM order_items WHERE org_id = $2
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [COMPANY_B, COMPANY_A],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

beforeAll(seedSecondCompany);

describe("Step 17 database security", () => {
  it("uses a connector role that cannot bypass RLS or truncate tables", async () => {
    await withOwner(async (client) => {
      const result = await client.query<{
        rolbypassrls: boolean;
        rolsuper: boolean;
        can_truncate: boolean;
      }>(`
        SELECT rolbypassrls, rolsuper,
               has_table_privilege(
                 'stockroom_step17_connector',
                 'public.orders',
                 'TRUNCATE'
               ) AS can_truncate
        FROM pg_roles
        WHERE rolname = 'stockroom_step17_connector'
      `);
      expect(result.rows).toEqual([
        { rolbypassrls: false, rolsuper: false, can_truncate: false },
      ]);
    });
  });

  it("forces matching USING and WITH CHECK policies on every tenant table", async () => {
    await withOwner(async (client) => {
      const result = await client.query<{
        schema_name: string;
        table_name: string;
        row_security: boolean;
        force_row_security: boolean;
        using_expression: string;
        check_expression: string;
      }>(`
        SELECT n.nspname AS schema_name, c.relname AS table_name,
               c.relrowsecurity AS row_security,
               c.relforcerowsecurity AS force_row_security,
               pg_get_expr(p.polqual, p.polrelid) AS using_expression,
               pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
        FROM pg_policy p
        JOIN pg_class c ON c.oid = p.polrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'staging')
        ORDER BY n.nspname, c.relname
      `);
      expect(result.rows).toHaveLength(tenantTables.length);
      for (const row of result.rows) {
        expect(row.row_security).toBe(true);
        expect(row.force_row_security).toBe(true);
        expect(row.using_expression).toContain("app.tenant_id");
        expect(row.check_expression).toBe(row.using_expression);
      }
    });
  });

  it("fails closed outside forTenant", async () => {
    const counts = await unsafeRawSharedConnectionForSecurityTest(async (client) => {
      const result = await client.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM orders",
      );
      return result.rows[0]?.count;
    });
    expect(counts).toBe(0);
  });

  it("blocks company A from every company B table row", async () => {
    await withTenantDatabase(sharedTenant(COMPANY_A), async (client) => {
      for (const table of tenantTables) {
        const result = await client.query<{ count: number }>(
          `SELECT count(*)::integer AS count FROM ${table} WHERE org_id = $1`,
          [COMPANY_B],
        );
        expect(result.rows[0]?.count, table).toBe(0);
      }
    });
  });

  it("never returns another company's policy passage", async () => {
    const aliceRule = "Alice discount maximum ten percent.";
    const bobRule = "Bob discount maximum five percent.";
    await withOwner(async (client) => {
      for (const [orgId, rule] of [
        [COMPANY_A, aliceRule],
        [COMPANY_B, bobRule],
      ] as const) {
        await client.query(
          `INSERT INTO policy_documents (org_id, document_id, name)
           VALUES ($1, 'discounts', 'discounts.md')
           ON CONFLICT (org_id, document_id) DO NOTHING`,
          [orgId],
        );
        await client.query(
          `INSERT INTO policy_passages (
             org_id, document_id, line, content, embedding
           ) VALUES ($1, 'discounts', 1, $2, $3::vector)
           ON CONFLICT (org_id, document_id, line) DO UPDATE
           SET content = EXCLUDED.content, embedding = EXCLUDED.embedding`,
          [orgId, rule, vectorLiteral(deterministicEmbedding(rule))],
        );
      }
    });

    const queryEmbedding = deterministicEmbedding("discount maximum");
    const aliceRows = await withTenantDatabase(sharedTenant(COMPANY_A), (client) =>
      searchPolicyPassages(client, queryEmbedding),
    );
    expect(aliceRows.map((row) => row.content)).toContain(aliceRule);
    expect(aliceRows.map((row) => row.content)).not.toContain(bobRule);
  });

  it("blocks a planted read whose tenant WHERE clause was removed", async () => {
    const rows = await withTenantDatabase(sharedTenant(COMPANY_A), async (client) => {
      const result = await client.query<{ org_id: string }>(
        "SELECT org_id FROM orders",
      );
      return result.rows;
    });
    expect(rows.every((row) => row.org_id === COMPANY_A)).toBe(true);
    expect(rows.some((row) => row.org_id === COMPANY_B)).toBe(false);
  });

  it("rejects writes whose org_id does not match the transaction tenant", async () => {
    await expect(
      withTenantDatabase(sharedTenant(COMPANY_A), (client) =>
        client.query(
          `INSERT INTO customers (org_id, customer_id, name, email, city)
           VALUES ($1, 'CROSS-TENANT', 'Wrong company', 'wrong@example.invalid', 'Nowhere')`,
          [COMPANY_B],
        ),
      ),
    ).rejects.toThrow();
  });

  it("requires an explicit org_id predicate in every registered tenant read", () => {
    const queries = {
      ...Object.fromEntries(
        Object.entries(businessQuestions).map(([name, value]) => [
          `business_${name}`,
          value.sql,
        ]),
      ),
      ...comparisonQueries,
      ...tenantReadQueries,
      company_playbook: COMPANY_PLAYBOOK_QUERY_SQL,
    };

    for (const [name, sql] of Object.entries(queries)) {
      expect(sql, name).toMatch(/\b(?:\w+\.)?org_id\s*=\s*\$1\b/i);
    }
  });
});
