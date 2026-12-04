import { artifactGuide } from "@cerium/artifacts";
import { Orchestrator, OrchestratorError } from "@cerium/orchestrator";
import {
  AgentId,
  MAX_TASK_NOTE,
  MAX_TASK_TITLE,
  MAX_THREAD_TITLE,
  ModelSpeed,
  ProviderId,
  ReasoningEffort,
  TaskEntry,
  WorkspaceChoice,
  type Question,
} from "@cerium/protocol";
import { Effect, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";

import { ProjectRun } from "./projectRun.ts";
import { Push, PushHost } from "./push.ts";
import { BusRegistry } from "./registry.ts";
import { annotateTool, requireCaller } from "./shared.ts";
import {
  githubLinkKind,
  ListWorkspaces,
  MoveToWorkspace,
  ReviewChanges,
  SourceControlHost,
  WorkspaceLink,
  WorkspaceStatus,
} from "./sourceControl.ts";
import {
  ListIssues,
  ListProjects,
  ListPullRequests,
  ReadThread,
  WorkspaceDataHost,
} from "./workspaceData.ts";

// The tools Cerium-managed sessions see under the `cerium` MCP server.

/** Strict input enum for tool parameters (never silently falls back like stored `AccessMode`). */
const AccessModeInput = Schema.Literals(["readOnly", "ask", "acceptEdits", "auto", "fullAccess"]);

const ModelSummary = Schema.Struct({
  alias: Schema.String,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.optionalKey(ReasoningEffort),
  speed: Schema.optionalKey(ModelSpeed).annotate({
    description: "Speed tier; past standard is faster and costlier. Absent uses the harness default.",
  }),
  description: Schema.String,
  priority: Schema.optionalKey(Schema.Int).annotate({
    description: "Rank within its provider, 1 first.",
  }),
});

const AgentSummary = Schema.Struct({
  agentId: AgentId,
  role: Schema.String,
  provider: ProviderId,
  model: Schema.String,
  state: Schema.String,
  you: Schema.Boolean,
});

export const ListModels = annotateTool(
  Tool.make("list_models", {
    description:
      "List models available across the user's harnesses. Pick by description and lowest `priority` per provider. Models outside the thread's team ask the user for approval, unless you run on Auto or Full Access.",
    success: Schema.Struct({ models: Schema.Array(ModelSummary) }),
    failure: OrchestratorError,
  }),
  { title: "List models", readOnly: true },
);

export const SpawnAgent = annotateTool(
  Tool.make("spawn_agent", {
    description:
      "Start an independent child agent on any provider. Returns immediately; results from children spawned or continued in one turn arrive together. Use continue_agent for follow-ups. Leads only.",
    parameters: Schema.Struct({
      role: Schema.NonEmptyString.annotate({
        description: "Short role name, e.g. 'reviewer' or 'ci-watch'.",
      }),
      model: Schema.NonEmptyString.annotate({
        description: "Catalog alias from list_models, or model ID together with `provider`.",
      }),
      provider: Schema.optionalKey(ProviderId).annotate({
        description: "Harness provider when passing a raw model ID or overriding an ambiguous alias.",
      }),
      effort: Schema.optionalKey(ReasoningEffort).annotate({
        description: "Reasoning effort override; omit to inherit default or router effort.",
      }),
      access: Schema.optionalKey(AccessModeInput).annotate({
        description: "Child access level (capped at yours); omit to inherit your access.",
      }),
      worktree: Schema.optionalKey(Schema.Boolean).annotate({
        description:
          "Run child in an isolated git worktree/branch (recommended for parallel edits). Default false.",
      }),
      prompt: Schema.NonEmptyString.annotate({
        description: "Self-contained assignment; the child sees no parent conversation history.",
      }),
      includeUserMcpServers: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Attach the user's external MCP servers when the task needs them (default false).",
      }),
    }),
    success: Schema.Union([
      Schema.Struct({
        status: Schema.Literal("spawned"),
        agentId: AgentId,
        worktree: Schema.optionalKey(
          Schema.Struct({ root: Schema.String, branch: Schema.String, base: Schema.String }),
        ),
      }),
      Schema.Struct({
        status: Schema.Literal("pendingApproval"),
        requestId: Schema.String,
        note: Schema.String,
      }),
    ]),
    failure: OrchestratorError,
  }),
  { title: "Spawn child agent", readOnly: false, destructive: false, idempotent: false },
);

