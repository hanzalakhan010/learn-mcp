import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared.css";
import "./style.css";

type Order = {
  order_id: string;
  ordered_at: string;
  customer_name: string;
  line_count: number;
  total: number;
};

type OrdersResult = { orders: Order[]; nextCursor: string | null };
type OrdersInput = Record<string, unknown> & { cursor?: string };

function isOrdersResult(value: unknown): value is OrdersResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<OrdersResult>;
  return Array.isArray(result.orders) &&
    (typeof result.nextCursor === "string" || result.nextCursor === null);
}

function OrdersTable() {
  const [result, setResult] = useState<OrdersResult | null>(null);
  const [input, setInput] = useState<OrdersInput>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const onAppCreated = useCallback((created: App) => {
    created.ontoolinput = ({ arguments: args }) => {
      if (args && typeof args === "object") setInput(args);
    };
    created.ontoolresult = ({ structuredContent, isError }) => {
      if (isError || !isOrdersResult(structuredContent)) {
        setErrorMessage("Orders could not be displayed. Try the request again.");
        return;
      }
      setErrorMessage(null);
      setResult(structuredContent);
    };
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom orders table", version: "1.0.0" },
    capabilities: {},
    onAppCreated,
  });
  useHostStyles(app, app?.getHostContext());
  useDocumentTheme();

  async function nextPage() {
    if (!app || !result?.nextCursor) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const nextInput = { ...input, cursor: result.nextCursor };
      const response = await app.callServerTool({
        name: "list_orders",
        arguments: nextInput,
      });
      if (response.isError || !isOrdersResult(response.structuredContent)) {
        throw new Error("The server returned an invalid orders page.");
      }
      setInput(nextInput);
      setResult(response.structuredContent);
    } catch (requestError) {
      setErrorMessage(
        requestError instanceof Error ? requestError.message : "The next page could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }

  if (error) return <main className="error" role="alert">Connection failed: {error.message}</main>;
  if (!isConnected || !result) return <main className="muted" role="status">Loading orders…</main>;

  return (
    <main>
      <div className="table-wrap">
        <table>
          <caption>{result.orders.length} orders in this page</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">Lines</th>
              <th scope="col">Total</th>
              <th scope="col">Order ID</th>
            </tr>
          </thead>
          <tbody>
            {result.orders.map((order) => (
              <tr key={order.order_id}>
                <td>{order.ordered_at}</td>
                <td>{order.customer_name}</td>
                <td>{order.line_count}</td>
                <td>{order.total.toFixed(2)}</td>
                <td><code>{order.order_id}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
        {result.orders.length === 0 && <p className="muted">No orders match this request.</p>}
      </div>
      <div className="footer">
        <button type="button" disabled={!result.nextCursor || loading} onClick={nextPage}>
          {loading ? "Loading…" : "Next page"}
        </button>
        {errorMessage && <p className="error" role="alert">{errorMessage}</p>}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
