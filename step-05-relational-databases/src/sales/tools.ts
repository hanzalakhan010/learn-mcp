import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withDatabase } from "../db/client";
import type { Identity } from "../identity";
import {
  businessQuestionSchema,
  businessQuestions,
  comparisonQuestionSchema,
  type ComparisonQuestion,
} from "./questions";

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const rowSchema = z.record(z.string(), scalarSchema);
type ScalarRow = Record<string, string | number | boolean | null>;

const columnSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  nullable: z.boolean(),
});

const keySchema = z.object({
  name: z.string(),
  type: z.enum(["PRIMARY KEY", "FOREIGN KEY", "UNIQUE"]),
  columns: z.array(z.string()),
  referencedTable: z.string().nullable(),
  referencedColumns: z.array(z.string()),
});

const tableSchema = z.object({
  name: z.string(),
  columns: z.array(columnSchema),
  keys: z.array(keySchema),
});

const describeSchemaOutput = z.object({
  tables: z.array(tableSchema),
});

const questionOutput = z.object({
  question: businessQuestionSchema,
  summary: z.string(),
  rows: z.array(rowSchema),
});

const compareOutput = z.object({
  question: comparisonQuestionSchema,
  flatRows: z.array(rowSchema),
  normalizedRows: z.array(rowSchema),
  finding: z.string(),
});

type CatalogColumn = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: "YES" | "NO";
};

type CatalogKey = {
  table_name: string;
  constraint_name: string;
  constraint_type: "PRIMARY KEY" | "FOREIGN KEY" | "UNIQUE";
  columns: string[] | string;
  referenced_table: string | null;
  referenced_columns: string[] | string | null;
};

function textArray(value: string[] | string | null): string[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value;
  if (value === "{}") return [];
  return value.slice(1, -1).split(",").map((item) => item.replace(/^"|"$/g, ""));
}

function formatRows(rows: ScalarRow[]): string {
  if (rows.length === 0) return "(no rows)";
  return rows
    .map(
      (row) =>
        `- ${Object.entries(row)
          .map(([name, value]) => `${name}: ${value === null ? "null" : String(value)}`)
          .join("; ")}`,
    )
    .join("\n");
}

function databaseError(tool: string, error: unknown) {
  console.error(`${tool} failed:`, error instanceof Error ? error.message : "unknown database error");
  return {
    content: [
      {
        type: "text" as const,
        text: "Stockroom's sales database is temporarily unavailable. Try again; if it continues, ask the administrator to check the Neon connection and migrations.",
      },
    ],
    isError: true,
  };
}