export const ContinueAgent = annotateTool(
  Tool.make("continue_agent", {
    description:
      "Send a follow-up task to an existing child agent, keeping its context. Returns immediately; results arrive with other children from this turn. Leads only.",
    parameters: Schema.Struct({
      agentId: AgentId.annotate({ description: "Child agentId returned by spawn_agent or list_agents." }),
      prompt: Schema.NonEmptyString.annotate({ description: "Follow-up instructions for the child agent." }),
    }),
    success: Schema.Struct({ status: Schema.Literal("continued"), agentId: AgentId }),
    failure: OrchestratorError,
  }),
  { title: "Continue child agent", readOnly: false, destructive: false, idempotent: false },
);

export const CreateThread = annotateTool(
  Tool.make("create_thread", {
    description:
      "Start a new user-visible thread in your folder (or `folder` when given) whose lead takes `prompt` as the user's request. Use only when the user asks for separate threads. Returns immediately. Leads only.",
    parameters: Schema.Struct({
      folder: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "Project folder path for the new work thread (pass from Chat to start a work thread).",
      }),
      workspace: Schema.optionalKey(WorkspaceChoice).annotate({
        description:
          "Checkout options: reuse `path`, or create a worktree via baseRef/branch/sourceThreadId.",
      }),
      prompt: Schema.NonEmptyString.annotate({
        description: "Standalone first message for the new lead; it sees none of your conversation.",
      }),
      title: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(MAX_THREAD_TITLE))).annotate({
        description: `Short thread title (max ${MAX_THREAD_TITLE} chars); omit to auto-name from prompt.`,
      }),
      model: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "Catalog alias from list_models; omit to use your own model.",
      }),
      effort: Schema.optionalKey(ReasoningEffort).annotate({
        description: "Reasoning effort override for the new lead.",
      }),
      access: Schema.optionalKey(AccessModeInput).annotate({
        description:
          "Access level for the new lead (capped at yours in work threads; defaults to ask from Chat).",
      }),
      worktree: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Run in a dedicated git worktree (defaults to whether your thread uses one).",
      }),
    }),
    success: Schema.Struct({ threadId: Schema.String, leadAgentId: AgentId, title: Schema.String }),
    failure: OrchestratorError,
  }),
  { title: "Create thread", readOnly: false, destructive: false, idempotent: false },
);

export const ListAgents = annotateTool(
  Tool.make("list_agents", {
    description: "List the agents in your current thread.",
    success: Schema.Struct({ agents: Schema.Array(AgentSummary) }),
    failure: OrchestratorError,
  }),
  { title: "List agents", readOnly: true },
);

export const ListThreads = annotateTool(
  Tool.make("list_threads", {
    description:
      "List the user's threads with title, mode, folder, state, and lead agent. Defaults to live threads in work mode, or recent threads in Chat mode.",
    parameters: Schema.Struct({
      includeInactive: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Include stopped/failed threads, most recently updated first.",
      }),
      includeArchived: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Include archived threads (default false).",
      }),
      mode: Schema.optionalKey(Schema.Literals(["work", "chat"])).annotate({
        description: "Filter to work or chat threads.",
      }),
      folder: Schema.optionalKey(Schema.String).annotate({
        description: "Filter to threads whose folder path contains this substring or project name.",
      }),
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({
        description: "Max threads to return (default 30, max 100).",
      }),
    }),
    success: Schema.Struct({
      threads: Schema.Array(
        Schema.Struct({
          threadId: Schema.String,
          title: Schema.String,
          mode: Schema.String,
          folder: Schema.optionalKey(Schema.String),
          leadAgentId: Schema.optionalKey(AgentId),
          leadState: Schema.optionalKey(Schema.String),
          updatedAt: Schema.optionalKey(Schema.Finite),
          archived: Schema.optionalKey(Schema.Boolean),
          yours: Schema.Boolean,
        }),
      ),
    }),
    failure: OrchestratorError,
  }),
  { title: "List threads", readOnly: true },
);

