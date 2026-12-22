import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { withTenantDatabase } from "../db/client";
import { resolveTenant } from "../tenant";
import type { TenantContext, TenantEnvelope } from "../tenant";

export type GenerateSalesReportParams = TenantEnvelope & { year: number };

const PAGE_SIZE = 500;
// A generous cap, not the "over a year" confirmation step 14 adds for Tasks:
// this just keeps one run from paging forever against a corrupted dataset.
const MAX_PAGES = 100;

type OrderLine = {
  orderId: string;
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  orderedAt: string;
  quantity: number;
  revenue: number;
};

type Cursor = { orderedAt: string; orderId: string; lineNo: number } | null;

type MonthlyTotal = { month: string; orders: number; revenue: number };
type ProductTotal = { productId: string; name: string; quantity: number; revenue: number };
type CustomerTotal = { customerId: string; name: string; orders: number; revenue: number };

export type ReportSummary = {
  year: number;
  totalOrders: number;
  totalRevenue: number;
  byMonth: MonthlyTotal[];
  byProduct: ProductTotal[];
  byCustomer: CustomerTotal[];
};

export type ReportOutcome =
  | { kind: "published"; summary: ReportSummary }
  | { kind: "refused"; reason: string };

/** One page of order lines for the year, with a cursor to resume from. Safe to retry: it only reads. */
async function loadOrdersPage(
  tenant: TenantContext,
  year: number,
  cursor: Cursor,
): Promise<{ lines: OrderLine[]; next: Cursor }> {
  return withTenantDatabase(tenant, async (client) => {
    const result = await client.query<{
      order_id: string;
      line_no: number;
      customer_id: string;
      customer_name: string;
      product_id: string;
      product_name: string;
      ordered_at: string;
      quantity: number;
      revenue: number;
    }>(
      `SELECT o.order_id, oi.line_no, o.customer_id, c.name AS customer_name,
              oi.product_id, p.name AS product_name,
              to_char(o.ordered_at, 'YYYY-MM-DD') AS ordered_at,
              oi.quantity,
              round(oi.quantity * oi.unit_price, 2)::double precision AS revenue
       FROM orders o
       JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       JOIN products p ON p.org_id = o.org_id AND p.product_id = oi.product_id
       WHERE o.org_id = $1
         AND o.ordered_at >= make_date($2::int, 1, 1)
         AND o.ordered_at < make_date($2::int + 1, 1, 1)
         AND (
           $3::date IS NULL
           OR (o.ordered_at, o.order_id, oi.line_no) > ($3::date, $4::text, $5::int)
         )
       ORDER BY o.ordered_at, o.order_id, oi.line_no
       LIMIT $6`,
      [tenant.orgId, year, cursor?.orderedAt ?? null, cursor?.orderId ?? null, cursor?.lineNo ?? null, PAGE_SIZE],
    );
    const lines: OrderLine[] = result.rows.map((row) => ({
      orderId: row.order_id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      productId: row.product_id,
      productName: row.product_name,
      orderedAt: row.ordered_at,
      quantity: row.quantity,
      revenue: row.revenue,
    }));
    const last = result.rows.at(-1);
    const next: Cursor = last
      ? { orderedAt: last.ordered_at, orderId: last.order_id, lineNo: last.line_no }
      : null;
    return { lines, next: result.rows.length === PAGE_SIZE ? next : null };
  });
}

/** Pure aggregation over every line already loaded: safe to recompute, and never touches the database. */
function summarize(year: number, lines: OrderLine[]): ReportSummary {
  let totalRevenue = 0;
  const allOrderIds = new Set<string>();
  const byMonth = new Map<string, MonthlyTotal & { seenOrders: Set<string> }>();
  const byProduct = new Map<string, ProductTotal>();
  const byCustomer = new Map<string, CustomerTotal & { seenOrders: Set<string> }>();

  for (const line of lines) {
    allOrderIds.add(line.orderId);
    totalRevenue += line.revenue;

    const month = line.orderedAt.slice(0, 7);
    const monthTotal = byMonth.get(month) ?? { month, orders: 0, revenue: 0, seenOrders: new Set() };
    monthTotal.revenue = Math.round((monthTotal.revenue + line.revenue) * 100) / 100;
    if (!monthTotal.seenOrders.has(line.orderId)) {
      monthTotal.seenOrders.add(line.orderId);
      monthTotal.orders += 1;
    }
    byMonth.set(month, monthTotal);

    const productTotal = byProduct.get(line.productId) ??
      { productId: line.productId, name: line.productName, quantity: 0, revenue: 0 };
    productTotal.quantity += line.quantity;
    productTotal.revenue = Math.round((productTotal.revenue + line.revenue) * 100) / 100;
    byProduct.set(line.productId, productTotal);

    const customerTotal = byCustomer.get(line.customerId) ??
      { customerId: line.customerId, name: line.customerName, orders: 0, revenue: 0, seenOrders: new Set() };
    customerTotal.revenue = Math.round((customerTotal.revenue + line.revenue) * 100) / 100;
    if (!customerTotal.seenOrders.has(line.orderId)) {
      customerTotal.seenOrders.add(line.orderId);
      customerTotal.orders += 1;
    }
    byCustomer.set(line.customerId, customerTotal);
  }

  return {
    year,
    totalOrders: allOrderIds.size,
    totalRevenue: Math.round(totalRevenue * 100) / 100,
    byMonth: [...byMonth.values()]
      .map(({ seenOrders: _seenOrders, ...rest }) => rest)
      .sort((a, b) => a.month.localeCompare(b.month)),
    byProduct: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue),
    byCustomer: [...byCustomer.values()]
      .map(({ seenOrders: _seenOrders, ...rest }) => rest)
      .sort((a, b) => b.revenue - a.revenue),
  };
}

