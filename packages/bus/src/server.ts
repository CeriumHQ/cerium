import { NodeHttpServer } from "@effect/platform-node";
import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter } from "effect/http";
import { createServer } from "node:http";

import { BrowserTools } from "./browser.ts";
import { ComputerTools } from "./computer.ts";
import { ArtifactPreviewTool } from "./preview.ts";
import { BUS_PATH, BUS_SERVER_NAME, BusRegistry } from "./registry.ts";
import {
  BusToolkit,
  BusToolkitHandlers,
  ChatChildToolkit,
  ChatToolkit,
  ChildToolkit,
  NoProjectLeadToolkit,
} from "./tools.ts";

/**
 * The subprotocol a route answers its request's WebSocket upgrade with, by the request, when the
 * client offered it; otherwise the first the client offered, as `ws` does on its own.
 */
export const upgradeProtocol = new WeakMap<object, string>();

/** Loopback only, on a free port: the bus is reachable from this machine's harness processes alone. */
export const BusHttpServer = NodeHttpServer.layer(createServer, {
  host: "127.0.0.1",
  port: 0,
  websocket: {
    handleProtocols: (protocols, request) => {
      const chosen = upgradeProtocol.get(request);
      if (chosen !== undefined && protocols.has(chosen)) return chosen;
      const [first] = protocols;
      return first ?? false;
    },
  },
});

const PROTOCOLS = [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26] as const;

/** What every session's MCP client is told the server is for, at initialize. */
const WORK_INSTRUCTIONS =
  "Cerium tools for workspace state, agent coordination, project runs, browser checks, computer use, and artifacts.";

const GENERAL_INSTRUCTIONS =
  "Cerium tools for workspace-wide projects, threads, tasks, GitHub PRs and issues, delegation, browser checks, computer use, and artifacts.";

const CHILD_INSTRUCTIONS =
  "Cerium tools for workspace inspection, project runs, pushing commits, advisor/user questions, browser checks, computer use, and artifacts.";

const CHAT_CHILD_INSTRUCTIONS =
  "Cerium tools for advisor/user questions, browser checks, computer use, and artifacts.";

const mcpHttp = (path: `/${string}`, instructions: string) =>
  McpServer.layerHttp({
    name: BUS_SERVER_NAME,
    version: "0.0.0",
    instructions,
    path,
    // Newest first; older harness MCP clients negotiate down.
    protocols: PROTOCOLS,
  });

/**
 * The MCP endpoint's routes, for serving alongside other routes. Requires the Orchestrator,
 * BusRegistry, BrowserHost, PushHost, UserSettings and Computer.
 */
const LeadRoutes = Layer.mergeAll(
  McpServer.toolkit(BusToolkit),
  ArtifactPreviewTool,
  BrowserTools,
  ComputerTools,
).pipe(Layer.provide(BusToolkitHandlers), Layer.provideMerge(mcpHttp(BUS_PATH, WORK_INSTRUCTIONS)));

const NoProjectLeadRoutes = Layer.mergeAll(
  McpServer.toolkit(NoProjectLeadToolkit),
  Layer.fresh(ArtifactPreviewTool),
  Layer.fresh(BrowserTools),
  Layer.fresh(ComputerTools),
).pipe(
  Layer.provide(BusToolkitHandlers),
  Layer.provideMerge(mcpHttp(`${BUS_PATH}/general`, GENERAL_INSTRUCTIONS)),
  Layer.fresh,
);

const ChatLeadRoutes = Layer.mergeAll(
  McpServer.toolkit(ChatToolkit),
  Layer.fresh(ArtifactPreviewTool),
  Layer.fresh(BrowserTools),
  Layer.fresh(ComputerTools),
).pipe(
  Layer.provide(BusToolkitHandlers),
  Layer.provideMerge(mcpHttp(`${BUS_PATH}/chat`, GENERAL_INSTRUCTIONS)),
  Layer.fresh,
);

const ChildRoutes = Layer.mergeAll(
  McpServer.toolkit(ChildToolkit),
  Layer.fresh(ArtifactPreviewTool),
  Layer.fresh(BrowserTools),
  Layer.fresh(ComputerTools),
).pipe(
  Layer.provide(BusToolkitHandlers),
  Layer.provideMerge(mcpHttp(`${BUS_PATH}/child`, CHILD_INSTRUCTIONS)),
  Layer.fresh,
);

const ChatChildRoutes = Layer.mergeAll(
  McpServer.toolkit(ChatChildToolkit),
  Layer.fresh(ArtifactPreviewTool),
  Layer.fresh(BrowserTools),
  Layer.fresh(ComputerTools),
).pipe(
  Layer.provide(BusToolkitHandlers),
  Layer.provideMerge(mcpHttp(`${BUS_PATH}/chat-child`, CHAT_CHILD_INSTRUCTIONS)),
  Layer.fresh,
);

export const BusRoutes = Layer.mergeAll(
  LeadRoutes,
  NoProjectLeadRoutes,
  ChatLeadRoutes,
  ChildRoutes,
  ChatChildRoutes,
);

/** The MCP endpoint served on its own, on `BusHttpServer`. */
export const BusServer = HttpRouter.serve(BusRoutes, { disableListenLog: true, disableLogger: true });

/** Registry plus the orchestrator-facing endpoint, both bound to the bus's HTTP server. */
export const BusRegistryLive = BusRegistry.endpoint.pipe(Layer.provideMerge(BusRegistry.layer));
