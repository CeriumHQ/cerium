import { Computer, GUIDE_TOPICS, MAX_STEPS, stepsSummary, type Answer, type Caller } from "@cerium/computer";
import { Orchestrator, UserSettings } from "@cerium/orchestrator";
import { Context, Effect, Layer, Option, Result, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";

import { BusRegistry } from "./registry.ts";
import { callerAgentId, formatSchemaError, toolFailure } from "./shared.ts";

// Computer use for every harness: the `computer_*` tools drive the user's own desktop through
// agent-desktop (`@cerium/computer`). Nothing runs until the user turns computer use on in Settings.
// Looking needs nothing more; acting asks like a command does (`requestApproval`), by the agent's
// access; real mouse and keyboard input needs the user's second switch. Registered on the server
// directly, as the browser tools are, since a screenshot answers with an image.

const OFF =
  "Computer use is off. The user turns it on in Cerium's Settings → Computer use; ask them if the task needs it.";

const NO_PHYSICAL =
  "The user hasn't allowed real mouse and keyboard input. Do it through accessibility actions (physical false)," +
  " or ask them to turn on Mouse and keyboard in Settings → Computer use.";

const Args = Schema.Record(Schema.String, Schema.Unknown);
const Step = Schema.Struct({ command: Schema.NonEmptyString, args: Schema.optionalKey(Args) });

const GuideInput = Schema.Struct({ topic: Schema.optionalKey(Schema.Literals(GUIDE_TOPICS)) });
const ReadInput = Step;
const ActInput = Schema.Struct({
  description: Schema.NonEmptyString,
  steps: Schema.Array(Step).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_STEPS)),
  physical: Schema.optionalKey(Schema.Boolean),
});

const stepProperties = {
  command: { type: "string", minLength: 1, description: "agent-desktop command, e.g. snapshot or click." },
  args: {
    type: "object",
    description:
      "Flags in snake_case without dashes, plus positional arg by name (ref_id, text, combo, app).",
  },
} as const;

const annotations = (title: string, readOnly: boolean, openWorld = true) => ({
  title,
  readOnlyHint: readOnly,
  destructiveHint: !readOnly,
  idempotentHint: readOnly,
  openWorldHint: openWorld,
});

const guideTool = new McpSchema.Tool({
  name: "computer_guide",
  title: "Computer use guide",
  description:
    "Read the guide for inspecting and operating desktop apps with computer_read and computer_act before first use.",
  inputSchema: {
    type: "object",
    properties: {
      topic: {
        type: "string",
        enum: [...GUIDE_TOPICS],
        description: "Optional reference topic to open; omit for the overview.",
      },
    },
  },
  annotations: annotations("Computer use guide", true, false),
});

const readTool = new McpSchema.Tool({
  name: "computer_read",
  title: "Look at the computer",
  description:
    "Run one read-only agent-desktop command: snapshot (accessibility tree with refs), find, get, is, screenshot (returns image), list-apps, list-windows, clipboard-get, wait. See computer_guide.",
  inputSchema: { type: "object", properties: stepProperties, required: ["command"] },
  annotations: annotations("Look at the computer", true),
});

const actTool = new McpSchema.Tool({
  name: "computer_act",
  title: "Use the computer",
  description: `Run 1-${MAX_STEPS} desktop actions in order (click, type, set-value, press, scroll, launch, focus-window, etc.), stopping on first failure. Acts on refs from computer_read's snapshot. See computer_guide.`,
  inputSchema: {
    type: "object",
    properties: {
      description: {
        type: "string",
        minLength: 1,
        description: "Plain-language summary of what these steps do (shown to the user for approval).",
      },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: MAX_STEPS,
        description: `Ordered list of 1-${MAX_STEPS} agent-desktop steps.`,
        items: { type: "object", properties: stepProperties, required: ["command"] },
      },
      physical: {
        type: "boolean",
        description:
          "Use real pointer/keyboard (--headed) only when accessibility actions cannot. Default false.",
      },
    },
    required: ["description", "steps"],
  },
  annotations: annotations("Use the computer", false),
});

