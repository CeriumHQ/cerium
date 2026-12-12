import {
  AssistantRequest,
  MAX_ASSISTANT_PROMPT,
  MAX_THREAD_TITLE,
  type AssistantResult,
  type DeviceId,
  type ThreadId,
} from "@cerium/protocol";
import type { Tool } from "@modelcontextprotocol/server";
import { Result, Schema } from "effect";

// The relay's remote MCP server (Streamable HTTP, answering with plain JSON), for managing the
// account's threads from any MCP client the user connected (an "assistant" here): its tools, each answered from the account's cloud copy of its threads or by one
// of its desktops. What reaches a desktop is an `AssistantRequest`; the desktop decides whether to
// do it. Nothing here keeps state between requests, so there is no session to resume.

/** Newest first; a client asking for another is answered with the newest. */
export const MCP_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = [
  "Cerium runs coding agents (Claude Code, Codex, Cursor and others) on the user's own computers;",
  "these tools manage their threads. Start one with create_thread when the user asks for work there,",
  "one thread per task; its lead agent takes your prompt as the user's request, so make it stand alone.",
  "list_projects names the folders it can work in and list_models the models it can start on;",
  "list_threads and read_thread show how threads are going, and send_message adds to one. Threads run",
  "on the user's computers, which list_computers names; one must be online with remote MCP allowed in",
  "Cerium (Settings → Remote MCP). A thread waiting on the user needs them to answer it in Cerium.",
].join(" ");

/** One of the account's desktops, as the tools see it. */
export interface Computer {
  readonly id: DeviceId;
  readonly name: string;
  readonly online: boolean;
  /** Online, and its user turned assistants on. */
  readonly takesAssistants: boolean;
}

/** A thread of the account, from the cloud copy. */
export interface ThreadSummary {
  readonly machine: DeviceId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly project?: string;
  readonly status: "working" | "waiting on the user" | "failed" | "idle";
  readonly lastActiveAt: number;
}

/** One message of a thread, from the cloud copy. */
export interface ThreadMessage {
  readonly from: "user" | "lead";
  readonly text: string;
  readonly at: number;
}

/** What the tools reach: the account's object implements it. */
export interface AssistantDesk {
  computers(): ReadonlyArray<Computer>;
  threads(): ReadonlyArray<ThreadSummary>;
  /** Direct lookup for a single thread by id, avoiding a full-account overview scan. */
  thread?(threadId: string): ThreadSummary | undefined;
  /** The thread's latest messages, oldest first. Pass `limit` to request more or fewer than `THREAD_MESSAGES`. */
  messages(machine: DeviceId, threadId: ThreadId, limit?: number): ReadonlyArray<ThreadMessage>;
  /** Asks a desktop that takes assistants; resolves with its answer or why there was none. */
  call(computer: Computer, request: AssistantRequest): Promise<AssistantResult>;
}

// ---- The cloud copy, read ------------------------------------------------------------------

interface StoredOverview {
  readonly thread?: {
    readonly id?: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly worktree?: { readonly project?: string };
    readonly archivedAt?: number;
    readonly updatedAt?: number;
  };
  readonly agents?: ReadonlyArray<{
    readonly id?: string;
    readonly parentId?: string;
    readonly state?: string;
    readonly updatedAt?: number;
  }>;
  readonly awaitingApproval?: boolean;
}

/** A thread as the tools list it, from the overview its machine stored; none for an archived one. */
export const threadSummary = (machine: DeviceId, overviewJson: string): ThreadSummary | undefined => {
  let overview: StoredOverview;
  try {
    overview = JSON.parse(overviewJson) as StoredOverview;
  } catch {
    return undefined;
  }
  const thread = overview.thread;
  if (thread?.id === undefined || thread.archivedAt !== undefined) return undefined;
  const agents = overview.agents ?? [];
  const lead = agents.find((agent) => agent.parentId === undefined);
  const status: ThreadSummary["status"] = overview.awaitingApproval
    ? "waiting on the user"
    : agents.some((agent) => agent.state === "running" || agent.state === "queued")
      ? "working"
      : lead?.state === "failed"
        ? "failed"
        : "idle";
  const project = thread.worktree?.project ?? thread.cwd;
  return {
    machine,
    threadId: thread.id as ThreadId,
    title: thread.title ?? "Untitled thread",
    ...(project === undefined ? {} : { project }),
    status,
    lastActiveAt: Math.max(thread.updatedAt ?? 0, ...agents.map((agent) => agent.updatedAt ?? 0)),
  };
};