/** Idempotent: upserts by the Workflow's own instance ID, so a retried save never creates a duplicate report. */
export async function saveReport(
  tenant: TenantContext,
  instanceId: string,
  userId: string,
  summary: ReportSummary,
): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `INSERT INTO reports (org_id, id, user_id, year, status, summary)
       VALUES ($1, $2, $3, $4, 'awaiting_approval', $5::jsonb)
       ON CONFLICT (org_id, id) DO UPDATE SET
         summary = EXCLUDED.summary,
         status = CASE WHEN reports.status = 'running' THEN 'awaiting_approval' ELSE reports.status END,
         updated_at = now()`,
      [tenant.orgId, instanceId, userId, summary.year, JSON.stringify(summary)],
    ),
  );
}

async function markRefused(tenant: TenantContext, instanceId: string, reason: string): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE reports SET status = 'refused', refused_reason = $3, updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status <> 'published'`,
      [tenant.orgId, instanceId, reason],
    ),
  );
}

/** Idempotent: only a row still awaiting approval is published, so a retried publish never re-publishes or overwrites an already-published report. */
async function publish(tenant: TenantContext, instanceId: string, approvedBy: string): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE reports SET status = 'published', approved_by = $3, published_at = now(), updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status = 'awaiting_approval'`,
      [tenant.orgId, instanceId, approvedBy],
    ),
  );
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, GenerateSalesReportParams> {
  async run(
    event: Readonly<WorkflowEvent<GenerateSalesReportParams>>,
    step: WorkflowStep,
  ): Promise<ReportOutcome> {
    const { orgId, userId, year } = event.payload;
    const instanceId = event.instanceId;
    const dbStepConfig: WorkflowStepConfig = {
      retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
      timeout: "2 minutes",
    };

    // Resolved once per run from D1, not reused across retries of this same
    // step: the company's database routing (shared or enterprise) does not
    // change with membership, so reading it once here is safe for every
    // later DB step, even though membership itself is re-checked before
    // publishing.
    const routing = await step.do("resolve-company-routing", dbStepConfig, async () => {
      const tenant = await resolveTenant(this.env.AUTH_DB, { sub: userId, org: orgId });
      if (!tenant) {
        // The company or the starting user's membership is already gone;
        // there is nothing to build a report for. Not worth retrying.
        throw new NonRetryableError(
          "The user who started this report is not a member of this company.",
        );
      }
      return { tier: tenant.tier, databaseBinding: tenant.databaseBinding };
    });
    const tenant: TenantContext = { orgId, userId, role: "member", ...routing };

    let cursor: Cursor = null;
    let allLines: OrderLine[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await step.do(`load-orders-page-${page + 1}`, dbStepConfig, () =>
        loadOrdersPage(tenant, year, cursor),
      );
      allLines = allLines.concat(result.lines);
      cursor = result.next;
      if (result.lines.length === 0 || !cursor) break;
    }

    const summary = await step.do("compute-summary", async () => summarize(year, allLines));

    await step.do("save-report", dbStepConfig, () => saveReport(tenant, instanceId, userId, summary));

    let approverId: string;
    try {
      const approval = await step.waitForEvent<{ approverId: string }>("wait-for-approval", {
        type: "approval",
        timeout: "7 days",
      });
      approverId = approval.payload.approverId;
    } catch {
      await step.do("mark-timed-out", dbStepConfig, () =>
        markRefused(tenant, instanceId, "No approval was received within 7 days."),
      );
      return { kind: "refused", reason: "No approval was received within 7 days." };
    }

    // Re-checked right before publishing, not trusted from when the report
    // was started or approved: both the approver and the original starter
    // may have lost their standing while this run was waiting.
    const authority = await step.do("recheck-authority", dbStepConfig, async () => {
      const approver = await resolveTenant(this.env.AUTH_DB, { sub: approverId, org: orgId });
      const starter = await resolveTenant(this.env.AUTH_DB, { sub: userId, org: orgId });
      if (!approver || approver.role !== "admin") {
        return { ok: false as const, reason: "The approver is no longer an admin of this company." };
      }
      if (!starter) {
        return { ok: false as const, reason: "The user who started this report is no longer a member of this company." };
      }
      return { ok: true as const };
    });

    if (!authority.ok) {
      await step.do("mark-refused", dbStepConfig, () => markRefused(tenant, instanceId, authority.reason));
      return { kind: "refused", reason: authority.reason };
    }

    await step.do("publish", dbStepConfig, () => publish(tenant, instanceId, approverId));
    return { kind: "published", summary };
  }
}