export const SendMessage = annotateTool(
  Tool.make("send_message", {
    description:
      "Message another thread's lead (from list_threads). Notes wait for their next turn; use kind='request' only for blocking questions, and kind='reply' with requestId to answer one. Never send acknowledgements.",
    parameters: Schema.Struct({
      to: AgentId.annotate({ description: "Target thread's leadAgentId from list_threads." }),
      text: Schema.NonEmptyString.annotate({ description: "Message body for the recipient lead." }),
      kind: Schema.optionalKey(Schema.Literals(["note", "request", "reply"])).annotate({
        description:
          "note (default, waits for next turn), request (wakes recipient for a blocking question), or reply (answers a request; inferred when requestId is given).",
      }),
      requestId: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "ID from the incoming request when replying.",
      }),
    }),
    success: Schema.Struct({
      delivered: Schema.Boolean,
      requestId: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
      waits: Schema.Boolean.annotate({ description: "True when held for the receiver's next turn." }),
    }),
    failure: OrchestratorError,
  }),
  { title: "Send message", readOnly: false, destructive: false, idempotent: false },
);

export const KillAgent = annotateTool(
  Tool.make("kill_agent", {
    description: "Stop one of your child agents.",
    parameters: Schema.Struct({
      agentId: AgentId.annotate({ description: "Child agentId to stop (from spawn_agent or list_agents)." }),
    }),
    success: Schema.Struct({ stopped: Schema.Boolean }),
    failure: OrchestratorError,
  }),
  { title: "Stop child agent", readOnly: false, destructive: true, idempotent: true },
);

export const AnswerPermission = annotateTool(
  Tool.make("answer_permission", {
    description:
      "Answer a child agent's escalated permission request (delivered as a [Cerium] message). The child waits until you answer. Leads only.",
    parameters: Schema.Struct({
      agentId: AgentId.annotate({ description: "Child agentId from the permission notice." }),
      requestId: Schema.NonEmptyString.annotate({ description: "requestId from the permission notice." }),
      decision: Schema.Literals(["allow", "allowForSession", "deny"]).annotate({
        description: "allow (once), allowForSession (similar requests this session), or deny.",
      }),
      reason: Schema.optionalKey(Schema.String).annotate({
        description: "When denying: why and what to do instead (shown to the child).",
      }),
    }),
    success: Schema.Struct({ answered: Schema.Boolean }),
    failure: OrchestratorError,
  }),
  { title: "Answer child permission", readOnly: false, destructive: false, idempotent: false },
);

export const AskAdvisor = annotateTool(
  Tool.make("ask_advisor", {
    description:
      "Ask the user's read-only advisor model when stuck, weighing approaches, or going in circles. Returns immediately; the answer arrives later as a [Cerium] message. Fails if no advisor is enabled.",
    parameters: Schema.Struct({
      question: Schema.NonEmptyString.annotate({
        description:
          "Standalone question: goal, what you tried, exact errors, and file paths. The advisor can read files but sees none of your conversation.",
      }),
    }),
    success: Schema.Struct({ status: Schema.Literal("asked"), advisorId: AgentId, note: Schema.String }),
    failure: OrchestratorError,
  }),
  { title: "Ask advisor", readOnly: true, destructive: false, idempotent: false },
);

