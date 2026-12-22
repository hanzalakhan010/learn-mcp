import { McpServer } from "@modelcontextprotocol/server";
import { registerProductionSalesTools } from "./sales/production-tools";
import { registerSalesTools } from "./sales/tools";
import { registerDraftTools } from "./sales/draft-tools";
import type { Identity } from "./identity";
import { registerCompanyTools } from "./company";
import { registerRetrievalTools } from "./retrieval/tools";
import { registerPlaybookTools } from "./skills/playbook";
import { registerSkillsExtension } from "./skills/source";
import { registerWidgetResources } from "./widget-resources";
import { registerImportTools } from "./imports/tools";
import { registerReportTools } from "./reports/tools";
import { registerReportTasks } from "./reports/tasks";

const SERVER_NAME = "learn-mcp-step-14";
const SERVER_VERSION = "1.0.0";

/**
 * Builds a fresh MCP server for one request.
 *
 * The stateless handler calls this for every request with the verified caller's
 * identity. One Worker isolate serves many concurrent callers, so anything kept
 * at module scope is shared between them. Never lift this server, the skills
 * extension, or the identity out to module scope: put them in the per-request
 * factory.
 */
export function createServer(
  identity: Identity,
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Stockroom's sales server for the signed-in company. Build multi-message orders with add_to_draft, view_draft, and submit_draft. Load the monthly-sales-review and company-playbook skills when preparing reviews or checking company targets and sign-off rules. Never invent or ask to run arbitrary SQL, and never ask for a company or user ID.",
    },
  );

  registerSalesTools(server, identity);
  registerProductionSalesTools(server, identity);
  registerDraftTools(server, identity);
  registerImportTools(server, identity);
  registerReportTools(server, identity);
  registerReportTasks(server, identity);
  registerRetrievalTools(server, identity);
  registerCompanyTools(server, identity);
  registerPlaybookTools(server, identity);
  registerWidgetResources(server);
  registerSkillsExtension(server, identity);

  return server;
}
