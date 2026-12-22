import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared.css";
import "./style.css";

type ReportStatus = "running" | "awaiting_approval" | "published" | "refused" | "errored" | "cancelled";

type MonthlyTotal = { month: string; orders: number; revenue: number };
type ProductTotal = { productId: string; name: string; quantity: number; revenue: number };
type CustomerTotal = { customerId: string; name: string; orders: number; revenue: number };

type ReportSummary = {
  year: number;
  totalOrders: number;
  totalRevenue: number;
  byMonth: MonthlyTotal[];
  byProduct: ProductTotal[];
  byCustomer: CustomerTotal[];
};

type StartResult = { reportId: string };
type StatusResult = {
  reportId: string;
  status: ReportStatus;
  finished: boolean;
  refusedReason: string | null;
  summary: ReportSummary | null;
};

const POLL_INTERVAL_MS = 4_000;

function isStartResult(value: unknown): value is StartResult {
  return !!value && typeof value === "object" && typeof (value as StartResult).reportId === "string";
}

function isStatusResult(value: unknown): value is StatusResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<StatusResult>;
  return typeof result.reportId === "string" && typeof result.status === "string";
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  running: "Building the report…",
  awaiting_approval: "Waiting for an admin to approve",
  published: "Published",
  refused: "Refused",
  errored: "Failed",
  cancelled: "Cancelled",
};

function TaskStatus() {
  const [reportId, setReportId] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);

  const onAppCreated = useCallback((created: App) => {
    created.ontoolresult = ({ structuredContent, isError }) => {
      if (isError) {
        setErrorMessage("The report tool call failed.");
        return;
      }
      if (isStatusResult(structuredContent)) {
        setStatus(structuredContent);
        setReportId(structuredContent.reportId);
        setErrorMessage(null);
      } else if (isStartResult(structuredContent)) {
        setReportId(structuredContent.reportId);
        setErrorMessage(null);
      }
    };
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom report status", version: "1.0.0" },
    capabilities: {},
    onAppCreated,
  });
  useHostStyles(app, app?.getHostContext());
  useDocumentTheme();

  // Polls get_report_status while a report is still running or awaiting
  // approval, so the widget updates even though nothing new was asked of it.
  useEffect(() => {
    if (!app || !reportId || status?.finished) return;

    let cancelled = false;
    async function poll() {
      try {
        const response = await app!.callServerTool({
          name: "get_report_status",
          arguments: { reportId },
        });
        if (cancelled) return;
        if (!response.isError && isStatusResult(response.structuredContent)) {
          setStatus(response.structuredContent);
          setErrorMessage(null);
        }
      } catch {
        if (!cancelled) setErrorMessage("Could not refresh the report's status.");
      }
    }

    poll();
    pollTimer.current = window.setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (pollTimer.current) window.clearInterval(pollTimer.current);
    };
  }, [app, reportId, status?.finished]);

  if (error) return <main className="error" role="alert">Connection failed: {error.message}</main>;
  if (!isConnected) return <main className="muted" role="status">Connecting…</main>;
  if (!reportId) return <main className="muted" role="status">Waiting for a report to start…</main>;

  const summary = status?.summary;

  return (
    <main>
      <div className="status-row">
        <span className={`badge badge-${status?.status ?? "running"}`}>
          {STATUS_LABEL[status?.status ?? "running"]}
        </span>
        <span className="muted">Report {reportId}</span>
      </div>
      {status?.status === "refused" && status.refusedReason && (
        <p className="error" role="alert">{status.refusedReason}</p>
      )}
      {!status?.finished && <p className="muted" role="status">Checking again every few seconds…</p>}
      {summary && (
        <section>
          <h2>{summary.year}: {summary.totalOrders} orders, {summary.totalRevenue.toFixed(2)} total revenue</h2>
          <table>
            <thead>
              <tr><th>Month</th><th>Orders</th><th>Revenue</th></tr>
            </thead>
            <tbody>
              {summary.byMonth.map((row) => (
                <tr key={row.month}>
                  <td>{row.month}</td>
                  <td>{row.orders}</td>
                  <td>{row.revenue.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Top products</h3>
          <table>
            <thead>
              <tr><th>Product</th><th>Quantity</th><th>Revenue</th></tr>
            </thead>
            <tbody>
              {summary.byProduct.slice(0, 10).map((row) => (
                <tr key={row.productId}>
                  <td>{row.name}</td>
                  <td>{row.quantity}</td>
                  <td>{row.revenue.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {errorMessage && <p className="error" role="alert">{errorMessage}</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
