import { ARTIFACT_COLUMN_WIDTH } from "@cerium/artifacts";
import { previewArtifact } from "@cerium/artifacts/preview";
import { ReviewLedger } from "@cerium/browser";
import { Orchestrator } from "@cerium/orchestrator";
import { Context, Effect, Layer, Option, Result, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { createHash } from "node:crypto";

import { BusRegistry } from "./registry.ts";
import { callerAgentId, formatSchemaError, toolFailure } from "./shared.ts";

// `artifact_preview`: an agent's artifact rendered as the conversation will draw it, returned as an
// image. Registered on the server directly, since a toolkit's tools answer with JSON text only.

const NAME = "artifact_preview";
const MAX_HTML_CHARS = 1_000_000;

const Input = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  defect: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.String),
  html: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_HTML_CHARS)),
  width: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 280, maximum: 1600 }))),
  mode: Schema.optionalKey(Schema.Literals(["dark", "light"])),
});

const tool = new McpSchema.Tool({
  name: NAME,
  title: "Preview artifact",
  description:
    "Render an HTML artifact in Cerium's theme and return a screenshot, frame height, and console output. Use to verify before replying; see `artifact_guide`.",
  inputSchema: {
    type: "object",
    properties: {
      html: {
        type: "string",
        minLength: 1,
        maxLength: MAX_HTML_CHARS,
        description: "Full artifact HTML exactly as it will appear in the ```artifact block.",
      },
      width: {
        type: "integer",
        minimum: 280,
        maximum: 1600,
        description: `Viewport width in CSS px (280-1600, default ${ARTIFACT_COLUMN_WIDTH}; ~380 checks mobile).`,
      },
      mode: {
        type: "string",
        enum: ["dark", "light"],
        description: "Theme mode (default dark).",
      },
      state: { type: "string", description: "Artifact/state label; keep stable across fixes." },
      defect: { type: "string", description: "Unresolved defect (required after 2 reviews)." },
      fix: { type: "string", description: "Fix being verified (required after 2 reviews)." },
    },
    required: ["html"],
  },
  annotations: {
    title: "Preview artifact",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
});

const USAGE = "Give `html` (non-empty string), and optionally `width` (280-1600) and `mode` (dark/light).";

/** Registers `artifact_preview` on the bus's MCP server. Requires the BusRegistry and the Orchestrator. */
export const ArtifactPreviewTool = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const registry = yield* BusRegistry;
    const reviews = new Map<string, ReviewLedger>();
    let captures = 0;
    const orchestrator = yield* Orchestrator;
    yield* server.addTool({
      tool,
      annotations: Context.empty(),
      handle: (payload) =>
        Effect.gen(function* () {
          // Only agents Cerium started get a browser on this machine.
          const agentId = yield* callerAgentId(registry);
          if (Option.isNone(agentId)) return toolFailure("Unknown Cerium agent.");
          // Data files are embedded only from the caller's thread's folder, as in the conversation.
          const folder = yield* orchestrator.agent(agentId.value).pipe(
            Effect.flatMap(({ threadId }) =>
              orchestrator.listThreads.pipe(
                Effect.map((threads) => threads.find((thread) => thread.id === threadId)?.cwd),
              ),
            ),
            Effect.orElseSucceed(() => undefined),
          );
          const decoded = yield* Schema.decodeUnknownEffect(Input)(payload ?? {}).pipe(Effect.result);
          if (Result.isFailure(decoded)) {
            return toolFailure(formatSchemaError(decoded.failure, USAGE));
          }
          const { html, width = ARTIFACT_COLUMN_WIDTH, mode = "dark" } = decoded.success;
          const ledger = reviews.get(agentId.value) ?? new ReviewLedger();
          reviews.delete(agentId.value);
          reviews.set(agentId.value, ledger);
          if (reviews.size > 256) reviews.delete(reviews.keys().next().value!);
          const key = JSON.stringify([width, mode, decoded.success.state ?? "artifact"]);
          const issue = ledger.check(key, decoded.success);
          if (issue) return toolFailure(issue);
          const preview = yield* Effect.tryPromise(() => previewArtifact({ html, width, mode, folder })).pipe(
            Effect.result,
          );
          if (preview._tag === "Failure") {
            const cause = preview.failure.cause;
            return toolFailure(
              `The preview failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            );
          }
          const { png, contentHeight, growsWithFrame, console } = preview.success;
          const capture = ledger.record(
            key,
            createHash("sha256").update(png).digest("hex"),
            `artifact-${++captures}`,
            decoded.success,
          );
          const summary = [
            `Rendered at ${width}px in ${mode} mode; the frame takes ${contentHeight}px.`,
            ...(growsWithFrame
              ? [
                  "The page grew when its frame did: a height in vh units or height: 100% on html/body never settles. Let content set the height.",
                ]
              : []),
            console.length === 0
              ? "Console: nothing."
              : `Console:\n${console
                  .slice(-20)
                  .map((entry) => `[${entry.level}] ${entry.text}`)
                  .join("\n")}`,
          ].join("\n");
          return new McpSchema.CallToolResult({
            content: [
              { type: "text", text: summary },
              ...(capture.changed
                ? [{ type: "image" as const, data: png, mimeType: "image/png" }]
                : [{ type: "text" as const, text: `Unchanged; reuse ${capture.capture}. No image sent.` }]),
            ],
          });
        }),
    });
  }),
);