/** The longest message `read_thread` hands back whole. */
const MESSAGE_CHARS = 4_000;
/** Default number of latest messages `read_thread` hands back. */
export const THREAD_MESSAGES = 8;
/** Maximum number of latest messages `read_thread` may hand back. */
export const MAX_THREAD_MESSAGES = 30;

interface StoredMessage {
  readonly _tag?: string;
  readonly id?: string;
  readonly text?: string;
}

interface StoredEvent {
  readonly agentId?: string;
  readonly at?: number;
  readonly payload?: {
    readonly _tag?: string;
    readonly text?: string;
    readonly message?: StoredMessage;
    readonly items?: ReadonlyArray<StoredMessage>;
  };
}

/**
 * The user's messages and the lead's replies among a thread's events, the latest `limit` messages. A
 * user's message is in the `TurnInput` that delivered it, and in its `MessageQueued` when it waited:
 * told once, by its id.
 */
export const threadMessages = (
  overviewJson: string,
  events: ReadonlyArray<unknown>,
  limit = THREAD_MESSAGES,
): ReadonlyArray<ThreadMessage> => {
  let lead: string | undefined;
  try {
    const overview = JSON.parse(overviewJson) as StoredOverview;
    lead = overview.agents?.find((agent) => agent.parentId === undefined)?.id;
  } catch {
    return [];
  }
  const cut = (text: string) =>
    text.length <= MESSAGE_CHARS ? text : `${text.slice(0, MESSAGE_CHARS)}… (cut short)`;
  const told = new Set<string>();
  const fromUser = (message: StoredMessage | undefined, at: number): ReadonlyArray<ThreadMessage> => {
    if (message?._tag !== "FromUser" || typeof message.text !== "string") return [];
    if (message.id !== undefined) {
      if (told.has(message.id)) return [];
      told.add(message.id);
    }
    return [{ from: "user", text: cut(message.text), at }];
  };
  return (events as ReadonlyArray<StoredEvent>)
    .flatMap((event): ReadonlyArray<ThreadMessage> => {
      if (event.agentId !== lead) return [];
      const payload = event.payload;
      const at = event.at ?? 0;
      switch (payload?._tag) {
        case "MessageCompleted":
          return typeof payload.text === "string" && payload.text.trim() !== ""
            ? [{ from: "lead", text: cut(payload.text), at }]
            : [];
        case "MessageQueued":
          return fromUser(payload.message, at);
        case "TurnInput":
          return (payload.items ?? []).flatMap((item) => fromUser(item, at));
        default:
          return [];
      }
    })
    .slice(-Math.max(1, limit));
};

// ---- Tools ---------------------------------------------------------------------------------

const computerParam = {
  computer: {
    type: "string",
    description: "Computer name or id from list_computers (needed only when several allow remote MCP).",
  },
} as const;

const readOnlyAnnotations = (title: string) => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const writeAnnotations = (title: string) => ({
  title,
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
});

export const TOOLS = [
  {
    name: "list_computers",
    description:
      "List the computers in the user's Cerium account with online status and whether each allows remote MCP.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnlyAnnotations("List computers"),
  },
  {
    name: "list_projects",
    description: "List saved project folders on a computer (most recently used first) for create_thread.",
    inputSchema: { type: "object", properties: { ...computerParam } },
    annotations: readOnlyAnnotations("List projects"),
  },
  {
    name: "list_models",
    description: "List model aliases available for create_thread on a computer.",
    inputSchema: { type: "object", properties: { ...computerParam } },
    annotations: readOnlyAnnotations("List models"),
  },
  {
    name: "create_thread",
    description:
      "Start a new thread on the user's computer (one thread per task). Returns immediately; the user follows it in Cerium.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: MAX_ASSISTANT_PROMPT,
          description: "Standalone task for the lead agent (it sees nothing of this conversation).",
        },
        project: {
          type: "string",
          minLength: 1,
          description: "Project path or folder name from list_projects; omit for a projectless chat.",
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: MAX_THREAD_TITLE,
          description: "Short thread title; omit to auto-name.",
        },
        model: {
          type: "string",
          minLength: 1,
          description: "Model alias from list_models; omit for the default.",
        },
        worktree: {
          type: "boolean",
          description: "Run in a dedicated git worktree apart from other threads' changes.",
        },
        ...computerParam,
      },
      required: ["prompt"],
    },
    annotations: writeAnnotations("Create thread"),
  },
  {
    name: "list_threads",
    description:
      "List threads, most recently active first, with status: working, waiting on the user, failed, or idle.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Filter to threads whose title or project contains this text.",
        },
        status: {
          type: "string",
          enum: ["working", "waiting on the user", "failed", "idle"],
          description: "Filter by thread status.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Max threads to return (default 20, max 50).",
        },
        ...computerParam,
      },
    },
    annotations: readOnlyAnnotations("List threads"),
  },
  {
    name: "read_thread",
    description: "Read a thread's latest user requests and lead agent replies.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1, description: "Thread ID returned by list_threads." },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_THREAD_MESSAGES,
          description: `Max recent messages to return (default ${THREAD_MESSAGES}, max ${MAX_THREAD_MESSAGES}).`,
        },
      },
      required: ["threadId"],
    },
    annotations: readOnlyAnnotations("Read thread"),
  },
  {
    name: "send_message",
    description: "Send a message to a thread's lead agent as the user (follow-up, correction, or answer).",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1, description: "Thread ID returned by list_threads." },
        text: {
          type: "string",
          minLength: 1,
          maxLength: MAX_ASSISTANT_PROMPT,
          description: "Message text to send to the thread's lead agent.",
        },
      },
      required: ["threadId", "text"],
    },
    annotations: writeAnnotations("Send message"),
  },
] as const;

