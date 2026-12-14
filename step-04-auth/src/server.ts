import { McpServer } from "@modelcontextprotocol/server";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";
import type { Identity } from "./identity";

const SERVER_NAME = "learn-mcp-step-04";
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
  onNotesChanged: () => void = () => {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Stockroom's notes server for sales reps. Use list_notes to browse, get_note to read one note by ID, create_note to save a new note, and delete_note only when the user clearly asks to remove a specific note.",
    },
  );

  registerTools(server, identity, onNotesChanged);
  registerResources(server, identity);
  registerPrompts(server);

  return server;
}
