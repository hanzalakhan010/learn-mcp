import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once per isolate. It holds no request data: every request gets a new
// server from createServer(). Do not export the callable itself as the default
// export, because Wrangler would read a function default export as a
// WorkerEntrypoint class.
const handler = createMcpHandler(() => createServer(notifyNotesChanged));

// A stateless Worker has no long-lived server to call. The handler's notifier
// publishes to clients that currently hold a subscriptions/listen stream on
// this isolate; with none open, the call is a no-op. Clients still see the new
// resource the next time they call resources/list.
function notifyNotesChanged(): void {
  handler.notify.resourcesChanged();
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