type ToolName = (typeof TOOLS)[number]["name"];

/** A tool's answer: compact JSON text for the model, and the same object as structuredContent. */
interface ToolResult {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

const answer = (value: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

const failure = (message: string): ToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

const formatSchemaError = (error: Schema.SchemaError): string =>
  error.message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 6)
    .join("; ");

/**
 * The computer a call goes to: the one named, or the only one taking assistants. Refused with
 * what the user can do about it otherwise.
 */
export const pickComputer = (
  computers: ReadonlyArray<Computer>,
  wanted: string | undefined,
): Computer | string => {
  if (computers.length === 0)
    return "This Cerium account has no computers. Install Cerium on one and sign in to it.";
  if (wanted !== undefined && wanted.trim() !== "") {
    const key = wanted.trim().toLowerCase();
    const named = computers.find((each) => each.id === wanted.trim() || each.name.toLowerCase() === key);
    if (named === undefined)
      return `No computer is called "${wanted}". The account has: ${computers.map((each) => each.name).join(", ")}.`;
    if (!named.online) return `${named.name} isn't online. Cerium needs to be running on it.`;
    if (!named.takesAssistants)
      return `${named.name} doesn't allow remote MCP. The user can turn it on in Cerium: Settings → Remote MCP.`;
    return named;
  }
  const taking = computers.filter((each) => each.takesAssistants);
  const [only] = taking;
  if (only !== undefined && taking.length === 1) return only;
  if (taking.length > 1)
    return `Several computers allow remote MCP: ${taking.map((each) => each.name).join(", ")}. Name one as \`computer\`.`;
  return computers.some((each) => each.online)
    ? "None of the user's online computers allows remote MCP. The user can turn it on in Cerium: Settings → Remote MCP."
    : "None of the user's computers is online. Cerium needs to be running on one.";
};

const Args = {
  computer: Schema.Struct({ computer: Schema.optionalKey(Schema.String) }),
  createThread: Schema.Struct({
    prompt: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_ASSISTANT_PROMPT)),
    project: Schema.optionalKey(Schema.NonEmptyString),
    title: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(MAX_THREAD_TITLE))),
    model: Schema.optionalKey(Schema.NonEmptyString),
    worktree: Schema.optionalKey(Schema.Boolean),
    computer: Schema.optionalKey(Schema.String),
  }),
  listThreads: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    status: Schema.optionalKey(Schema.Literals(["working", "waiting on the user", "failed", "idle"])),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    computer: Schema.optionalKey(Schema.String),
  }),
  readThread: Schema.Struct({
    threadId: Schema.NonEmptyString,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_THREAD_MESSAGES })),
    ),
  }),
  sendMessage: Schema.Struct({
    threadId: Schema.NonEmptyString,
    text: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_ASSISTANT_PROMPT)),
  }),
};

/** Accepts both canonical `threadId` and legacy `thread_id` so existing clients keep working. */
const normalizeThreadId = (args: unknown): unknown => {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
  const record = args as Record<string, unknown>;
  if (record["threadId"] !== undefined || record["thread_id"] === undefined) return args;
  const { thread_id, ...rest } = record;
  return { ...rest, threadId: thread_id };
};

const argDecoders = new WeakMap<object, (input: unknown) => Result.Result<unknown, Schema.SchemaError>>();

