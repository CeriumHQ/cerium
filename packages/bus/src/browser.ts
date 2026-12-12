import { Orchestrator } from "@cerium/orchestrator";
import type { ThreadId } from "@cerium/protocol";
import {
  BrowserStep,
  BrowserTarget,
  type BrowserCall,
  type BrowserCommand,
  type BrowserOutcome,
} from "@cerium/rpc";
import { Context, Deferred, Effect, Layer, Option, Queue, Result, Schema, Stream, type Cause } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { randomUUID } from "node:crypto";

import { BusRegistry } from "./registry.ts";
import { callerAgentId, formatSchemaError, toolFailure } from "./shared.ts";

// The browser a thread's agents share with its user, who watches it in the Preview pane. The page
// lives in the desktop shell, which hosts it over its own connection (`HostBrowser` in @cerium/rpc).
// Without a shell here, the tools say so. Registered
// on the server directly, as `artifact_preview` is, since a screenshot answers with an image.

/** Told to an agent whose thread has no browser to drive. */
export const BROWSER_UNAVAILABLE =
  "The browser isn't available here: it opens in Cerium's desktop app, and the desktop app on this" +
  " computer isn't connected." +
  " Carry on without it, or ask the user to open Cerium on this computer.";

/** How long one call may take before the agent hears it didn't finish. */
const CALL_TIMEOUT = "2 minutes";

/** A shell hosting the browser: where its calls go. */
type Host = Queue.Queue<BrowserCall, Cause.Done>;

interface Pending {
  readonly done: Deferred.Deferred<BrowserOutcome>;
  readonly host: Host;
}

/** The desktop shells hosting the browser, and the calls they owe answers. */
export class BrowserHost extends Context.Service<
  BrowserHost,
  {
    /** Hosts the browser while it's subscribed: each call to run arrives here. */
    readonly host: Stream.Stream<BrowserCall>;
    readonly answer: (requestId: string, outcome: BrowserOutcome) => Effect.Effect<void>;
    /** Runs `command` in `threadId`'s browser, on the shell that started hosting last. */
    readonly call: (threadId: ThreadId, command: BrowserCommand) => Effect.Effect<BrowserOutcome>;
  }