const AskedQuestion = Schema.Struct({
  header: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(30)).annotate({
      description: "Short 1-2 word topic label, e.g. 'Database' or 'Scope'.",
    }),
  ),
  question: Schema.NonEmptyString.annotate({
    description: "Complete, specific question ending with a question mark.",
  }),
  options: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        label: Schema.NonEmptyString.check(Schema.isMaxLength(60)).annotate({
          description: "Choice in 1-5 words; put your recommendation first ending with '(Recommended)'.",
        }),
        description: Schema.optionalKey(
          Schema.String.annotate({ description: "Trade-off or consequence of picking this option." }),
        ),
      }),
    )
      .check(Schema.isMaxLength(6))
      .annotate({
        description: "2-4 distinct choices; omit for free-text questions.",
      }),
  ),
  multiSelect: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Allow selecting multiple options (default false)." }),
  ),
  allowOther: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Allow a free-text answer alongside or instead of options (default true).",
    }),
  ),
});

export const AskUser = annotateTool(
  Tool.make("ask_user", {
    description:
      "Ask the user 1-4 questions when a decision is genuinely ambiguous or costly to undo. Returns immediately; answers arrive later as a [Cerium] message, so end your turn or do independent work. Don't ask what code or docs answer.",
    parameters: Schema.Struct({
      questions: Schema.Array(AskedQuestion)
        .check(Schema.isMinLength(1), Schema.isMaxLength(4))
        .annotate({ description: "1-4 related questions asked together." }),
    }),
    success: Schema.Struct({
      status: Schema.Literal("asked"),
      requestId: Schema.String,
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "Ask user", readOnly: false, destructive: false, idempotent: false },
);

export const ArtifactGuide = annotateTool(
  Tool.make("artifact_guide", {
    description:
      "Read Cerium's HTML artifact guide (building blocks, theme tokens, and layout rules) before writing your first inline ```artifact block.",
    success: Schema.Struct({ guide: Schema.String }),
    failure: OrchestratorError,
  }),
  { title: "Read artifact guide", readOnly: true },
);

/** What the user's tasks page shows about one task, as the bus hands it to an agent. */
const TaskSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  note: Schema.optionalKey(Schema.String),
  createdAt: Schema.optionalKey(Schema.Finite),
  doneAt: Schema.optionalKey(Schema.Finite),
  folder: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Finite,
});

export const AddTask = annotateTool(
  Tool.make("add_task", {
    description:
      "Add an item to the user's Tasks list for later follow-up (not your current turn's checklist).",
    parameters: Schema.Struct({
      title: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_TASK_TITLE)).annotate({
        description: "One-line task summary.",
      }),
      note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MAX_TASK_NOTE))).annotate({
        description: "Extra context or details for the task.",
      }),
      folder: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "Project folder path this task belongs to, if applicable.",
      }),
    }),
    success: Schema.Struct({ task: TaskEntry }),
    failure: OrchestratorError,
  }),
  { title: "Add task", readOnly: false, destructive: false, idempotent: false },
);

export const RemoveTask = annotateTool(
  Tool.make("remove_task", {
    description:
      "Delete a task from the user's Tasks list by `id` (preferred, from list_tasks/add_task) or unique exact `title`.",
    parameters: Schema.Struct({
      id: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "Task ID from list_tasks or add_task.",
      }),
      title: Schema.optionalKey(Schema.NonEmptyString).annotate({
        description: "Exact task title when unique on the list (ignored if `id` is provided).",
      }),
    }),
    success: Schema.Struct({ removed: TaskEntry }),
    failure: OrchestratorError,
  }),
  { title: "Remove task", readOnly: false, destructive: true, idempotent: false },
);

export const ListTasks = annotateTool(
  Tool.make("list_tasks", {
    description: "List the user's Tasks page entries (open and done) with their IDs for remove_task.",
    success: Schema.Struct({ tasks: Schema.Array(TaskSummary) }),
    failure: OrchestratorError,
  }),
  { title: "List tasks", readOnly: true },
);

