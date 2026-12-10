import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

const SERVER_NAME = "learn-mcp-step-02";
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
        "Stockroom's notes server for sales reps. Use list_notes to browse, get_note to read one note by ID, create_note to save a new note, and delete_note only when the user clearly asks to remove a specific note.",
    },
  );

  registerTools(server);

  return server;
}
