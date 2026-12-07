import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

const SERVER_NAME = "learn-mcp-step-01";
const SERVER_VERSION = "1.0.0";

/**
 * Builds a fresh MCP server for one request.
 *
 * The stateless handler calls this for every request. One Worker isolate serves
 * many concurrent callers, so anything kept at module scope is shared between
 * them. Never lift this server out to module scope: put it in the factory.
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "A small demo server for Stockroom. Use greet to greet someone by name, and get_time to report the current time in an IANA time zone.",
    },
  );

  registerTools(server);

  return server;
}