const decodeArgs = <S extends Schema.Top & { readonly DecodingServices: never }>(
  tool: string,
  schema: S,
  args: unknown,
): { readonly ok: true; readonly value: S["Type"] } | { readonly ok: false; readonly error: ToolResult } => {
  let decode = argDecoders.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownResult(schema);
    argDecoders.set(schema, decode);
  }
  const decoded = decode(args ?? {});
  if (Result.isSuccess(decoded)) return { ok: true, value: decoded.success as S["Type"] };
  const detail = formatSchemaError(decoded.failure);
  return {
    ok: false,
    error: failure(
      detail
        ? `Invalid arguments for ${tool}: ${detail}`
        : `Those aren't arguments ${tool} takes. See its input schema.`,
    ),
  };
};

const decodeRequest = Schema.decodeUnknownResult(AssistantRequest);

/** A desktop's answer as a tool's. */
const fromDesktop = (computer: Computer, result: AssistantResult): ToolResult => {
  switch (result._tag) {
    case "Refused":
      return failure(result.message);
    case "Projects":
      return answer({ computer: computer.name, projects: result.projects });
    case "Models":
      return answer({ computer: computer.name, models: result.models });
    case "ThreadStarted":
      return answer({
        computer: computer.name,
        threadId: result.threadId,
        title: result.title,
        note: "The thread started; the user follows it in Cerium. read_thread shows its progress.",
      });
    case "Sent":
      return answer({ computer: computer.name, sent: true });
  }
};

const ask = async (
  desk: AssistantDesk,
  wanted: string | undefined,
  request: unknown,
): Promise<ToolResult> => {
  const decoded = decodeRequest(request);
  if (Result.isFailure(decoded)) {
    const detail = formatSchemaError(decoded.failure);
    return failure(
      detail ? `Invalid request: ${detail}` : "That request is too long, or missing what it needs.",
    );
  }
  const computer = pickComputer(desk.computers(), wanted);
  if (typeof computer === "string") return failure(computer);
  return fromDesktop(computer, await desk.call(computer, decoded.success));
};

/** The thread an assistant names, with the computer it lives on. */
const findThread = (desk: AssistantDesk, threadId: string) => {
  const wanted = threadId.trim();
  const thread =
    desk.thread !== undefined ? desk.thread(wanted) : desk.threads().find((each) => each.threadId === wanted);
  if (thread === undefined) return "No thread has that id. list_threads shows the user's threads.";
  const computer = desk.computers().find((each) => each.id === thread.machine);
  return computer === undefined
    ? "That thread's computer is no longer in the account."
    : { thread, computer };
};

/** What `read_thread` adds for a thread an agent of which waits on the user. */
export const WAITING_NOTE =
  "An agent of this thread is waiting on the user: a permission to grant, a question to answer or an" +
  " agent to approve. They answer it in Cerium, on any of their devices; it goes on once they do.";

