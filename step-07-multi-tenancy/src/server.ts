import { McpServer } from "@modelcontextprotocol/server";
import { registerProductionSalesTools } from "./sales/production-tools";
import { registerSalesTools } from "./sales/tools";
import type { Identity } from "./identity";
import { registerCompanyTools } from "./company";

const SERVER_NAME = "learn-mcp-step-07";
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
        "Stockroom's production sales database. Page orders with list_orders, request compact totals with get_sales_summary, and use create_order for validated transactional writes. The schema and fixed report tools remain available. Never invent or ask to run arbitrary SQL, and never ask for a company ID.",
    },
  );

  registerSalesTools(server, identity);
  registerProductionSalesTools(server, identity);
  registerCompanyTools(server, identity);

  return server;
}