>()("cerium/bus/BrowserHost") {
  static readonly layer = Layer.sync(BrowserHost, () => {
    const hosts: Array<Host> = [];
    const pending = new Map<string, Pending>();

    const settle = (requestId: string, outcome: BrowserOutcome) => {
      const call = pending.get(requestId);
      pending.delete(requestId);
      if (call !== undefined) Deferred.doneUnsafe(call.done, Effect.succeed(outcome));
    };

    return BrowserHost.of({
      host: Stream.callback<BrowserCall>((queue) =>
        Effect.gen(function* () {
          hosts.push(queue);
          // Calls to a disconnected shell fail immediately.
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              hosts.splice(hosts.indexOf(queue), 1);
              for (const [requestId, call] of pending) {
                if (call.host === queue) {
                  settle(requestId, {
                    _tag: "Failed",
                    message: "Cerium's desktop app disconnected before it answered.",
                  });
                }
              }
            }),
          );
        }),
      ),
      answer: (requestId, outcome) => Effect.sync(() => settle(requestId, outcome)),
      call: (threadId, command) =>
        Effect.gen(function* () {
          const host = hosts.at(-1);
          if (host === undefined) return { _tag: "Failed", message: BROWSER_UNAVAILABLE } as const;
          const requestId = randomUUID();
          const done = yield* Deferred.make<BrowserOutcome>();
          pending.set(requestId, { done, host });
          Queue.offerUnsafe(host, { requestId, threadId, command });
          return yield* Deferred.await(done).pipe(
            Effect.timeoutOrElse({
              duration: CALL_TIMEOUT,
              orElse: () =>
                Effect.succeed<BrowserOutcome>({
                  _tag: "Failed",
                  message:
                    "The browser didn't finish in 2 minutes. browser_read shows where the page is now.",
                }),
            }),
            Effect.ensuring(Effect.sync(() => pending.delete(requestId))),
          );
        }),
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Tools

const target = {
  text: { type: "string", description: "Visible text or accessible name to find; best match wins." },
  selector: { type: "string", description: "CSS selector when text cannot uniquely name the target." },
  nth: { type: "integer", minimum: 0, description: "0-based match index when multiple elements match." },
  x: { type: "number", description: "Viewport X coordinate (with y), as reported by browser_read." },
  y: { type: "number", description: "Viewport Y coordinate (with x)." },
} as const;

/** Compact flat target properties for secondary target objects (`to`, `of`) to avoid repeating prose. */
const compactTarget = {
  text: { type: "string" },
  selector: { type: "string" },
  nth: { type: "integer", minimum: 0 },
  x: { type: "number" },
  y: { type: "number" },
} as const;

const annotations = (title: string, readOnly: boolean, idempotent = readOnly, openWorld = true) => ({
  title,
  readOnlyHint: readOnly,
  destructiveHint: false,
  idempotentHint: idempotent,
  openWorldHint: openWorld,
});

const OpenInput = Schema.Struct({
  url: Schema.optionalKey(Schema.NonEmptyString),
  go: Schema.optionalKey(Schema.Literals(["back", "forward", "reload"])),
});
const ReadInput = Schema.Struct({ text: Schema.optionalKey(Schema.Boolean) });
const ReviewInput = {
  state: Schema.optionalKey(Schema.String),
  defect: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.String),
};
const reviewProperties = {
  state: {
    type: "string",
    description: "Affected component and interaction state; keep stable across reviews.",
  },
  defect: { type: "string", description: "Specific unresolved visual defect (required after 2 reviews)." },
  fix: { type: "string", description: "Change made to fix that defect (required after 2 reviews)." },
} as const;
const ActInput = Schema.Struct({
  steps: Schema.Array(BrowserStep).check(Schema.isMinLength(1), Schema.isMaxLength(30)),
  screenshot: Schema.optionalKey(Schema.Boolean),
  of: Schema.optionalKey(BrowserTarget),
  ...ReviewInput,
});
const ScreenshotInput = Schema.Struct({
  fullPage: Schema.optionalKey(Schema.Boolean),
  of: Schema.optionalKey(BrowserTarget),
  ...ReviewInput,
});
const LogsInput = Schema.Struct({});

interface BrowserTool<I> {
  readonly tool: McpSchema.Tool;
  readonly input: Schema.Codec<I, unknown>;
  readonly usage: string;
  readonly validate?: (input: I) => string | undefined;
  readonly command: (input: I) => BrowserCommand;
}

const browserTool = <I>(tool: BrowserTool<I>) => tool;

export const BROWSER_TOOLS = [
  browserTool({
    tool: new McpSchema.Tool({
      name: "browser_open",
      title: "Open in browser",
      description:
        "Open a URL (http/https; `localhost:5173` works) or navigate (`go`) in the thread's shared Preview browser. Omit both to check the current title and URL; use browser_read to inspect the page.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", minLength: 1, description: "URL to navigate to." },
          go: {
            type: "string",
            enum: ["back", "forward", "reload"],
            description: "History navigation action (mutually exclusive with url).",
          },
        },
      },
      annotations: annotations("Open in browser", false),
    }),
    input: OpenInput,
    usage: "Give `url` (http or https) or `go` (back, forward or reload).",
    validate: ({ url, go }) =>
      url !== undefined && go !== undefined ? "Pass either `url` or `go`, not both." : undefined,
    command: ({ url, go }) => ({
      _tag: "Open",
      ...(url === undefined ? {} : { url }),
      ...(go ? { go } : {}),
    }),
  }),
  browserTool({
    tool: new McpSchema.Tool({
      name: "browser_read",
      title: "Read the page",
      description:
        "Read the current page's title, URL, and visible controls/headings (role, name, value, states, center coordinates). Read before acting and again after page changes.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "boolean", description: "Include visible page text (default false)." },
        },
      },
      annotations: annotations("Read the page", true),
    }),
    input: ReadInput,
    usage: "`text` is optional, true or false.",
    command: ({ text }) => ({ _tag: "Read", text: text === true }),
  }),
  browserTool({
    tool: new McpSchema.Tool({
      name: "browser_act",
      title: "Act on the page",
      description:
        "Run 1-30 user actions in order in the thread's browser, stopping on the first failure. Actions: click, doubleClick, rightClick, hover; type (`value` into focused or targeted field), fill (clears first); press (`value`: Enter, Tab, Control+A); scroll (`value`: pixels down, negative up); drag (to `to`); wait/waitGone (`ms` timeout); sleep (`ms`). Target by `text`, `selector`, or `x`/`y` (with `nth`).",
      inputSchema: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            description: "Ordered list of 1-30 actions to perform.",
            items: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "click",
                    "doubleClick",
                    "rightClick",
                    "hover",
                    "type",
                    "fill",
                    "press",
                    "scroll",
                    "drag",
                    "wait",
                    "waitGone",
                    "sleep",
                  ],
                },
                ...target,
                value: {
                  type: "string",
                  description: "Text for type/fill, key combo for press, or pixel delta for scroll.",
                },
                to: {
                  type: "object",
                  description: "Drag drop target (same fields: text, selector, nth, or x/y).",
                  properties: compactTarget,
                },
                ms: {
                  type: "integer",
                  minimum: 0,
                  maximum: 30_000,
                  description: "Timeout for wait/waitGone (default 5000, max 30000) or pause for sleep.",
                },
              },
              required: ["action"],
            },
          },
          screenshot: {
            type: "boolean",
            description: "Capture a visual review screenshot after all steps succeed (default false).",
          },
          of: {
            type: "object",
            properties: compactTarget,
            description: "Crop the post-action screenshot to one element (text, selector, nth, or x/y).",
          },
          ...reviewProperties,
        },
        required: ["steps"],
      },
      annotations: annotations("Act on the page", false),
    }),
    input: ActInput,
    usage: "Give `steps`: 1 to 30 of { action, target fields, value, to, ms }.",
    command: ({ steps, screenshot, of, state, defect, fix }) => ({
      _tag: "Act",
      steps,
      screenshot: screenshot === true,
      ...(of ? { of } : {}),
      review: {
        session: "",
        ...(state === undefined ? {} : { state }),
        ...(defect === undefined ? {} : { defect }),
        ...(fix === undefined ? {} : { fix }),
      },
    }),
  }),
  browserTool({
    tool: new McpSchema.Tool({
      name: "browser_screenshot",
      title: "Screenshot the page",
      description:
        "Capture a screenshot of the thread's browser: current viewport, whole page (`fullPage`), or one element (`of`).",
      inputSchema: {
        type: "object",
        properties: {
          ...reviewProperties,
          fullPage: { type: "boolean", description: "Capture the full scrollable page (default false)." },
          of: {
            type: "object",
            description: "Crop to one element (text, selector, nth, or x/y).",
            properties: target,
          },
        },
      },
      annotations: annotations("Screenshot the page", true),
    }),
    input: ScreenshotInput,
    usage: "`fullPage` and `of` are optional.",
    command: ({ fullPage, of, state, defect, fix }) => ({
      review: {
        session: "",
        ...(state === undefined ? {} : { state }),
        ...(defect === undefined ? {} : { defect }),
        ...(fix === undefined ? {} : { fix }),
      },
      _tag: "Screenshot",
      fullPage: fullPage === true,
      ...(of ? { of } : {}),
    }),
  }),
  browserTool({
    tool: new McpSchema.Tool({
      name: "browser_logs",
      title: "Read the page's logs",
      description:
        "Return console messages, uncaught errors, and failed requests (network/4xx/5xx) since the last call, then clear the buffer.",
      inputSchema: { type: "object", properties: {} },
      annotations: annotations("Read the page's logs", true, false, false),
    }),
    input: LogsInput,
    usage: "Takes no arguments.",
    command: () => ({ _tag: "Logs" }),
  }),
] as const;

