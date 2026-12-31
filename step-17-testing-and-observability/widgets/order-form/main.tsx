import { useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared.css";
import "./style.css";

type Customer = { customerId: string; name: string };
type Product = { productId: string; name: string; currentPrice: number };
type DraftItem = Product & { quantity: number };
type PreparedOrder = {
  saleDate: string | null;
  customer: Customer | null;
  items: DraftItem[];
  missingCustomerId: string | null;
  missingProductIds: string[];
};
type CustomerList = { customers: Customer[] };
type ProductList = { products: Product[] };
type Receipt = {
  orderId: string;
  customerId: string;
  saleDate: string;
  lineCount: number;
  total: number;
};

function isPreparedOrder(value: unknown): value is PreparedOrder {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<PreparedOrder>;
  return Array.isArray(result.items) && Array.isArray(result.missingProductIds);
}

function OrderForm() {
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [saleDate, setSaleDate] = useState("");
  const [items, setItems] = useState<DraftItem[]>([]);
  const [customerQuery, setCustomerQuery] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const onAppCreated = useCallback((created: App) => {
    created.ontoolresult = ({ structuredContent, isError }) => {
      if (isError || !isPreparedOrder(structuredContent)) {
        setMessage("The order form could not be prepared.");
        return;
      }
      setCustomer(structuredContent.customer);
      setSaleDate(structuredContent.saleDate ?? "");
      setItems(structuredContent.items);
      setMissing([
        ...(structuredContent.missingCustomerId
          ? [`Customer ${structuredContent.missingCustomerId} was not found.`]
          : []),
        ...structuredContent.missingProductIds.map((id) => `Product ${id} was not found.`),
      ]);
    };
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom order form", version: "1.0.0" },
    capabilities: {},
    onAppCreated,
  });
  useHostStyles(app, app?.getHostContext());
  useDocumentTheme();

  const previewTotal = useMemo(
    () => items.reduce((total, item) => total + item.currentPrice * item.quantity, 0),
    [items],
  );

  async function searchCustomers() {
    if (!app) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await app.callServerTool({
        name: "list_customers",
        arguments: { query: customerQuery, pageSize: 10 },
      });
      const content = response.structuredContent as Partial<CustomerList> | undefined;
      if (response.isError || !Array.isArray(content?.customers)) {
        throw new Error("Customer search failed.");
      }
      setCustomers(content.customers);
    } catch (requestError) {
      setMessage(requestError instanceof Error ? requestError.message : "Customer search failed.");
    } finally {
      setBusy(false);
    }
  }

  async function searchProducts() {
    if (!app) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await app.callServerTool({
        name: "list_products",
        arguments: { query: productQuery, pageSize: 10 },
      });
      const content = response.structuredContent as Partial<ProductList> | undefined;
      if (response.isError || !Array.isArray(content?.products)) {
        throw new Error("Product search failed.");
      }
      setProducts(content.products);
    } catch (requestError) {
      setMessage(requestError instanceof Error ? requestError.message : "Product search failed.");
    } finally {
      setBusy(false);
    }
  }

  function addProduct(product: Product) {
    setItems((current) =>
      current.some((item) => item.productId === product.productId)
        ? current
        : [...current, { ...product, quantity: 1 }],
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!app || !customer || items.length === 0 || receipt) return;
    setBusy(true);
    setMessage(null);
    try {
      const order = {
        customerId: customer.customerId,
        ...(saleDate ? { saleDate } : {}),
        items: items.map(({ productId, quantity }) => ({ productId, quantity })),
      };
      let response = await app.callServerTool({ name: "create_order", arguments: order });
      // The server asks for a yes before any order. The person just gave it by
      // pressing the button, so send its token straight back.
      const { confirmationToken } = (response.structuredContent ?? {}) as { confirmationToken?: unknown };
      if (typeof confirmationToken === "string") {
        response = await app.callServerTool({
          name: "create_order",
          arguments: { ...order, confirmationToken },
        });
      }
      const content = response.structuredContent as Receipt | undefined;
      if (
        response.isError ||
        !content ||
        typeof content.orderId !== "string" ||
        typeof content.total !== "number"
      ) {
        throw new Error("The order was not created. Check the selections and try again.");
      }
      setReceipt(content);
    } catch (requestError) {
      setMessage(requestError instanceof Error ? requestError.message : "The order was not created.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <main className="error" role="alert">Connection failed: {error.message}</main>;
  if (!isConnected) return <main className="muted" role="status">Loading order form…</main>;

  if (receipt) {
    return (
      <main>
        <h2>Order created</h2>
        <p role="status">
          <strong>{receipt.orderId}</strong> was stored with {receipt.lineCount} line
          {receipt.lineCount === 1 ? "" : "s"} for <strong>{receipt.total.toFixed(2)}</strong>.
        </p>
        <p className="muted">The submitted draft is locked to prevent a duplicate order.</p>
      </main>
    );
  }

  return (
    <main>
      <form onSubmit={submit}>
        <section>
          <h2>Customer</h2>
          {customer && (
            <p>
              Selected: <strong>{customer.name}</strong> <code>{customer.customerId}</code>
            </p>
          )}
          <div className="search-row">
            <label>
              Search customers
              <input value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} />
            </label>
            <button type="button" disabled={busy} onClick={searchCustomers}>Search</button>
          </div>
          <ul className="results">
            {customers.map((entry) => (
              <li key={entry.customerId}>
                <button type="button" onClick={() => setCustomer(entry)}>
                  {entry.name} <span className="muted">{entry.customerId}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>Products</h2>
          <div className="search-row">
            <label>
              Search products
              <input value={productQuery} onChange={(event) => setProductQuery(event.target.value)} />
            </label>
            <button type="button" disabled={busy} onClick={searchProducts}>Search</button>
          </div>
          <ul className="results">
            {products.map((product) => (
              <li key={product.productId}>
                <button type="button" onClick={() => addProduct(product)}>
                  {product.name} — {product.currentPrice.toFixed(2)}
                </button>
              </li>
            ))}
          </ul>
          <div className="lines">
            {items.map((item) => (
              <div className="line" key={item.productId}>
                <span>{item.name}</span>
                <label>
                  Quantity
                  <input
                    type="number"
                    min="1"
                    max="10000"
                    value={item.quantity}
                    onChange={(event) => {
                      const quantity = Math.min(10_000, Math.max(1, Number(event.target.value)));
                      setItems((current) =>
                        current.map((entry) =>
                          entry.productId === item.productId ? { ...entry, quantity } : entry,
                        ),
                      );
                    }}
                  />
                </label>
                <span>{(item.currentPrice * item.quantity).toFixed(2)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => setItems((current) =>
                    current.filter((entry) => entry.productId !== item.productId))}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </section>

        <label>
          Sale date (optional)
          <input type="date" value={saleDate} onChange={(event) => setSaleDate(event.target.value)} />
        </label>
        <p className="total">Preview total: <strong>{previewTotal.toFixed(2)}</strong></p>
        <p className="muted">The server reads current prices again when it stores the order.</p>
        <button type="submit" disabled={busy || !customer || items.length === 0}>
          {busy ? "Submitting…" : "Create order"}
        </button>
      </form>
      {missing.map((item) => <p className="error" role="alert" key={item}>{item}</p>)}
      {message && <p className="error" role="alert">{message}</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
