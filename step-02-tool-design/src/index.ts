import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once per isolate. It holds no request data: every request gets a new
// server from createServer(). Do not export the callable itself as the default
// export, because Wrangler would read a function default export as a
// WorkerEntrypoint class.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