export const BusToolkit = Toolkit.make(
  WorkspaceStatus,
  ListWorkspaces,
  ReviewChanges,
  MoveToWorkspace,
  WorkspaceLink,
  ListProjects,
  ReadThread,
  ListPullRequests,
  ListIssues,
  ListModels,
  SpawnAgent,
  ContinueAgent,
  CreateThread,
  ListAgents,
  ListThreads,
  SendMessage,
  KillAgent,
  AnswerPermission,
  AskAdvisor,
  AskUser,
  ArtifactGuide,
  AddTask,
  RemoveTask,
  ListTasks,
  ProjectRun,
  Push,
);

/** Work leads without a selected project omit repo/git/project-script tools that cannot run. */
export const NoProjectLeadToolkit = Toolkit.make(
  ListProjects,
  ReadThread,
  ListPullRequests,
  ListIssues,
  ListModels,
  SpawnAgent,
  ContinueAgent,
  CreateThread,
  ListAgents,
  ListThreads,
  SendMessage,
  KillAgent,
  AnswerPermission,
  AskAdvisor,
  AskUser,
  ArtifactGuide,
  AddTask,
  RemoveTask,
  ListTasks,
);

/** Chat leads get conversational, orchestration, and cross-workspace read tools without repo-mutation tools. */
export const ChatToolkit = Toolkit.make(
  ListProjects,
  ListThreads,
  ReadThread,
  ListTasks,
  AddTask,
  RemoveTask,
  ListPullRequests,
  ListIssues,
  ListModels,
  SpawnAgent,
  ContinueAgent,
  CreateThread,
  ListAgents,
  SendMessage,
  KillAgent,
  AnswerPermission,
  AskAdvisor,
  AskUser,
  ArtifactGuide,
);

/** Work-thread workers cannot delegate, answer other children's permissions, or manage threads/tasks. */
export const ChildToolkit = Toolkit.make(
  WorkspaceStatus,
  ListWorkspaces,
  ReviewChanges,
  AskAdvisor,
  AskUser,
  ArtifactGuide,
  ProjectRun,
  Push,
);

/** Chat-thread workers have no project repository, so git/workspace/project tools are omitted. */
export const ChatChildToolkit = Toolkit.make(AskAdvisor, AskUser, ArtifactGuide);