/** Registers the browser tools on the bus's MCP server. Requires the BusRegistry, the Orchestrator and the BrowserHost. */
export const BrowserTools = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const registry = yield* BusRegistry;
    const orchestrator = yield* Orchestrator;
    const browser = yield* BrowserHost;
    for (const each of BROWSER_TOOLS as ReadonlyArray<BrowserTool<any>>) {
      yield* server.addTool({
        tool: each.tool,
        annotations: Context.empty(),
        handle: (payload) =>
          Effect.gen(function* () {
            const agentId = yield* callerAgentId(registry);
            if (Option.isNone(agentId)) return toolFailure("Unknown Cerium agent.");
            const agent = yield* orchestrator.agent(agentId.value).pipe(Effect.option);
            if (Option.isNone(agent)) return toolFailure("Unknown Cerium agent.");
            const decoded = yield* Schema.decodeUnknownEffect(each.input)(payload ?? {}).pipe(Effect.result);
            if (Result.isFailure(decoded)) return toolFailure(formatSchemaError(decoded.failure, each.usage));
            const invalid = each.validate?.(decoded.success);
            if (invalid !== undefined) return toolFailure(invalid);
            const command = each.command(decoded.success);
            const outcome = yield* browser.call(
              agent.value.threadId,
              command._tag === "Act" || command._tag === "Screenshot"
                ? { ...command, review: { ...command.review, session: agentId.value } }
                : command,
            );

            if (outcome._tag === "Failed") return toolFailure(outcome.message);
            return new McpSchema.CallToolResult({
              content: [
                { type: "text", text: outcome.text },
                ...(outcome.image === undefined
                  ? []
                  : [
                      {
                        type: "image" as const,
                        data: ((raw) => new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))(
                          Buffer.from(outcome.image, "base64"),
                        ),
                        mimeType: "image/png",
                      },
                    ]),
              ],
            });
          }),
      });
    }
  }),
);
