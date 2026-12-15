import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "./sales/tools";
import type { Identity } from "./identity";

const SERVER_NAME = "learn-mcp-step-05";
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
        "Stockroom's read-only sales database. Use describe_schema to explain the normalized design, answer_business_question for one of the ten supported reports, and compare_designs to show why the old spreadsheet caused anomalies. Never invent or ask to run arbitrary SQL.",
    },
  );

  registerSalesTools(server, identity);

  return server;
}