export const BusToolkitHandlers = BusToolkit.toLayer(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator;
    const registry = yield* BusRegistry;
    const pushes = yield* PushHost;
    const sourceControl = yield* Effect.serviceOption(SourceControlHost);
    const workspaceData = yield* Effect.serviceOption(WorkspaceDataHost);

    const caller = requireCaller(registry);

    const source = (
      action: import("@cerium/protocol").SourceControlCommand["action"],
      request: Omit<import("@cerium/protocol").SourceControlCommand, "action"> = {},
    ) =>
      Effect.gen(function* () {
        const agentId = yield* caller;
        if (Option.isNone(sourceControl))
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: "Source control isn't available here.",
          });
        return yield* sourceControl.value.run(agentId, { ...request, action });
      });

    return BusToolkit.of({
      workspace_status: Effect.fn("Bus.workspace_status")(function* () {
        const result = yield* source("status");
        if (result.snapshot === undefined) {
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: result.note || "Workspace status is unavailable.",
          });
        }
        return { snapshot: result.snapshot, note: result.note };
      }),

      list_workspaces: Effect.fn("Bus.list_workspaces")(function* () {
        const result = yield* source("list");
        return { checkouts: result.checkouts ?? [], note: result.note };
      }),

      review_changes: Effect.fn("Bus.review_changes")(function* ({ scope }) {
        const result = yield* source("diff", scope === undefined ? {} : { scope });
        const diff = result.diff ?? "";
        const truncated = result.note.includes("Truncated at ");
        return {
          diff,
          revision: result.revision ?? "",
          ...(truncated ? { truncated: true } : {}),
          note: result.note,
        };
      }),

      move_to_workspace: Effect.fn("Bus.move_to_workspace")(function* ({ workspace }) {
        const result = yield* source("move", { workspace });
        return {
          queued: result.snapshot === undefined,
          ...(result.snapshot ? { branch: result.snapshot.branch, root: result.snapshot.root } : {}),
          note: result.note,
        };
      }),

      workspace_link: Effect.fn("Bus.workspace_link")(function* ({ action, url }) {
        const kind = githubLinkKind(url);
        if (kind === "issue" && (action === "watch" || action === "unwatch")) {
          return yield* new OrchestratorError({
            reason: "invalid",
            message: "Only open pull requests can be watched; use action 'link' or 'unlink' for an issue.",
          });
        }
        const scAction = kind === "issue" ? (action === "unlink" ? "unlink_issue" : "link_issue") : action;
        const result = yield* source(scAction, { url });
        const matchedPull = result.snapshot?.pulls.find((pull) => pull.url === url);
        const matchedIssue = result.snapshot?.issues.find((issue) => issue.url === url);
        if (kind === "issue") {
          return {
            url: matchedIssue?.url ?? url,
            kind,
            ...(matchedIssue ? { state: matchedIssue.state, title: matchedIssue.title } : {}),
            note: result.note,
          };
        }
        return {
          url: matchedPull?.url ?? url,
          kind,
          ...(matchedPull
            ? {
                state: matchedPull.state,
                title: matchedPull.title,
                watching: matchedPull.watching,
                checks: matchedPull.checks,
                review: matchedPull.review,
              }
            : {}),
          note: result.note,
        };
      }),

      list_projects: Effect.fn("Bus.list_projects")(function* () {
        yield* caller;
        if (Option.isNone(workspaceData)) {
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: "Project information isn't available here.",
          });
        }
        return { projects: yield* workspaceData.value.listProjects() };
      }),

      list_pull_requests: Effect.fn("Bus.list_pull_requests")(function* (params) {
        yield* caller;
        if (Option.isNone(workspaceData)) {
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: "GitHub pull request data isn't available here.",
          });
        }
        return yield* workspaceData.value.listPullRequests(params);
      }),

      list_issues: Effect.fn("Bus.list_issues")(function* (params) {
        yield* caller;
        if (Option.isNone(workspaceData)) {
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: "GitHub issue data isn't available here.",
          });
        }
        return yield* workspaceData.value.listIssues(params);
      }),

      read_thread: Effect.fn("Bus.read_thread")(function* (params) {
        yield* caller;
        if (Option.isNone(workspaceData)) {
          return yield* new OrchestratorError({
            reason: "unavailable",
            message: "Thread reading isn't available here.",
          });
        }
        return yield* workspaceData.value.readThread(params);
      }),

      list_models: Effect.fn("Bus.list_models")(function* () {
        yield* caller;
        const catalog = yield* orchestrator.catalog;
        return {
          models: catalog.map(({ alias, provider, model, effort, speed, description, priority }) => ({
            alias,
            provider,
            model,
            ...(effort ? { effort } : {}),
            ...(speed ? { speed } : {}),
            description,
            ...(priority === undefined ? {} : { priority }),
          })),
        };
      }),

      spawn_agent: Effect.fn("Bus.spawn_agent")(function* (request) {
        const outcome = yield* orchestrator.spawn(yield* caller, request);
        return outcome._tag === "Spawned"
          ? {
              status: "spawned" as const,
              agentId: outcome.agentId,
              ...(outcome.worktree === undefined ? {} : { worktree: outcome.worktree }),
            }
          : {
              status: "pendingApproval" as const,
              requestId: outcome.requestId,
              note: "The user must approve this model. You will get a message with their decision.",
            };
      }),

      continue_agent: Effect.fn("Bus.continue_agent")(function* ({ agentId, prompt }) {
        yield* orchestrator.continueChild(yield* caller, agentId, prompt);
        return { status: "continued" as const, agentId };
      }),

      create_thread: Effect.fn("Bus.create_thread")(function* (request) {
        const { thread, lead } = yield* orchestrator.startThread(yield* caller, request);
        return { threadId: thread.id, leadAgentId: lead.id, title: thread.title };
      }),

      list_agents: Effect.fn("Bus.list_agents")(function* () {
        const self = yield* orchestrator.agent(yield* caller);
        const agents = yield* orchestrator.listAgents(self.threadId);
        return {
          agents: agents.map((agent) => ({
            agentId: agent.id,
            role: agent.role,
            provider: agent.provider,
            model: agent.model,
            state: agent.state,
            you: agent.id === self.id,
          })),
        };
      }),

      list_threads: Effect.fn("Bus.list_threads")(function* (params) {
        const self = yield* orchestrator.agent(yield* caller);
        const overviews = yield* orchestrator.threadOverviews;
        const selfThread = overviews.find(({ thread }) => thread.id === self.threadId)?.thread;
        const includeInactive = params.includeInactive ?? selfThread?.mode === "chat";
        const includeArchived = params.includeArchived === true;
        const folderFilter = params.folder?.trim().toLowerCase();
        const limit = Math.min(100, Math.max(1, params.limit ?? 30));
        return {
          threads: [...overviews]
            .toSorted((a, b) => b.thread.updatedAt - a.thread.updatedAt)
            .flatMap(({ thread, agents }) => {
              const yours = thread.id === self.threadId;
              const lead = agents.find((agent) => agent.parentId === undefined);
              const live = lead !== undefined && lead.state !== "stopped" && lead.state !== "failed";
              if (!includeArchived && thread.archivedAt !== undefined) return [];
              if (!includeInactive && !(live || yours)) return [];
              if (params.mode !== undefined && thread.mode !== params.mode) return [];
              if (
                folderFilter &&
                !(
                  thread.cwd?.toLowerCase().includes(folderFilter) ||
                  thread.worktree?.project.toLowerCase().includes(folderFilter)
                )
              ) {
                return [];
              }
              return [
                {
                  threadId: thread.id,
                  title: thread.title,
                  mode: thread.mode,
                  ...(thread.cwd ? { folder: thread.cwd } : {}),
                  ...(lead ? { leadAgentId: lead.id, leadState: lead.state } : {}),
                  updatedAt: thread.updatedAt,
                  ...(thread.archivedAt !== undefined ? { archived: true } : {}),
                  yours,
                },
              ];
            })
            .slice(0, limit),
        };
      }),

      send_message: Effect.fn("Bus.send_message")(function* ({ to, text, kind, requestId }) {
        const resolvedKind = kind ?? (requestId !== undefined ? "reply" : undefined);
        if (resolvedKind === "reply" && requestId === undefined) {
          return yield* new OrchestratorError({
            reason: "invalid",
            message: "Reply requires `requestId` from the incoming request.",
          });
        }
        const { held, ...result } = yield* orchestrator.sendMessage(yield* caller, to, text, {
          ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
          ...(requestId === undefined ? {} : { requestId }),
        });
        return { delivered: true, waits: held, ...result };
      }),

      kill_agent: Effect.fn("Bus.kill_agent")(function* ({ agentId }) {
        yield* orchestrator.killChild(yield* caller, agentId);
        return { stopped: true };
      }),

      answer_permission: Effect.fn("Bus.answer_permission")(function* ({
        agentId,
        requestId,
        decision,
        reason,
      }) {
        yield* orchestrator.answerChildPermission(yield* caller, agentId, requestId, {
          decision: decision === "deny" ? "deny" : "allow",
          scope: decision === "allowForSession" ? "session" : "once",
          ...(decision === "deny" && reason?.trim() ? { message: reason.trim() } : {}),
        });
        return { answered: true };
      }),

      ask_advisor: Effect.fn("Bus.ask_advisor")(function* ({ question }) {
        const { advisorId } = yield* orchestrator.askAdvisor(yield* caller, question);
        return {
          status: "asked" as const,
          advisorId,
          note: `The answer arrives as a [Cerium] message from agent ${advisorId}, the advisor. End your turn or carry on with other work meanwhile.`,
        };
      }),

      ask_user: Effect.fn("Bus.ask_user")(function* ({ questions }) {
        const [first, ...rest] = questions.map((asked): Question => ({
          ...(asked.header?.trim() ? { header: asked.header.trim() } : {}),
          question: asked.question,
          options: (asked.options ?? []).map(({ label, description }) => ({
            label: label.trim(),
            ...(description?.trim() ? { description: description.trim() } : {}),
          })),
          multiSelect: asked.multiSelect ?? false,
          allowOther: asked.allowOther ?? true,
        }));
        if (first === undefined) {
          return yield* new OrchestratorError({ reason: "invalid", message: "Ask at least one question." });
        }
        const { requestId } = yield* orchestrator.askUser(yield* caller, [first, ...rest]);
        return {
          status: "asked" as const,
          requestId,
          note: "The user sees your question now. Their answer arrives as a [Cerium] message; end your turn or carry on with work that doesn't depend on it.",
        };
      }),

      artifact_guide: Effect.fn("Bus.artifact_guide")(function* () {
        yield* caller;
        return { guide: artifactGuide };
      }),

      list_tasks: Effect.fn("Bus.list_tasks")(function* () {
        yield* caller;
        return { tasks: (yield* orchestrator.userTasks).flatMap(tasksOf) };
      }),

      add_task: Effect.fn("Bus.add_task")(function* ({ title, note, folder }) {
        const task = yield* orchestrator.addUserTask(yield* caller, {
          title,
          ...(note === undefined ? {} : { note }),
          ...(folder === undefined ? {} : { folder }),
        });
        return { task };
      }),

      remove_task: Effect.fn("Bus.remove_task")(function* ({ id, title }) {
        if (id === undefined && title === undefined) {
          return yield* new OrchestratorError({
            reason: "invalid",
            message: "Give the task's `id`, or its exact `title`. `list_tasks` lists both.",
          });
        }
        const removed = yield* orchestrator.removeUserTask(yield* caller, {
          ...(id === undefined ? {} : { id }),
          ...(title === undefined ? {} : { title }),
        });
        return { removed };
      }),

      project_run: Effect.fn("Bus.project_run")(function* (request) {
        return yield* orchestrator.projectRun(yield* caller, request);
      }),

      push: Effect.fn("Bus.push")(function* (request) {
        return yield* pushes.push(yield* caller, request);
      }),
    });
  }),
);

/** What one entry's content reads as, dropped when the entry doesn't read as a task. */
const tasksOf = (entry: TaskEntry): ReadonlyArray<(typeof TaskSummary)["Type"]> => {
  const task = entry.task;
  if (Array.isArray(task) || typeof task !== "object" || task === null) return [];
  const object = task as Record<string, Schema.Json>;
  const { title } = object;
  const text = (key: string) => {
    const value = object[key];
    return typeof value === "string" ? value : undefined;
  };
  const time = (key: string) => {
    const value = object[key];
    return typeof value === "number" ? value : undefined;
  };
  if (typeof title !== "string") return [];
  const note = text("note");
  const folder = text("folder");
  const createdAt = time("createdAt");
  const doneAt = time("doneAt");
  return [
    {
      id: entry.id,
      title,
      updatedAt: entry.updatedAt,
      ...(note === undefined ? {} : { note }),
      ...(folder === undefined ? {} : { folder }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(doneAt === undefined ? {} : { doneAt }),
    },
  ];
};
