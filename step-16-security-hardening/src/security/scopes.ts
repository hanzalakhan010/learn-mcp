import { ProtocolError, requireScopes, type ServerContext } from "@modelcontextprotocol/server";

// registerAppTool passes this field on to the SDK, but its type does not list it yet.
declare module "@modelcontextprotocol/ext-apps/server" {
  interface ToolConfig {
    scopeChallenge?: ReturnType<typeof requireScopes>;
  }
}

export const READ_SCOPE = "mcp:read";
export const WRITE_SCOPE = "mcp:write";
export const ADMIN_SCOPE = "mcp:admin";
export const TOOL_SCOPES = [READ_SCOPE, WRITE_SCOPE, ADMIN_SCOPE] as const;

// A scope limits what this connection may do. It says nothing about the person:
// each admin tool still checks the role read from the database for this request.
export const canRead = requireScopes(READ_SCOPE);
export const canWrite = requireScopes(WRITE_SCOPE);
export const canAdmin = requireScopes(ADMIN_SCOPE);

/** For methods that are not tools, which requireScopes does not cover. */
export function assertWriteScope(ctx: ServerContext): void {
  if (ctx.http?.authInfo?.scopes.includes(WRITE_SCOPE)) return;
  throw new ProtocolError(-32600, `Forbidden: this connection was not given the ${WRITE_SCOPE} scope.`);
}
