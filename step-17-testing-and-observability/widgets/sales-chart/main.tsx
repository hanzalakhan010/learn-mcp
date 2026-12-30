import { useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared.css";
import "./style.css";

type Dimension = "month" | "product" | "customer";
type SummaryRow = Record<string, string | number | boolean | null>;
type SummaryResult = { dimension: Dimension; rows: SummaryRow[] };

function isSummaryResult(value: unknown): value is SummaryResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<SummaryResult>;
  return ["month", "product", "customer"].includes(result.dimension ?? "") &&
    Array.isArray(result.rows);
}

function SalesChart() {
  const [result, setResult] = useState<SummaryResult | null>(null);
  const [limit, setLimit] = useState(12);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onAppCreated = useCallback((created: App) => {
    created.ontoolinput = ({ arguments: args }) => {
      if (typeof args?.limit === "number") setLimit(args.limit);
    };
    created.ontoolresult = ({ structuredContent, isError }) => {
      if (isError || !isSummaryResult(structuredContent)) {
        setErrorMessage("The sales summary could not be displayed.");
        return;
      }
      setResult(structuredContent);
      setErrorMessage(null);
    };
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom sales chart", version: "1.0.0" },
    capabilities: {},
    onAppCreated,
  });
  useHostStyles(app, app?.getHostContext());
  useDocumentTheme();

  const rows = useMemo(() => {
    if (!result) return [];
    const ordered = result.dimension === "month" ? [...result.rows].reverse() : result.rows;
    return ordered.flatMap((row) =>
      typeof row.label === "string" && typeof row.revenue === "number"
        ? [{ label: row.label, revenue: row.revenue }]
        : [],
    );
  }, [result]);

  async function load(dimension: Dimension, nextLimit: number) {
    if (!app) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await app.callServerTool({
        name: "get_sales_summary",
        arguments: { dimension, limit: nextLimit },
      });
      if (response.isError || !isSummaryResult(response.structuredContent)) {
        throw new Error("The server returned an invalid sales summary.");
      }
      setResult(response.structuredContent);
    } catch (requestError) {
      setErrorMessage(
        requestError instanceof Error ? requestError.message : "The chart could not be updated.",
      );
    } finally {
      setLoading(false);
    }
  }

  if (error) return <main className="error" role="alert">Connection failed: {error.message}</main>;
  if (!isConnected || !result) return <main className="muted" role="status">Loading sales chart…</main>;

  const max = Math.max(...rows.map((row) => row.revenue), 1);
  const chartWidth = Math.max(480, rows.length * 72);
  const chartHeight = 260;
  const plotHeight = 190;
  const barWidth = Math.min(42, chartWidth / Math.max(rows.length, 1) - 16);

  return (
    <main>
      <div className="toolbar">
        <label>
          Group by
          <select
            value={result.dimension}
            disabled={loading}
            onChange={(event) => load(event.target.value as Dimension, limit)}
          >
            <option value="month">Month</option>
            <option value="product">Product</option>
            <option value="customer">Customer</option>
          </select>
        </label>
        <label>
          Results
          <input
            type="number"
            min="1"
            max="50"
            value={limit}
            disabled={loading}
            onChange={(event) => setLimit(Number(event.target.value))}
            onBlur={() => load(result.dimension, Math.min(50, Math.max(1, limit)))}
          />
        </label>
        {loading && <span className="muted" role="status">Updating…</span>}
      </div>
      {rows.length === 0 ? (
        <p className="muted">No sales match this view.</p>
      ) : (
        <div className="chart-scroll">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            role="img"
            aria-label={`Revenue grouped by ${result.dimension}`}
          >
            {rows.map((row, index) => {
              const height = (row.revenue / max) * plotHeight;
              const x = index * (chartWidth / rows.length) + (chartWidth / rows.length - barWidth) / 2;
              const y = plotHeight - height + 24;
              return (
                <g key={`${row.label}-${index}`}>
                  <title>{`${row.label}: ${row.revenue.toFixed(2)}`}</title>
                  <rect x={x} y={y} width={barWidth} height={height} rx="4" />
                  <text x={x + barWidth / 2} y={Math.max(16, y - 5)} textAnchor="middle">
                    {row.revenue.toFixed(0)}
                  </text>
                  <text x={x + barWidth / 2} y={236} textAnchor="middle" className="axis-label">
                    {row.label.length > 12 ? `${row.label.slice(0, 11)}…` : row.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
      {errorMessage && <p className="error" role="alert">{errorMessage}</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