async function compareQuestion(orgId: string, question: ComparisonQuestion) {
  return withDatabase(async (client) => {
    if (question === "customer_cities") {
      const flat = await client.query<ScalarRow>(
        `SELECT customer_id, customer_name,
                array_to_string(array_agg(DISTINCT customer_city ORDER BY customer_city), ', ') AS cities,
                count(DISTINCT customer_city)::integer AS city_count
         FROM staging.flat_sales
         WHERE org_id = $1
         GROUP BY customer_id, customer_name
         ORDER BY customer_id`,
        [orgId],
      );
      const normalized = await client.query<ScalarRow>(
        `SELECT customer_id, name AS customer_name, city AS cities, 1::integer AS city_count
         FROM customers
         WHERE org_id = $1
         ORDER BY customer_id`,
        [orgId],
      );
      const conflicts = flat.rows.filter((row) => Number(row.city_count) > 1).length;
      return {
        flatRows: flat.rows,
        normalizedRows: normalized.rows,
        finding:
          conflicts === 0
            ? "The flat import has no conflicting customer cities in this company, but it still repeats the city on every order."
            : `${conflicts} customer record${conflicts === 1 ? "" : "s"} has conflicting cities in the flat import. The normalized design keeps one current city per customer.`,
      };
    }

    const flat = await client.query<ScalarRow>(
      `SELECT to_char(f.order_date, 'YYYY-MM') AS month,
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
      [orgId],
    );
    const normalized = await client.query<ScalarRow>(
      businessQuestions.monthly_revenue.sql,
      [orgId],
    );
    const same = JSON.stringify(flat.rows) === JSON.stringify(normalized.rows);
    return {
      flatRows: flat.rows,
      normalizedRows: normalized.rows,
      finding: same
        ? "Both designs currently calculate the same revenue, but the flat query must parse lists stored inside cells."
        : "The designs return different revenue. Inspect malformed list cells or migration data before trusting the report.",
    };
  });
}

export function registerSalesTools(server: McpServer, identity: Identity): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Describe Stockroom's five normalized sales tables, their columns and their primary, unique and foreign keys. Use this to explain how customers, products, categories, orders and order items relate. It returns design metadata only, never sample rows or arbitrary SQL.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      try {
        const tables = await withDatabase(async (client) => {
          const columns = await client.query<CatalogColumn>(`
            SELECT table_name, column_name, data_type, is_nullable
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
            ORDER BY table_name, ordinal_position
          `);
          const keys = await client.query<CatalogKey>(`
            SELECT
              relation.relname AS table_name,
              constraint_record.conname AS constraint_name,
              CASE constraint_record.contype
                WHEN 'p' THEN 'PRIMARY KEY'
                WHEN 'f' THEN 'FOREIGN KEY'
                ELSE 'UNIQUE'
              END AS constraint_type,
              ARRAY(
                SELECT attribute.attname
                FROM unnest(constraint_record.conkey) WITH ORDINALITY AS key_column(attnum, position)
                JOIN pg_attribute attribute
                  ON attribute.attrelid = constraint_record.conrelid
                 AND attribute.attnum = key_column.attnum
                ORDER BY key_column.position
              ) AS columns,
              referenced_relation.relname AS referenced_table,
              CASE WHEN constraint_record.contype = 'f' THEN ARRAY(
                SELECT attribute.attname
                FROM unnest(constraint_record.confkey) WITH ORDINALITY AS key_column(attnum, position)
                JOIN pg_attribute attribute
                  ON attribute.attrelid = constraint_record.confrelid
                 AND attribute.attnum = key_column.attnum
                ORDER BY key_column.position
              ) ELSE ARRAY[]::text[] END AS referenced_columns
            FROM pg_constraint constraint_record
            JOIN pg_class relation ON relation.oid = constraint_record.conrelid
            JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
            LEFT JOIN pg_class referenced_relation ON referenced_relation.oid = constraint_record.confrelid
            WHERE namespace.nspname = 'public'
              AND relation.relname IN ('customers', 'categories', 'products', 'orders', 'order_items')
              AND constraint_record.contype IN ('p', 'f', 'u')
            ORDER BY relation.relname, constraint_record.conname
          `);

          return [...new Set(columns.rows.map((column) => column.table_name))].map((name) => ({
            name,
            columns: columns.rows
              .filter((column) => column.table_name === name)
              .map((column) => ({
                name: column.column_name,
                dataType: column.data_type,
                nullable: column.is_nullable === "YES",
              })),
            keys: keys.rows
              .filter((key) => key.table_name === name)
              .map((key) => ({
                name: key.constraint_name,
                type: key.constraint_type,
                columns: textArray(key.columns),
                referencedTable: key.referenced_table,
                referencedColumns: textArray(key.referenced_columns),
              })),
          }));
        });

        const text = tables
          .map((table) => {
            const columns = table.columns
              .map(
                (column) =>
                  `${column.name} ${column.dataType}${column.nullable ? "" : " NOT NULL"}`,
              )
              .join(", ");
            const keys = table.keys
              .map((key) => {
                const target =
                  key.type === "FOREIGN KEY"
                    ? ` -> ${key.referencedTable}(${key.referencedColumns.join(", ")})`
                    : "";
                return `${key.type} ${key.name} (${key.columns.join(", ")})${target}`;
              })
              .join("; ");
            return `${table.name}\n  Columns: ${columns}\n  Keys: ${keys}`;
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text",
              text: `${tables.length} normalized sales tables. Every business key starts with org_id so a relationship cannot cross company boundaries.\n\n${text}`,
            },
          ],
          structuredContent: { tables },
        };
      } catch (error) {
        return databaseError("describe_schema", error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten named Stockroom sales questions using fixed, reviewed and parameterized SQL for the signed-in company. Use it for revenue, product, customer, category and order summaries. It never accepts or runs SQL from the model.",
      inputSchema: z.object({
        question: businessQuestionSchema.describe("The predefined business question to answer"),
      }),
      outputSchema: questionOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ question }) => {
      const definition = businessQuestions[question];
      try {
        const rows = await withDatabase(async (client) => {
          const result = await client.query<ScalarRow>(definition.sql, [identity.orgId]);
          return result.rows;
        });
        return {
          content: [
            {
              type: "text",
              text: rows.length === 0
                ? `${definition.summary}: no matching sales data for this company.`
                : `${definition.summary}: ${rows.length} row${rows.length === 1 ? "" : "s"}.\n${formatRows(rows)}`,
            },
          ],
          structuredContent: { question, summary: definition.summary, rows },
        };
      } catch (error) {
        return databaseError("answer_business_question", error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized sales designs",
      description:
        "Run a fixed comparison against the imported flat spreadsheet and the normalized tables for the signed-in company. Use customer_cities to explain update anomalies or monthly_revenue to show why list-valued cells make queries fragile. It never accepts or runs SQL from the model.",
      inputSchema: z.object({
        question: comparisonQuestionSchema.describe("The fixed comparison to run"),
      }),
      outputSchema: compareOutput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ question }) => {
      try {
        const comparison = await compareQuestion(identity.orgId, question);
        return {
          content: [
            {
              type: "text",
              text: `${comparison.finding}\n\nFlat spreadsheet:\n${formatRows(comparison.flatRows)}\n\nNormalized tables:\n${formatRows(comparison.normalizedRows)}`,
            },
          ],
          structuredContent: { question, ...comparison },
        };
      } catch (error) {
        return databaseError("compare_designs", error);
      }
    },
  );
}
