import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { withTenantDatabase } from "../db/client";
import { resolveCompanyRouting, resolveTenant } from "../tenant";
import type { TenantContext, TenantEnvelope } from "../tenant";
import { markErrored, markRefused } from "./records";
import { insertAudit, recordAudit } from "../security/audit";
import { runJob } from "../observability/trace";

export type GenerateSalesReportParams = TenantEnvelope & { year: number };

const PAGE_SIZE = 500;
// A generous cap: this just keeps one run from paging forever against a corrupted dataset.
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

/** Idempotent: only a row still awaiting approval is published, so a retried publish never re-publishes or overwrites an already-published report. */
async function publish(
  tenant: TenantContext,
  instanceId: string,
  approvedBy: string,
  requestId: string,
): Promise<void> {
  await withTenantDatabase(tenant, async (client) => {
    const published = await client.query(
      `UPDATE reports SET status = 'published', approved_by = $3, published_at = now(), updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status = 'awaiting_approval'`,
      [tenant.orgId, instanceId, approvedBy],
    );
    // In the same transaction: a published report always has its record.
    if (published.rowCount === 1) {
      await insertAudit(client, tenant.orgId, {
        actor: approvedBy,
        action: "report.publish",
        outcome: "ok",
        requestId,
      });
    }
  });
}

/**
 * A Workflow step with a span and a log line. The work is inside step.do, so a
 * step replayed from its saved result is not logged a second time.
 */
function loggedStep<T extends Rpc.Serializable<T>>(
  step: WorkflowStep,
  envelope: TenantEnvelope,
  name: string,
  config: WorkflowStepConfig,
  work: () => Promise<T>,
): Promise<T> {
  return step.do(name, config, async () => {
    let result!: T;
    await runJob(`report_${name}`, envelope, async () => {
      result = await work();
      // A step that decided not to act says so with { ok: false }.
      return (result as { ok?: boolean } | undefined)?.ok === false ? "refused" : "ok";
    });
    return result;
  }) as Promise<T>;
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, GenerateSalesReportParams> {
  async run(
    event: Readonly<WorkflowEvent<GenerateSalesReportParams>>,
    step: WorkflowStep,
  ): Promise<ReportOutcome> {
    const { orgId, userId, requestId, year } = event.payload;
    const envelope: TenantEnvelope = { orgId, userId, requestId };
    const instanceId = event.instanceId;
    const dbStepConfig: WorkflowStepConfig = {
      retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
      timeout: "2 minutes",
    };

    // Resolved once per run from D1: the company's database routing does not
    // change with membership, and it is needed to record a refusal even when
    // the user who started the report has already been removed.
    // The step has a new name because its result changed shape: a run started by
    // an older version must look this up again, not reuse its saved result.
    const start = await loggedStep(step, envelope, "resolve-company-and-starter", dbStepConfig, async () => {
      const routing = await resolveCompanyRouting(this.env.AUTH_DB, orgId);
      if (!routing) {
        // There is no database to record anything in. Not worth retrying.
        throw new NonRetryableError("This company has no database routing.");
      }
      const starter = await resolveTenant(this.env.AUTH_DB, { sub: userId, org: orgId });
      return { routing, starterIsMember: starter !== null };
    });
    const tenant: TenantContext = { orgId, userId, role: "member", ...start.routing };

    if (!start.starterIsMember) {
      const reason = "The user who started this report is no longer a member of this company.";
      await loggedStep(step, envelope, "mark-refused", dbStepConfig, () => markRefused(tenant, instanceId, reason));
      return { kind: "refused", reason };
    }

    try {
      return await this.buildAndPublish(tenant, instanceId, requestId, year, step, dbStepConfig);
    } catch (error) {
      // A step ran out of retries. Record it, so the status does not stay
      // "running" forever, then let the run itself fail as well.
      await loggedStep(step, envelope, "mark-errored", dbStepConfig, () =>
        markErrored(tenant, instanceId, "The report could not be built. Start it again."),
      );
      throw error;
    }
  }

  private async buildAndPublish(
    tenant: TenantContext,
    instanceId: string,
    requestId: string,
    year: number,
    step: WorkflowStep,
    dbStepConfig: WorkflowStepConfig,
  ): Promise<ReportOutcome> {
    const { orgId, userId } = tenant;
    const envelope: TenantEnvelope = { orgId, userId, requestId };

    let cursor: Cursor = null;
    let allLines: OrderLine[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await loggedStep(step, envelope, `load-orders-page-${page + 1}`, dbStepConfig, () =>
        loadOrdersPage(tenant, year, cursor),
      );
      allLines = allLines.concat(result.lines);
      cursor = result.next;
      if (result.lines.length === 0 || !cursor) break;
    }

    const summary = await loggedStep(step, envelope, "compute-summary", {}, async () => summarize(year, allLines));

    await loggedStep(step, envelope, "save-report", dbStepConfig, () => saveReport(tenant, instanceId, userId, summary));

    let approverId: string;
    try {
      const approval = await step.waitForEvent<{ approverId: string }>("wait-for-approval", {
        type: "approval",
        timeout: "7 days",
      });
      approverId = approval.payload.approverId;
    } catch {
      await loggedStep(step, envelope, "mark-timed-out", dbStepConfig, () =>
        markRefused(tenant, instanceId, "No approval was received within 7 days."),
      );
      return { kind: "refused", reason: "No approval was received within 7 days." };
    }

    // Authority re-checked and publish happen inside a single step so that
    // every retry of a failed publish also re-checks authority, rather than
    // reusing a cached "authority ok" result from a prior step.  The step
    // name changed from the old "recheck-authority"/"publish" pair so that
    // any running instance re-executes this step instead of reusing the stale
    // saved result.
    const publishResult = await loggedStep(step, envelope, "recheck-and-publish", dbStepConfig, async () => {
      const approver = await resolveTenant(this.env.AUTH_DB, { sub: approverId, org: orgId });
      const starter = await resolveTenant(this.env.AUTH_DB, { sub: userId, org: orgId });
      if (!approver || approver.role !== "admin") {
        const reason = "The approver is no longer an admin of this company.";
        await markRefused(tenant, instanceId, reason);
        await recordAudit(tenant, { actor: "service:reports", action: "report.publish", outcome: "refused", requestId });
        return { ok: false as const, reason };
      }
      if (!starter) {
        const reason = "The user who started this report is no longer a member of this company.";
        await markRefused(tenant, instanceId, reason);
        await recordAudit(tenant, { actor: "service:reports", action: "report.publish", outcome: "refused", requestId });
        return { ok: false as const, reason };
      }
      await publish(tenant, instanceId, approverId, requestId);
      return { ok: true as const };
    });

    if (!publishResult.ok) {
      return { kind: "refused", reason: publishResult.reason };
    }
    return { kind: "published", summary };
  }
}
