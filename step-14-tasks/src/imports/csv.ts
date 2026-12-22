import { z } from "zod";

// Matches ../sales/create-order's isoDateSchema. Duplicated rather than
// imported so this module stays a pure parser with no dependency on the
// database client that create-order.ts pulls in.
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

// Keeps a bulk import small enough to validate and queue inside one tool
// call, and small enough that a handful of queue batches finish quickly.
export const MAX_CSV_BYTES = 256 * 1_024;
export const MAX_IMPORT_ROWS = 500;
export const IMPORT_BATCH_SIZE = 50;

const EXPECTED_HEADER = ["customer_id", "sale_date", "product_id", "quantity"] as const;

const importRowSchema = z.object({
  rowNumber: z.number().int().min(1),
  customerId: z.string().min(1).max(64),
  saleDate: isoDateSchema,
  productId: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(10_000),
});

export type ImportRow = z.infer<typeof importRowSchema>;

/** One CSV data row, either well-formed or rejected with why, by row number. */
export type ParsedRow =
  | { rowNumber: number; ok: true; row: ImportRow }
  | { rowNumber: number; ok: false; error: string };

export type ParsedCsv =
  | { ok: true; rows: ParsedRow[] }
  | { ok: false; error: string };

/** Splits one CSV line on commas. No quoting: a comma in a value isn't supported. */
function splitLine(line: string): string[] {
  return line.split(",").map((cell) => cell.trim());
}

/**
 * Parses CSV order-import text. A problem with the file as a whole (too big,
 * no header, wrong number of columns throughout) rejects the whole file, since
 * that usually means the wrong file was sent. A problem with a single row's
 * values (a bad date, an out-of-range quantity) instead marks only that row
 * failed, so the rest of a mostly-good file still imports; whether its
 * customer_id and product_id actually exist is checked later by the queue
 * consumer, which is the only place that can check against the database.
 *
 * Each row describes one single-product order: a new customer's historical
 * orders usually arrive as one line per order, which is why this step imports
 * one product per row rather than grouping several rows into a multi-line
 * order.
 */
export function parseOrdersCsv(csv: string): ParsedCsv {
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) {
    return { ok: false, error: `The CSV is larger than the ${MAX_CSV_BYTES / 1024} KB limit.` };
  }

  const lines = csv.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { ok: false, error: "The CSV is empty." };
  }

  const header = splitLine(lines[0]!).map((cell) => cell.toLowerCase());
  if (
    header.length !== EXPECTED_HEADER.length ||
    !EXPECTED_HEADER.every((name, index) => header[index] === name)
  ) {
    return {
      ok: false,
      error: `The header must be exactly: ${EXPECTED_HEADER.join(",")}.`,
    };
  }

  const dataLines = lines.slice(1);
  if (dataLines.length === 0) {
    return { ok: false, error: "The CSV has a header but no data rows." };
  }
  if (dataLines.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `The CSV has ${dataLines.length} rows, more than the limit of ${MAX_IMPORT_ROWS}. Split it into smaller files.`,
    };
  }

  const rows: ParsedRow[] = [];
  for (const [index, line] of dataLines.entries()) {
    const rowNumber = index + 1;
    const cells = splitLine(line);
    if (cells.length !== EXPECTED_HEADER.length) {
      // A column-count mismatch usually means a stray comma or the wrong
      // file entirely, not one bad value, so this rejects the whole file.
      return {
        ok: false,
        error: `Row ${rowNumber} has ${cells.length} columns, expected ${EXPECTED_HEADER.length}.`,
      };
    }
    const [customerId, saleDate, productId, quantityText] = cells;
    const quantity = Number(quantityText);
    const parsed = importRowSchema.safeParse({
      rowNumber,
      customerId,
      saleDate,
      productId,
      quantity,
    });
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      rows.push({ rowNumber, ok: false, error: firstIssue?.message ?? "This row's data is invalid." });
      continue;
    }
    rows.push({ rowNumber, ok: true, row: parsed.data });
  }

  return { ok: true, rows };
}

/** Splits validated rows into fixed-size batches for the queue. */
export function batchRows<T>(rows: T[], batchSize = IMPORT_BATCH_SIZE): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += batchSize) {
    batches.push(rows.slice(i, i + batchSize));
  }
  return batches;
}