const answered = (answer: Answer, hint?: string) =>
  new McpSchema.CallToolResult({
    // A step that failed makes the call one, so the harness and the thread show it as failed.
    ...(answer.ok ? {} : { isError: true }),
    content: [
      { type: "text", text: hint === undefined ? answer.text : `${answer.text}\n\n${hint}` },
      ...(answer.image === undefined
        ? []
        : [
            {
              type: "image" as const,
              data: ((raw) => new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))(
                Buffer.from(answer.image, "base64"),
              ),
              mimeType: "image/png",
            },
          ]),
    ],
  });

/** Registers the computer tools on the bus's MCP server. Requires the BusRegistry, the Orchestrator, UserSettings and the Computer. */
export const ComputerTools = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const registry = yield* BusRegistry;
    const orchestrator = yield* Orchestrator;
    const settings = yield* UserSettings;
    const computer = yield* Computer;

    /** The calling agent, as the computer knows it; nothing when the call isn't from a Cerium agent. */
    const callerOf = Effect.gen(function* () {
      const agentId = yield* callerAgentId(registry);
      if (Option.isNone(agentId)) return Option.none<Caller>();
      const agent = yield* orchestrator.agent(agentId.value).pipe(Effect.option);
      return Option.map(agent, (info): Caller => ({
        threadId: info.threadId,
        agentId: info.id,
        label: `${info.model} · ${info.role}`,
      }));
    });

    const tool = <I>(
      definition: McpSchema.Tool,
      input: Schema.Codec<I, unknown>,
      usage: string,
      handle: (caller: Caller, input: I) => Effect.Effect<McpSchema.CallToolResult>,
    ) =>
      server.addTool({
        tool: definition,
        annotations: Context.empty(),
        handle: (payload) =>
          Effect.gen(function* () {
            const caller = yield* callerOf;
            if (Option.isNone(caller)) return toolFailure("Unknown Cerium agent.");
            if (!(yield* settings.get).computerUse.enabled) return toolFailure(OFF);
            const decoded = yield* Schema.decodeUnknownEffect(input)(payload ?? {}).pipe(Effect.result);
            if (Result.isFailure(decoded)) return toolFailure(formatSchemaError(decoded.failure, usage));
            return yield* handle(caller.value, decoded.success);
          }),
      });

    yield* tool(
      guideTool,
      GuideInput,
      "`topic` is optional: " + GUIDE_TOPICS.join(", ") + ".",
      (_, { topic }) =>
        computer.guide(topic).pipe(
          Effect.map((text) => new McpSchema.CallToolResult({ content: [{ type: "text", text }] })),
          Effect.catch((error) => Effect.succeed(toolFailure(error.message))),
        ),
    );

    yield* tool(
      readTool,
      ReadInput,
      "Give `command` and optional `args`, as computer_guide explains.",
      (caller, step) =>
        computer.read(caller, step).pipe(
          Effect.map((answer) => answered(answer)),
          Effect.catch((error) => Effect.succeed(toolFailure(error.message))),
        ),
    );

    yield* tool(
      actTool,
      ActInput,
      `Give \`description\` and 1 to ${MAX_STEPS} \`steps\` of { command, args }.`,
      (caller, { description, steps, physical = false }) =>
        Effect.gen(function* () {
          const allowed = (yield* settings.get).computerUse;
          if (physical && !allowed.physicalInput) return toolFailure(NO_PHYSICAL);
          const decision = yield* orchestrator
            .requestApproval(caller.agentId, {
              toolName: "computer_act",
              summary: `${physical ? "Use your mouse and keyboard" : "Use your computer"}: ${description}`,
              input: { description, steps: stepsSummary(steps), physical },
            })
            .pipe(Effect.orElseSucceed(() => ({ decision: "deny" as const, message: undefined })));
          if (decision.decision === "deny")
            return toolFailure(decision.message ?? "The user didn't allow this.");
          const answer = yield* computer.act(caller, steps, { physical });
          // agent-desktop refuses a step that needs real input without it; say what decides that here.
          const hint =
            !physical && answer.codes.includes("POLICY_DENIED")
              ? allowed.physicalInput
                ? "A step needs real input: if the task needs it, run that step again with physical true."
                : NO_PHYSICAL
              : undefined;
          return answered(answer, hint);
        }).pipe(Effect.catch((error) => Effect.succeed(toolFailure(error.message)))),
    );
  }),
);
