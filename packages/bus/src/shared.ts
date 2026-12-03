import { OrchestratorError } from "@cerium/orchestrator";
import type { AgentId } from "@cerium/protocol";
import { Effect, Option, Schema } from "effect";
import { McpSchema, Tool } from "effect/ai";
import { HttpServerRequest } from "effect/http";

import { BusRegistry } from "./registry.ts";

const BEARER = /^Bearer\s+(.+)$/i;

/** Resolves the authenticated Cerium agent from the current HTTP request's bearer token. */
export const callerAgentId = (registry: BusRegistry["Service"]): Effect.Effect<Option.Option<AgentId>> =>
  Effect.gen(function* () {
    const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
    const token = Option.flatMap(request, (http) =>
      Option.fromNullishOr(BEARER.exec(http.headers["authorization"] ?? "")?.[1]),
    );
    return Option.flatMap(token, (value) => registry.agentFor(value));
  });

/** Requires a valid Cerium agent bearer token, failing with `notAllowed` otherwise. */
export const requireCaller = (registry: BusRegistry["Service"]): Effect.Effect<AgentId, OrchestratorError> =>
  callerAgentId(registry).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new OrchestratorError({ reason: "notAllowed", message: "Unknown Cerium agent." })),
        onSome: Effect.succeed,
      }),
    ),
  );

/** Returns an MCP tool error result with plain text. */
export const toolFailure = (message: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text: message }] });

/** Formats an Effect Schema decode failure into a concise, actionable message for a model. */
export const formatSchemaError = (error: Schema.SchemaError, usage?: string): string => {
  const detail = error.message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 6)
    .join("; ");
  if (detail === "") return usage ?? "Invalid tool arguments.";
  return usage ? `Invalid arguments: ${detail}. ${usage}` : `Invalid arguments: ${detail}`;
};

export interface ToolHints {
  readonly title: string;
  readonly readOnly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
}

/**
 * Attaches accurate MCP tool annotations (`title`, `readOnlyHint`, `destructiveHint`,
 * `idempotentHint`, `openWorldHint`) so harnesses and clients don't fall back to destructive defaults.
 */
export const annotateTool = <T extends Tool.Any>(tool: T, hints: ToolHints): T => {
  const readOnly = hints.readOnly ?? false;
  const destructive = hints.destructive ?? false;
  const idempotent = hints.idempotent ?? readOnly;
  const openWorld = hints.openWorld ?? false;
  return tool
    .annotate(Tool.Title, hints.title)
    .annotate(Tool.Readonly, readOnly)
    .annotate(Tool.Destructive, destructive)
    .annotate(Tool.Idempotent, idempotent)
    .annotate(Tool.OpenWorld, openWorld) as T;
};
