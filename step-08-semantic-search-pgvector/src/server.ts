import { McpServer } from "@modelcontextprotocol/server";
import { registerProductionSalesTools } from "./sales/production-tools";
import { registerSalesTools } from "./sales/tools";
import type { Identity } from "./identity";
import { registerCompanyTools } from "./company";
import { registerRetrievalTools } from "./retrieval/tools";

const SERVER_NAME = "learn-mcp-step-08";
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
        "Stockroom's production sales database. Search company policies with search_sales_policy and cite its document and line; when it abstains, say the policies do not cover the question. Use find_products for natural-language catalog needs. Page orders with list_orders, request compact totals with get_sales_summary, and use create_order for validated transactional writes. Never invent or ask to run arbitrary SQL, and never ask for a company ID.",
    },
  );

  registerSalesTools(server, identity);
  registerProductionSalesTools(server, identity);
  registerRetrievalTools(server, identity);
  registerCompanyTools(server, identity);

  return server;
}
