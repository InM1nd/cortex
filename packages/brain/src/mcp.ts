import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createConnectionProvider } from "./auth.ts";
import { SupabaseStore } from "./store.ts";
import { callTool, TOOL_DEFINITIONS, type ToolContext } from "./tools.ts";

export const SERVER_INFO = { name: "cortex-brain", version: "0.1.0" };

/** Low-level `Server` on purpose: `tools/list` returns TOOL_DEFINITIONS byte for byte, so the budget test measures what agents pay. */
export function createMcpServer(ctx: ToolContext): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOL_DEFINITIONS }));
  server.setRequestHandler(CallToolRequestSchema, (request) =>
    callTool(ctx, request.params.name, request.params.arguments ?? {}),
  );
  return server;
}

export async function runMcpServer(options: { cwd: string; mirrorDir: string }): Promise<void> {
  const connect = createConnectionProvider();
  const server = createMcpServer({
    ...options,
    store: async () => new SupabaseStore(await connect()),
  });
  await server.connect(new StdioServerTransport());
}