export const callTool = async (desk: AssistantDesk, name: string, args: unknown): Promise<ToolResult> => {
  switch (name as ToolName) {
    case "list_computers":
      return answer({
        computers: desk.computers().map(({ id, name, online, takesAssistants }) => ({
          id,
          name,
          online,
          takesAssistants,
        })),
      });
    case "list_projects":
    case "list_models": {
      const parsed = decodeArgs(name, Args.computer, args);
      if (!parsed.ok) return parsed.error;
      return ask(desk, parsed.value.computer, {
        _tag: name === "list_projects" ? "ListProjects" : "ListModels",
      });
    }
    case "create_thread": {
      const parsed = decodeArgs(name, Args.createThread, args);
      if (!parsed.ok) return parsed.error;
      const { computer, ...request } = parsed.value;
      return ask(desk, computer, { _tag: "StartThread", ...request });
    }
    case "list_threads": {
      const parsed = decodeArgs(name, Args.listThreads, args);
      if (!parsed.ok) return parsed.error;
      const { computer, query: rawQuery, status, limit } = parsed.value;
      const computers = desk.computers();
      const names = new Map(computers.map((each) => [each.id as string, each.name]));
      let only: DeviceId | undefined;
      if (computer !== undefined) {
        const key = computer.trim().toLowerCase();
        only = computers.find((each) => each.id === computer || each.name.toLowerCase() === key)?.id;
        if (only === undefined)
          return failure(
            computers.length === 0
              ? "This Cerium account has no computers. Install Cerium on one and sign in to it."
              : `No computer is called "${computer}". The account has: ${computers.map((each) => each.name).join(", ")}.`,
          );
      }
      const query = rawQuery?.trim().toLowerCase();
      const threads = desk
        .threads()
        .filter((each) => only === undefined || each.machine === only)
        .filter((each) => status === undefined || each.status === status)
        .filter(
          (each) =>
            query === undefined ||
            query === "" ||
            each.title.toLowerCase().includes(query) ||
            (each.project ?? "").toLowerCase().includes(query),
        )
        .toSorted((a, b) => b.lastActiveAt - a.lastActiveAt)
        .slice(0, limit ?? 20)
        .map(({ machine, lastActiveAt, ...rest }) => ({
          ...rest,
          computer: names.get(machine) ?? machine,
          lastActiveAt: new Date(lastActiveAt).toISOString(),
        }));
      return answer({ threads });
    }
    case "read_thread": {
      const parsed = decodeArgs(name, Args.readThread, normalizeThreadId(args));
      if (!parsed.ok) return parsed.error;
      const found = findThread(desk, parsed.value.threadId);
      if (typeof found === "string") return failure(found);
      const { thread, computer } = found;
      const limit = parsed.value.limit ?? THREAD_MESSAGES;
      const fetched = desk.messages(thread.machine, thread.threadId, limit + 1);
      const hasMore = fetched.length > limit;
      const shown = hasMore ? fetched.slice(-limit) : fetched;
      return answer({
        threadId: thread.threadId,
        title: thread.title,
        ...(thread.project === undefined ? {} : { project: thread.project }),
        status: thread.status,
        computer: computer.name,
        lastActiveAt: new Date(thread.lastActiveAt).toISOString(),
        ...(hasMore ? { hasMore: true } : {}),
        messages: shown.map(({ at, ...rest }) => ({
          ...rest,
          at: new Date(at).toISOString(),
        })),
        ...(thread.status === "waiting on the user" ? { note: WAITING_NOTE } : {}),
      });
    }
    case "send_message": {
      const parsed = decodeArgs(name, Args.sendMessage, normalizeThreadId(args));
      if (!parsed.ok) return parsed.error;
      const found = findThread(desk, parsed.value.threadId);
      if (typeof found === "string") return failure(found);
      return ask(desk, found.computer.id, {
        _tag: "SendToThread",
        threadId: found.thread.threadId,
        text: parsed.value.text,
      });
    }
    default:
      return failure(`There's no tool called ${name}.`);
  }
};

const TOOL_LIST = TOOLS as unknown as Tool[];

// The official stateless HTTP transport handles JSON-RPC validation, negotiation and dispatch.
// A fresh server is scoped to one authorized account request; no session or desktop state escapes it.
const runMcpRequest = async (body: unknown, desk: AssistantDesk): Promise<Response> => {
  const {
    ProtocolError,
    ProtocolErrorCode,
    ResourceNotFoundError,
    Server,
    WebStandardStreamableHTTPServerTransport,
  } = await import("@modelcontextprotocol/server");
  const server = new Server(
    { name: "cerium", title: "Cerium", version: "1.0.0" },
    {
      capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
      instructions: INSTRUCTIONS,
    },
  );
  server.setRequestHandler("tools/list", () => ({ tools: TOOL_LIST }));
  server.setRequestHandler("tools/call", async ({ params }) => ({
    ...(await callTool(desk, params.name, params.arguments)),
  }));
  // Resources and prompts are offered empty, for clients that list them on connecting; every method
  // a client may call on what it was offered gets an answer rather than "Method not found".
  server.setRequestHandler("resources/list", () => ({ resources: [] }));
  server.setRequestHandler("resources/templates/list", () => ({ resourceTemplates: [] }));
  server.setRequestHandler("resources/read", ({ params }) => {
    throw new ResourceNotFoundError(params.uri, "Cerium offers no resources. Its tools read threads.");
  });
  server.setRequestHandler("prompts/list", () => ({ prompts: [] }));
  server.setRequestHandler("prompts/get", ({ params }) => {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Cerium offers no prompts, so none is called ${params.name}.`,
    );
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    // The public endpoint accepts JSON without an Accept header, as it did before the SDK migration.
    const request = new Request("https://cerium.invalid/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    });
    return await transport.handleRequest(request, { parsedBody: body });
  } finally {
    await server.close();
  }
};

export const handleMcp = async (body: unknown, desk: AssistantDesk): Promise<unknown> => {
  const response = await runMcpRequest(body, desk);
  return response.status === 202 ? undefined : await response.json();
};

/** Same as `handleMcp` but returns the serialized JSON text directly to avoid parse + stringify. */
export const handleMcpJson = async (body: unknown, desk: AssistantDesk): Promise<string | undefined> => {
  const response = await runMcpRequest(body, desk);
  return response.status === 202 ? undefined : await response.text();
};

/** A body that isn't JSON. */
export const parseError = {
  jsonrpc: "2.0",
  id: null,
  error: { code: -32700, message: "The body isn't JSON." },
};
