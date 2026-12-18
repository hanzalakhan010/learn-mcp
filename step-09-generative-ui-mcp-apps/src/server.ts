import { McpServer } from "@modelcontextprotocol/server";
import { registerProductionSalesTools } from "./sales/production-tools";
import { registerSalesTools } from "./sales/tools";
import type { Identity } from "./identity";
import { registerCompanyTools } from "./company";
import { registerRetrievalTools } from "./retrieval/tools";
import { registerWidgetResources } from "./widget-resources";

const SERVER_NAME = "learn-mcp-step-09";
const SERVER_VERSION = "1.0.0";

/**
 * Builds a fresh MCP server for one request.
 *
 * The stateless handler calls this for every request with the verified caller's
 * identity. One Worker isolate serves many concurrent callers, so anything kept
 * at module scope is shared between them. Never lift this server or the
 * identity out to module scope: put them in the per-request factory.
 */
export function createServer(
  identity: Identity,
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Stockroom's production sales database. Use list_orders when the user wants an orders table and get_sales_summary when the user wants a sales chart. Use prepare_order to open the order form; do not bypass the form to create an order. Search company policies with search_sales_policy and cite its document and line; when it abstains, say the policies do not cover the question. Use find_products for natural-language catalog needs. Never invent or ask to run arbitrary SQL, and never ask for a company ID.",
    },
  );

  registerSalesTools(server, identity);
  registerProductionSalesTools(server, identity);
  registerRetrievalTools(server, identity);
  registerCompanyTools(server, identity);
  registerWidgetResources(server);

  return server;
}
