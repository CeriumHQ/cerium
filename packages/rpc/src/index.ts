import {
  AccessMode,
  AccountDrafts,
  AccountState,
  AccountTasks,
  AccountThreads,
  ConnectedAssistant,
  AgentId,
  AgentInfo,
  Attachment,
  CapabilityManifest,
  ComputerUseStatus,
  DeviceId,
  DeviceName,
  DraftEntry,
  EpochMillis,
  FromUser,
  HarnessStatus,
  ImageData,
  HistoryRequest,
  HistoryPage,
  CloudHistoryPage,
  CloudThreadStateView,
  ThreadStateView,
  LenientArray,
  LiveEventDelivery,
  LiveUiEvent,
  LoginProgress,
  Mention,
  ModelInfo,
  ModelSpeed,
  NotificationKind,
  NonNegativeInt,
  ProjectInfo,
  PushSubscriptionInfo,
  LimitPolicy,
  ProviderId,
  QuestionResponse,
  ReasoningEffort,
  RemoteThreadActionKind,
  RestorePreview,
  Settings,
  SettingsPatch,
  SkillInfo,
  SpendEdges,
  SpendReport,
  TaskEntry,
  Team,
  ThreadId,
  ThreadInfo,
  ThreadMode,
  ThreadNotification,
  ThreadOverview,
  ThreadOverviews,
  ThreadOverviewUpdate,
  ThreadRef,
  TurnFilesReverted,
  UiEvent,
  UiEvents,
  UsageSnapshot,
  WorkspaceEntry,
  WorktreeChanges,
  WorkspaceChoice,
  CheckoutInfo,
  SourceControlCommand,
  SourceControlResult,
  ReadEntry,
} from "@cerium/protocol";
import { Schema } from "effect";
import { Rpc, RpcGroup, RpcMessage } from "effect/rpc";

import { RemoteUpdates, UpdateCommand } from "./updates.ts";
import { BrowserHostRpcs } from "./browser.ts";
import { CeriumError } from "./error.ts";
import {
  FileBytes,
  FileDiff,
  FileListing,
  FilePreview,
  FileStatuses,
  FilesChanged,
  FolderBrowse,
} from "./files.ts";
import { GitRpcs } from "./git.ts";
import { GitBranchRpcs } from "./gitBranches.ts";
import { AutomationRpcs } from "./automations.ts";
import { GitHubRpcs } from "./github.ts";
import { HubRpcs } from "./hub.ts";
import { IssueRpcs } from "./githubIssues.ts";
import { CloneEvent, CommitDetail, CommitPage } from "./history.ts";
import { ImportRpcs } from "./imports.ts";
import { PushRpcs } from "./pushes.ts";
import { ReviewRpcs } from "./reviews.ts";
import { ScriptRpcs, TeardownReport } from "./scripts.ts";
import { CommandTerminal, TerminalRpcs, TerminalSize } from "./terminal.ts";

export * from "./automations.ts";
export * from "./browser.ts";
export * from "./files.ts";
export * from "./git.ts";
export * from "./gitBranches.ts";
export * from "./github.ts";
export * from "./hub.ts";
export * from "./githubIssues.ts";
export * from "./history.ts";
export * from "./imports.ts";
export * from "./pushes.ts";
export * from "./reviews.ts";
export * from "./scripts.ts";
export * from "./terminal.ts";
export * from "./updates.ts";

// The contract between the UI and the backend, served over a localhost WebSocket. Payloads and
// results are protocol schemas, so both sides validate them. Lists of threads and events skip what
// the reading side's version can't read.

/**
 * The version of this contract. Changes only add: a new RPC, or an optional field. Bump it with each
 * addition a client relies on, so a client driving another machine knows what that machine's backend
 * offers.
 */
export const FORK_THREAD_RPC_VERSION = 53;
export const MEDIA_RANGE_RPC_VERSION = 54;
export const PER_FILE_TURN_REVERT_RPC_VERSION = 55;
export const HUB_INSTRUCTIONS_RPC_VERSION = 56;
/** Settings' `disabledProviders`: the harnesses the user turned off. */
export const DISABLED_PROVIDERS_RPC_VERSION = 57;
export const REMOTE_UPDATES_RPC_VERSION = 58;
export const MOVE_CHAT_TO_WORK_RPC_VERSION = 59;
export const OPTIONAL_PROJECT_RPC_VERSION = 60;
export const IMAGE_CHUNKS_RPC_VERSION = 61;
/** `SubmitSignInCode`, and `SigningIn`'s `handoff`: finishing a manual sign-in from the UI or CLI. */
export const SIGN_IN_CODE_RPC_VERSION = 62;
/** `BrowseFolders` and `CreateFolder`: the folder browser that chooses a project on the host. */
export const BROWSE_FOLDERS_RPC_VERSION = 63;
/** Settings' `teams`, and `CreateThread`'s `team`: role-based teams of models on one thread. */
export const TEAMS_RPC_VERSION = 64;
/** `DiscordPresenceAvailable`: whether this device can offer Discord Rich Presence. */
export const DISCORD_PRESENCE_RPC_VERSION = 65;
/** Settings' `followups`: whether composer autocomplete may ask another harness's model. */
export const FOLLOWUP_SETTINGS_RPC_VERSION = 66;
export const RPC_VERSION = FOLLOWUP_SETTINGS_RPC_VERSION;
export const SCOPED_EVENTS_RPC_VERSION = 50;

/** Status readers send the provider ids their schema can decode. */
export const HARNESS_PROVIDERS_HEADER = "x-cerium-harness-providers";

/** Which of a harness's own commands `RunHarnessCommand` runs. */
export const HarnessCommand = Schema.Literals(["login", "update"]);
export type HarnessCommand = typeof HarnessCommand.Type;

/** The oldest backend this UI can drive on another machine. */
export const MIN_RPC_VERSION = 1;

/**
 * What a tunnel to another machine says first (`openTunnel`'s `hello`): an RPC ping, which every
 * backend answers with one pong, so the tunnel opens only once the machine is there.
 */
export const TUNNEL_HELLO = JSON.stringify(RpcMessage.constPing);

/** A partial reply from the machine can answer a pending liveness check while its data keeps arriving. */
export const RPC_TUNNEL = { hello: TUNNEL_HELLO, progressPong: JSON.stringify(RpcMessage.constPong) };

/**
 * The subprotocol a desktop's backend answers `/remote` with when it refuses the machine asked
 * for, then closing the socket with why: a browser can't read a refused handshake's body. Its UI
 * offers it after `REMOTE_PROTOCOL`, which every backend picks otherwise; one that predates it
 * refuses before the upgrade, as before.
 */
export const REMOTE_REFUSED_PROTOCOL = "cerium.remote-refused";
/** What `/remote` speaks once open: the UI's RPC, as on its own backend. */
export const REMOTE_PROTOCOL = "cerium.rpc";

export { CeriumError };

/** An artifact as the artifacts panel lists it: its page and where in which thread it was drawn. */
export const ListedArtifact = Schema.Struct({
  threadId: ThreadId,
  /** The message that holds it. */
  messageId: Schema.String,
  /** When that message was completed. */
  at: EpochMillis,
  code: Schema.String,
});
export type ListedArtifact = typeof ListedArtifact.Type;

// Shared with Cerium's relay, which keeps a copy of every thread.
export { ThreadOverview, UiEvent };

export const CreateThreadPayload = Schema.Struct({
  title: Schema.String,
  mode: ThreadMode,
  /** Work threads without `cwd` start in the backend user's home directory since RPC_VERSION 60. */
  cwd: Schema.optionalKey(Schema.NonEmptyString),
  /** A work thread runs in a git worktree of its own. Since `RPC_VERSION` 7. */
  worktree: Schema.optionalKey(Schema.Boolean),
  workspace: Schema.optionalKey(WorkspaceChoice),
  /**
   * The same for each thread one message starts with several models (multi agent), which the
   * sidebar shows as one run. Since `RPC_VERSION` 25; an older backend leaves the threads apart.
   */
  runId: Schema.optionalKey(Schema.NonEmptyString),
  /** What the thread does when its harness's limit runs out. Since `RPC_VERSION` 41. */
  onLimit: Schema.optionalKey(LimitPolicy),
  /**
   * The team the thread starts with; `lead` is its lead role's model. Since `RPC_VERSION` 64; an older
   * backend starts the lead alone.
   */
  team: Schema.optionalKey(Team),
  lead: Schema.Struct({
    provider: ProviderId,
    model: Schema.NonEmptyString,
    effort: Schema.optionalKey(ReasoningEffort),
    /** The lead starts on Auto, where the effort router is on. Since `RPC_VERSION` 23. */
    autoEffort: Schema.optionalKey(Schema.Boolean),
    /** Since `RPC_VERSION` 35; an older backend starts the lead at its harness's default speed. */
    speed: Schema.optionalKey(ModelSpeed),
    access: AccessMode,
  }),
});
export type CreateThreadPayload = typeof CreateThreadPayload.Type;

const ForkPointFields = {
  threadId: ThreadId,
  /** The turn id, or its input event or a delivered message id for older turns. */
  turn: Schema.NonEmptyString,
};
export const ForkThreadPayload = Schema.Struct({
  ...ForkPointFields,
  workspace: Schema.optionalKey(Schema.Literals(["current", "worktree"])),
  harness: Schema.optionalKey(ProviderId),
  model: Schema.optionalKey(Schema.NonEmptyString),
});
export type ForkThreadPayload = typeof ForkThreadPayload.Type;

export const MoveChatToWorkPayload = Schema.Struct({
  threadId: ThreadId,
  cwd: Schema.NonEmptyString,
  worktree: Schema.optionalKey(Schema.Boolean),
  workspace: Schema.optionalKey(WorkspaceChoice),
  lead: Schema.Struct({
    provider: ProviderId,
    model: Schema.NonEmptyString,
    effort: Schema.optionalKey(ReasoningEffort),
    autoEffort: Schema.optionalKey(Schema.Boolean),
    speed: Schema.optionalKey(ModelSpeed),
    access: AccessMode,
  }),
  implement: Schema.optionalKey(
    Schema.Struct({
      message: Schema.optionalKey(Schema.String),
      note: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type MoveChatToWorkPayload = typeof MoveChatToWorkPayload.Type;

/** How a machine protects a stored secret: OS keychain/DPAPI, or a user-only (0600) plain file. */
export const SecretProtection = Schema.Literals(["encrypted", "file"]);
export type SecretProtection = typeof SecretProtection.Type;

/**
 * The effort router's key and what it has spent. The key is never sent back: only its last four
 * characters, so the user can tell which one is saved.
 */
export const EffortRouterStatus = Schema.Struct({
  key: Schema.optionalKey(Schema.Struct({ last4: Schema.String })),
  /** How this machine protects the saved key; absent from backends that predate reporting it. */
  protection: Schema.optionalKey(SecretProtection),
  /** What the router's decisions cost since the start of this month, in the machine's time zone. */
  monthUsd: Schema.Finite,
  /** Current calendar month's spending extrapolated at its elapsed usage rate. */
  projectedMonthUsd: Schema.optionalKey(Schema.Finite),
  /** The agent machine's next calendar-month boundary, for refreshing an open settings page. */
  monthEndsAt: Schema.optionalKey(Schema.Finite),
  totalUsd: Schema.Finite,
});
export type EffortRouterStatus = typeof EffortRouterStatus.Type;

/** A thread whose messages match a search, and the passage around its best match in pieces. */
export const ThreadMatch = Schema.Struct({
  threadId: ThreadId,
  /** The matched words are the pieces marked `match`. */
  passage: Schema.Array(Schema.Struct({ text: Schema.String, match: Schema.Boolean })),
});
export type ThreadMatch = typeof ThreadMatch.Type;

/**
 * What a machine serves its own UI and, through tunnels, the account's other devices: its threads,
 * projects, harnesses and settings.
 */
export const MachineRpcs = RpcGroup.make(
  Rpc.make("WatchDesktopUpdates", { success: Schema.NullOr(RemoteUpdates), stream: true }),
  Rpc.make("RunDesktopUpdate", {
    payload: { deviceId: DeviceId, command: UpdateCommand },
    error: CeriumError,
  }),
  Rpc.make("SourceControl", {
    payload: {
      threadId: ThreadId,
      command: SourceControlCommand,
      /** A GitHub refresh can reuse the checkout status until a file change or foreground read. */
      refreshCheckout: Schema.optionalKey(Schema.Boolean),
    },
    success: SourceControlResult,
    error: CeriumError,
  }),
  Rpc.make("RelatedWorkThreads", {
    payload: { url: Schema.NonEmptyString },
    success: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, active: Schema.Boolean })),
    error: CeriumError,
  }),
  Rpc.make("ListCheckouts", {
    payload: { root: Schema.NonEmptyString },
    success: Schema.Array(CheckoutInfo),
    error: CeriumError,
  }),
  Rpc.make("ListThreads", { success: ThreadOverviews, error: CeriumError }),
  /** A full snapshot, then only changed/removed overviews. Since RPC_VERSION 46. */
  Rpc.make("WatchThreadOverviews", { success: ThreadOverviewUpdate, stream: true, error: CeriumError }),
  /** Bounded compact history and durable reconnect catch-up. Since RPC_VERSION 45. */
  Rpc.make("ThreadHistory", {
    payload: { threadId: ThreadId, page: HistoryRequest },
    success: HistoryPage,
    error: CeriumError,
  }),
  /** The state shown alongside the transcript. Since RPC_VERSION 50. */
  Rpc.make("ThreadState", {
    payload: { threadId: ThreadId, view: ThreadStateView },
    success: UiEvents,
    error: CeriumError,
  }),
  /** Search text and rewind markers, paged without tool payloads. Since RPC_VERSION 45. */
  Rpc.make("ThreadMessagePage", {
    payload: { agentId: AgentId, before: Schema.optionalKey(Schema.Int) },
    success: CloudHistoryPage,
    error: CeriumError,
  }),
  Rpc.make("ThreadEvents", {
    payload: {
      threadId: ThreadId,
      /**
       * Leaves out the images of tool outputs, each as a reference `ToolImage` reads (see
       * `withoutImages` in @cerium/protocol). Since `RPC_VERSION` 12; an older machine sends them.
       */
      withoutImages: Schema.optionalKey(Schema.Boolean),
      /**
       * Adds each reply still streaming as one delta holding its text so far, which a reader opening
       * the thread mid-reply needs (see `threadEvents` in @cerium/orchestrator). An older machine
       * leaves it out, and its deltas carry no `offset`.
       */
      streamed: Schema.optionalKey(Schema.Boolean),
    },
    success: UiEvents,
    error: CeriumError,
  }),
  /** An image `ThreadEvents` left out: the `index`th of a tool call's output. Since `RPC_VERSION` 12. */
  Rpc.make("ToolImage", {
    payload: { threadId: ThreadId, callId: Schema.NonEmptyString, index: Schema.Int },
    success: ImageData,
    error: CeriumError,
  }),
  /**
   * Every agent's events as they happen, streaming deltas included; one of a kind the UI's version
   * doesn't know arrives as `undefined`.
   */
  Rpc.make("WatchEvents", { success: LiveUiEvent, stream: true }),
  /** All threads' live activity, without text deltas. Since RPC_VERSION 50. */
  Rpc.make("WatchActivity", { success: LiveEventDelivery, stream: true }),
  /** One thread's live events, including text deltas. Since RPC_VERSION 50. */
  Rpc.make("WatchThreadEvents", {
    payload: { threadId: ThreadId },
    success: LiveEventDelivery,
    stream: true,
  }),
  Rpc.make("CreateThread", {
    payload: CreateThreadPayload,
    success: Schema.Struct({ thread: ThreadInfo, lead: AgentInfo }),
    error: CeriumError,
  }),
  /** Starts a sibling with the lead's conversation through the selected turn. Since RPC_VERSION 53. */
  Rpc.make("ForkThread", {
    payload: ForkThreadPayload,
    success: Schema.Struct({ thread: ThreadInfo, lead: AgentInfo }),
    error: CeriumError,
  }),
  /** Moves an existing chat thread into a project as a work thread, optionally starting implementation. Since RPC_VERSION 59. */
  Rpc.make("MoveChatToWork", {
    payload: MoveChatToWorkPayload,
    success: Schema.Struct({ thread: ThreadInfo, lead: AgentInfo }),
    error: CeriumError,
  }),
  /** Whether the selected turn has an end-of-turn checkpoint. Since RPC_VERSION 53. */
  Rpc.make("PreviewForkThread", {
    payload: ForkPointFields,
    success: Schema.Struct({ snapshot: Schema.Boolean }),
    error: CeriumError,
  }),
  /** A message needs text, attachments or both. */
  Rpc.make("SendMessage", {
    payload: {
      agentId: AgentId,
      text: Schema.String,
      attachments: Schema.optionalKey(Schema.Array(Attachment)),
      mentions: Schema.optionalKey(Schema.Array(Mention)),
    },
    error: CeriumError,
  }),
  /**
   * Sends a new version of one of the user's earlier messages to a lead: the conversation goes back
   * to before `messageId`, keeping what it replaces to look back on, and goes on from this one.
   * Since `RPC_VERSION` 11.
   */
  Rpc.make("EditMessage", {
    payload: {
      agentId: AgentId,
      messageId: Schema.NonEmptyString,
      text: Schema.String,
      attachments: Schema.optionalKey(Schema.Array(Attachment)),
      mentions: Schema.optionalKey(Schema.Array(Mention)),
    },
    error: CeriumError,
  }),
  /**
   * What restoring a lead's thread to before one of the user's messages would undo, to show before
   * it happens. Since `RPC_VERSION` 11.
   */
  Rpc.make("PreviewRestore", {
    payload: { agentId: AgentId, messageId: Schema.NonEmptyString },
    success: RestorePreview,
    error: CeriumError,
  }),
  /**
   * Restores a lead's thread to before one of the user's messages: its conversation, its agents and
   * the files they changed since. Answers with the message, for the user to send again or change.
   * Since `RPC_VERSION` 11.
   */
  Rpc.make("RestoreBefore", {
    payload: { agentId: AgentId, messageId: Schema.NonEmptyString },
    success: FromUser,
    error: CeriumError,
  }),
  /**
   * Puts the files one of an agent's turns changed (its `TurnFilesChanged`) back as they were before
   * it, or as it left them again; files changed since stay as they are. Since `RPC_VERSION` 19.
   */
  Rpc.make("RevertTurnFiles", {
    payload: {
      agentId: AgentId,
      turnId: Schema.NonEmptyString,
      direction: Schema.Literals(["undone", "redone"]),
      /** When present, limits the request to these turn files. Since RPC_VERSION 55. */
      paths: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    },
    success: TurnFilesReverted,
    error: CeriumError,
  }),
  /**
   * Switches a thread's lead to another model of its harness, or another effort or speed, from its next
   * turn. Refused where `HarnessManifests` says the harness can't switch.
   */
  Rpc.make("SwitchModel", {
    payload: {
      agentId: AgentId,
      model: Schema.NonEmptyString,
      effort: Schema.optionalKey(ReasoningEffort),
      /**
       * Puts the agent on Auto (`true`) or takes it off (`false`); absent leaves it as it is, unless
       * `effort` is given, which takes it off. Since `RPC_VERSION` 23.
       */
      autoEffort: Schema.optionalKey(Schema.Boolean),
      /** Absent for the same model keeps its speed. Since `RPC_VERSION` 35. */
      speed: Schema.optionalKey(ModelSpeed),
    },
    success: AgentInfo,
    error: CeriumError,
  }),
  /**
   * Hands a thread's lead to a model of another harness: a running turn stops, and a new session
   * starts there, told the conversation so far with its next turn. Only conversation text crosses
   * over. Since `RPC_VERSION` 32.
   */
  Rpc.make("HandOffLead", {
    payload: {
      agentId: AgentId,
      provider: ProviderId,
      model: Schema.NonEmptyString,
      effort: Schema.optionalKey(ReasoningEffort),
      autoEffort: Schema.optionalKey(Schema.Boolean),
      /** Since `RPC_VERSION` 35. */
      speed: Schema.optionalKey(ModelSpeed),
    },
    success: AgentInfo,
    error: CeriumError,
  }),
  /**
   * What a window holds of its user's tasks (the rail's Tasks), as the machine's agents' tools
   * `list_tasks`, `add_task` and `remove_task` see them, sent when it changes and once connected.
   * Since `RPC_VERSION` 33.
   */
  Rpc.make("SyncUserTasks", { payload: { tasks: Schema.Array(TaskEntry) }, error: CeriumError }),
  Rpc.make("RespondToPermission", {
    payload: {
      agentId: AgentId,
      requestId: Schema.NonEmptyString,
      decision: Schema.Literals(["allow", "deny"]),
      scope: Schema.Literals(["once", "session"]),
    },
    error: CeriumError,
  }),
  /** Answers or dismisses a question an agent asked with `ask_user`. Since `RPC_VERSION` 5. */
  Rpc.make("AnswerQuestion", {
    payload: {
      agentId: AgentId,
      requestId: Schema.NonEmptyString,
      response: QuestionResponse,
    },
    error: CeriumError,
  }),
  Rpc.make("ResolveSpawnApproval", {
    payload: {
      requestId: Schema.NonEmptyString,
      decision: Schema.Literals(["allow", "deny"]),
      replacement: Schema.optionalKey(Schema.Struct({ provider: ProviderId, model: Schema.NonEmptyString })),
    },
    error: CeriumError,
  }),
  Rpc.make("InterruptAgent", {
    payload: { agentId: AgentId, includeChildren: Schema.optionalKey(Schema.Boolean) },
    error: CeriumError,
  }),
  /**
   * Hands a lead the user's messages waiting behind its turn now, interrupting the turn instead of
   * waiting for its next step. Since `RPC_VERSION` 19.
   */
  Rpc.make("SteerAgent", { payload: { agentId: AgentId }, error: CeriumError }),
  /**
   * Asks the agent's harness to compact its conversation now, as a turn of its own, where its manifest
   * offers `compact`. Refused while the agent is working. Since `RPC_VERSION` 28.
   */
  Rpc.make("CompactAgent", { payload: { agentId: AgentId }, error: CeriumError }),
  /**
   * Stops one of the agent's background tasks, by the id its `BackgroundTasksChanged` gave it, where
   * the task is `stoppable`. Since `RPC_VERSION` 48.
   */
  Rpc.make("StopBackgroundTask", {
    payload: { agentId: AgentId, taskId: Schema.NonEmptyString },
    error: CeriumError,
  }),
  /**
   * Answers a question about a thread from its lead's conversation, even mid-turn, and keeps nothing:
   * no event, no message in the lead's session, no effect on its turn. `earlier` holds the side
   * questions already asked in the same pop-over, so a follow-up has them. Since `RPC_VERSION` 44.
   */
  Rpc.make("AskSideQuestion", {
    payload: {
      agentId: AgentId,
      question: Schema.NonEmptyString,
      earlier: Schema.optionalKey(
        Schema.Array(Schema.Struct({ question: Schema.String, answer: Schema.String })),
      ),
    },
    success: Schema.String,
    error: CeriumError,
  }),
  /**
   * Takes back one of the user's messages still queued for a lead. Answers false when the agent has
   * already taken it. Since `RPC_VERSION` 26.
   */
  Rpc.make("WithdrawMessage", {
    payload: { agentId: AgentId, messageId: Schema.NonEmptyString },
    success: Schema.Boolean,
    error: CeriumError,
  }),
  /** One optional draft for the open composer after its lead finishes. Since RPC_VERSION 51. */
  Rpc.make("SuggestFollowup", {
    payload: { threadId: ThreadId, agentId: AgentId, afterSeq: NonNegativeInt },
    success: Schema.NullOr(Schema.String),
    error: CeriumError,
  }),
  Rpc.make("StopAgent", { payload: { agentId: AgentId }, error: CeriumError }),
  /**
   * Stops all of a thread's work: interrupts every agent's turn and denies what waits on the user.
   * Answers with how many working agents it stopped and how many requests it denied. Since
   * `RPC_VERSION` 10.
   */
  Rpc.make("StopThread", {
    payload: { threadId: ThreadId },
    success: Schema.Struct({ agents: Schema.Number, approvals: Schema.Number }),
    error: CeriumError,
  }),
  /** The title is trimmed and must be 1 to 80 characters. */
  Rpc.make("RenameThread", {
    payload: { threadId: ThreadId, title: Schema.String },
    success: ThreadInfo,
    error: CeriumError,
  }),
  /**
   * Archiving hides a thread until it is restored; refused while its agents work or wait on the user.
   * Since RPC_VERSION 48, durable workspaces stay on disk until explicit cleanup. On older machines,
   * a thread's worktree goes with it, refused while it holds work its base doesn't (`WorktreeChanges`)
   * unless `discardWork` (since `RPC_VERSION` 7); restoring puts it back. The project's teardown
   * runs in the worktree first, and one that fails doesn't stop the archiving: the thread comes back
   * with the `teardown` report (since `RPC_VERSION` 39).
   */
  Rpc.make("SetThreadArchived", {
    payload: {
      threadId: ThreadId,
      archived: Schema.Boolean,
      discardWork: Schema.optionalKey(Schema.Boolean),
    },
    success: Schema.Struct({ ...ThreadInfo.fields, teardown: Schema.optionalKey(TeardownReport) }),
    error: CeriumError,
  }),
  /**
   * Starts a thread that goes on from `threadId` in its folder and worktree, with a lead on the same
   * harness and model, and archives the old one; refused while its agents work or wait on the user.
   * Answers with the new thread and `brief`, the first message Cerium wrote for it from the old
   * thread's events and git, without asking a model, for the user to edit and send. Since `RPC_VERSION` 41.
   */
  Rpc.make("ContinueThread", {
    payload: { threadId: ThreadId },
    success: Schema.Struct({ thread: ThreadInfo, lead: AgentInfo, brief: Schema.String }),
    error: CeriumError,
  }),
  /**
   * Puts a thread off until `until`, when it comes back to the inbox; without `until` it comes back
   * now. Archiving a thread ends its wait. Since `RPC_VERSION` 24.
   */
  Rpc.make("SetThreadLater", {
    payload: { threadId: ThreadId, until: Schema.optionalKey(EpochMillis) },
    success: ThreadInfo,
    error: CeriumError,
  }),
  /**
   * Sets what a thread does when its harness's limit runs out; without `policy` it follows the
   * setting for all threads again. Since `RPC_VERSION` 41.
   */
  Rpc.make("SetThreadOnLimit", {
    payload: { threadId: ThreadId, policy: Schema.optionalKey(LimitPolicy) },
    success: ThreadInfo,
    error: CeriumError,
  }),
  /**
   * Deletes a thread and everything in it for good, its worktree too; refused while its agents work
   * or wait on the user, and, without `discardWork`, while its worktree holds unmerged work. The
   * project's teardown runs in the worktree first; one that fails is reported, not a reason to keep
   * the thread (since `RPC_VERSION` 39).
   */
  Rpc.make("DeleteThread", {
    payload: { threadId: ThreadId, discardWork: Schema.optionalKey(Schema.Boolean) },
    success: Schema.UndefinedOr(TeardownReport),
    error: CeriumError,
  }),
  /** What a thread's worktree holds that its base doesn't; none without one. Since `RPC_VERSION` 7. */
  Rpc.make("WorktreeChanges", {
    payload: { threadId: ThreadId },
    success: WorktreeChanges,
    error: CeriumError,
  }),
  /**
   * The threads of one mode whose messages, the user's or the agents', hold every word of `query`,
   * best match first, for the thread search.
   */
  Rpc.make("SearchThreads", {
    payload: { query: Schema.String, mode: ThreadMode },
    success: Schema.Array(ThreadMatch),
    error: CeriumError,
  }),
  Rpc.make("HarnessStatuses", { success: LenientArray(HarnessStatus) }),
  /** What each installed adapter's harness can do; ones this version can't read are skipped. */
  Rpc.make("HarnessManifests", { success: LenientArray(CapabilityManifest) }),
  /**
   * The usage limits of each harness signed in with a subscription: the last reading at once, then
   * each change as the harnesses are read again (on subscribing, after their turns end, and every few
   * minutes). Harnesses without one are left out. Since `RPC_VERSION` 6.
   */
  Rpc.make("WatchSubscriptionUsage", { success: UsageSnapshot, stream: true }),
  /**
   * What the agents of this machine's threads used between the first and last of `edges`, in tokens
   * and in the cost harnesses reported, cut at each edge. Since `RPC_VERSION` 9.
   */
  Rpc.make("SpendReport", { payload: { edges: SpendEdges }, success: SpendReport, error: CeriumError }),
  /**
   * Runs a harness's own browser sign-in (status `browserLogin`). Unsubscribing cancels it; the
   * harness's SDK keeps the credential and Cerium never sees it.
   */
  Rpc.make("LoginHarness", {
    payload: { provider: ProviderId },
    success: LoginProgress,
    stream: true,
    error: CeriumError,
  }),
  /**
   * Runs a harness's own command in a terminal of no thread (`CommandTerminal`): `login`, its sign-in
   * command while it's signed out, or `update`, its `updateCommand`. The harness keeps whatever the
   * command creates. Since `RPC_VERSION` 20.
   */
  Rpc.make("RunHarnessCommand", {
    payload: { provider: ProviderId, action: HarnessCommand, size: TerminalSize },
    success: CommandTerminal,
    error: CeriumError,
  }),
  /** The models one provider's harness offers; refused while that harness isn't usable. */
  Rpc.make("ListModels", {
    payload: { provider: ProviderId },
    success: Schema.Array(ModelInfo),
    error: CeriumError,
  }),
  /** Files and folders in `cwd` matching `query`, for the message box's `@` list. */
  Rpc.make("SearchWorkspace", {
    payload: { cwd: Schema.NonEmptyString, query: Schema.String },
    success: Schema.Array(WorkspaceEntry),
    error: CeriumError,
  }),
  /** The skills a provider's harness offers in `cwd` (its home folder without one), for `$`. */
  Rpc.make("ListSkills", {
    payload: { provider: ProviderId, cwd: Schema.optionalKey(Schema.NonEmptyString) },
    success: Schema.Array(SkillInfo),
    error: CeriumError,
  }),
  /** Keeps a pasted file that has no path of its own; `data` is base64. */
  Rpc.make("SaveAttachment", {
    payload: { name: Schema.String, mediaType: Schema.String, data: Schema.String },
    success: Attachment,
    error: CeriumError,
  }),
  /**
   * An artifact drawn as a PNG to keep, as a page of its own in the user's theme, at twice `width`
   * in pixels; rendered in a browser on the machine.
   */
  Rpc.make("RenderArtifact", {
    payload: {
      html: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(5_000_000)),
      width: Schema.Int.check(Schema.isBetween({ minimum: 280, maximum: 2000 })),
      mode: Schema.Literals(["dark", "light"]),
      variables: Schema.Record(Schema.String, Schema.String),
    },
    success: ImageData,
    error: CeriumError,
  }),
  /**
   * The artifacts lead agents drew in the threads of a project (the folder, or worktrees of it),
   * newest first.
   */
  Rpc.make("ListArtifacts", {
    payload: { folder: Schema.NonEmptyString },
    success: Schema.Array(ListedArtifact),
    error: CeriumError,
  }),
  /** One base64 image in bounded pieces, usable by both the gallery and artifact exports. */
  Rpc.make("ImageChunks", {
    payload: Schema.Union([
      Schema.Struct({ path: Schema.NonEmptyString }),
      Schema.Struct({ threadId: ThreadId, callId: Schema.NonEmptyString, index: Schema.Int }),
    ]),
    success: ImageData,
    stream: true,
    error: CeriumError,
  }),
  /** An image file's bytes, for showing attachments and images agents read. */
  Rpc.make("ReadImage", {
    payload: { path: Schema.NonEmptyString },
    success: ImageData,
    error: CeriumError,
  }),
  /** The folders the composer offers to work in, most recently used first. */
  Rpc.make("ListProjects", { success: Schema.Array(ProjectInfo), error: CeriumError }),
  /** Saves a folder as a project, or marks a saved one as just used. */
  Rpc.make("SaveProject", {
    payload: { path: Schema.NonEmptyString },
    success: ProjectInfo,
    error: CeriumError,
  }),
  /**
   * The folders inside `path` on the host, for choosing a project there; the home folder when `path` is
   * absent or empty. `~` stands for home. Since `BROWSE_FOLDERS_RPC_VERSION`.
   */
  Rpc.make("BrowseFolders", {
    payload: { path: Schema.optionalKey(Schema.String) },
    success: FolderBrowse,
    error: CeriumError,
  }),
  /** Makes a folder named `name` inside `parent`, resolving with its path. Since `BROWSE_FOLDERS_RPC_VERSION`. */
  Rpc.make("CreateFolder", {
    payload: { parent: Schema.NonEmptyString, name: Schema.NonEmptyString },
    success: Schema.Struct({ path: Schema.NonEmptyString }),
    error: CeriumError,
  }),
  /** Forgets a project; threads that ran in it keep their folder. */
  Rpc.make("RemoveProject", { payload: { path: Schema.NonEmptyString }, error: CeriumError }),
  /** The branch checked out in a work thread's folder, or the short commit when detached; none outside git. */
  Rpc.make("GitBranch", {
    payload: { cwd: Schema.NonEmptyString },
    success: Schema.Struct({ branch: Schema.optionalKey(Schema.NonEmptyString) }),
  }),
  /**
   * One level of a folder inside a work thread's folder `root`, for the file explorer. `dir` is
   * relative to `root`, "" for `root` itself. Refused for anything outside `root`.
   */
  Rpc.make("ListFiles", {
    payload: { root: Schema.NonEmptyString, dir: Schema.String },
    success: FileListing,
    error: CeriumError,
  }),
  /** Which files under `root` differ from the last commit, as git sees them. */
  Rpc.make("FileStatuses", {
    payload: { root: Schema.NonEmptyString },
    success: FileStatuses,
    error: CeriumError,
  }),
  /** A file under `root` as the viewer shows it: its text up to a size, its kind of media, or neither. */
  Rpc.make("ReadFile", {
    payload: {
      root: Schema.NonEmptyString,
      path: Schema.NonEmptyString,
      /** This viewer can open a media file larger than the whole-file read limit. */
      streamMedia: Schema.optionalKey(Schema.Boolean),
    },
    success: FilePreview,
    error: CeriumError,
  }),
  /**
   * A file's bytes under `root`, in pieces small enough for the relay, for the viewer to play or show
   * a `Media` file. Refused past a size the viewer can hold.
   */
  Rpc.make("ReadFileBytes", {
    payload: {
      root: Schema.NonEmptyString,
      path: Schema.NonEmptyString,
      range: Schema.optionalKey(
        Schema.Struct({
          offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          length: Schema.Int.check(Schema.isGreaterThan(0)),
        }),
      ),
    },
    success: FileBytes,
    stream: true,
    error: CeriumError,
  }),
  /**
   * A changed file against the last commit; `from` is where it was before it was renamed, `context`
   * how many unchanged lines surround each change (3 when absent; a large number shows the whole file).
   */
  Rpc.make("DiffFile", {
    payload: {
      root: Schema.NonEmptyString,
      path: Schema.NonEmptyString,
      from: Schema.optionalKey(Schema.NonEmptyString),
      context: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    },
    success: FileDiff,
    error: CeriumError,
  }),
  /**
   * A page of the commits on the branch checked out in `root`, newest first, from `offset`; with a
   * `query`, only those whose message or author holds it, ignoring case. Since `RPC_VERSION` 17.
   */
  Rpc.make("CommitHistory", {
    payload: {
      root: Schema.NonEmptyString,
      query: Schema.optionalKey(Schema.String),
      offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
    },
    success: CommitPage,
    error: CeriumError,
  }),
  /** One commit of `root`'s branch in full: its message and the files under `root` it changed. Since `RPC_VERSION` 17. */
  Rpc.make("CommitDetail", {
    payload: { root: Schema.NonEmptyString, sha: Schema.NonEmptyString },
    success: CommitDetail,
    error: CeriumError,
  }),
  /**
   * A file one of an agent's turns changed in the work folder `root`, between the snapshots from
   * before and after it (its `TurnFilesChanged`), shaped as `DiffFile` shapes a change against the
   * last commit. Since `RPC_VERSION` 19.
   */
  Rpc.make("TurnDiffFile", {
    payload: {
      root: Schema.NonEmptyString,
      before: Schema.NonEmptyString,
      after: Schema.NonEmptyString,
      path: Schema.NonEmptyString,
      context: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    },
    success: FileDiff,
    error: CeriumError,
  }),
  /**
   * A file a commit changed, against its first parent, shaped as `DiffFile` shapes a change against
   * the last commit. Since `RPC_VERSION` 17.
   */
  Rpc.make("CommitDiffFile", {
    payload: {
      root: Schema.NonEmptyString,
      sha: Schema.NonEmptyString,
      path: Schema.NonEmptyString,
      from: Schema.optionalKey(Schema.NonEmptyString),
      context: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    },
    success: FileDiff,
    error: CeriumError,
  }),
  /**
   * Clones `url` into a new folder named after it, inside `folder`, streaming git's progress until the
   * clone finishes with the folder it made. Since `RPC_VERSION` 17.
   */
  Rpc.make("CloneRepository", {
    payload: { url: Schema.NonEmptyString, folder: Schema.NonEmptyString },
    success: CloneEvent,
    stream: true,
    error: CeriumError,
  }),
  /** Makes `root` a git repository, as `git init` does. Since `RPC_VERSION` 17. */
  Rpc.make("InitRepository", { payload: { root: Schema.NonEmptyString }, error: CeriumError }),
  /**
   * What changes under `root` while it is subscribed to, in batches a moment apart, for keeping the
   * file explorer current. Unsubscribing stops watching.
   */
  Rpc.make("WatchFiles", {
    payload: { root: Schema.NonEmptyString },
    success: FilesChanged,
    stream: true,
    error: CeriumError,
  }),
  /** A project's own icon (its favicon, icon or logo), when it has one where projects keep them. */
  Rpc.make("ProjectIcon", {
    payload: { cwd: Schema.NonEmptyString },
    success: Schema.Struct({ icon: Schema.optionalKey(ImageData) }),
  }),
  Rpc.make("Settings", { success: Settings }),
  /** Changes the given settings; resolves with all of them. */
  Rpc.make("UpdateSettings", { payload: SettingsPatch, success: Settings, error: CeriumError }),
  /** Whether the effort router has a key here, and what it has spent. Since `RPC_VERSION` 23. */
  Rpc.make("EffortRouterStatus", { success: EffortRouterStatus, error: CeriumError }),
  /** Forgets the effort router's key and turns the router off. Since `RPC_VERSION` 23. */
  Rpc.make("RemoveEffortRouterKey", { success: EffortRouterStatus, error: CeriumError }),
  /**
   * Computer use on this machine now and after every change: whether agent-desktop is installed, the
   * system's permission, and which agents are using the computer. Since `RPC_VERSION` 49.
   */
  Rpc.make("WatchComputerUse", { success: ComputerUseStatus, stream: true }),
  /** Installs agent-desktop again after it failed. Since `RPC_VERSION` 49. */
  Rpc.make("InstallComputerUse", { error: CeriumError }),
  /** Opens the system's settings at the permission computer use needs (macOS). Since `RPC_VERSION` 49. */
  Rpc.make("OpenComputerPermissions", { error: CeriumError }),
  /**
   * Ends a thread's use of the computer and refuses its agents until the user next writes in it.
   * Since `RPC_VERSION` 49.
   */
  Rpc.make("StopComputerUse", { payload: { threadId: ThreadId }, error: CeriumError }),
).merge(
  TerminalRpcs,
  ScriptRpcs,
  ImportRpcs,
  PushRpcs,
  ReviewRpcs,
  AutomationRpcs,
  GitBranchRpcs,
  GitRpcs,
  GitHubRpcs,
  IssueRpcs,
  HubRpcs,
);

/**
 * What a device answers its own UI about itself: its Cerium account, the account's threads,
 * and whether its own agents are working. Never served through a tunnel: only a device's own UI
 * signs it in or out and manages the account's devices.
 */
export const DeviceRpcs = RpcGroup.make(
  /** Whether this device can offer Discord Rich Presence. Since `DISCORD_PRESENCE_RPC_VERSION`. */
  Rpc.make("DiscordPresenceAvailable", { success: Schema.Boolean }),
  /** This device's thread ownership, independent of the driven machine. Since RPC_VERSION 46. */
  Rpc.make("WatchLocalThreadOverviews", { success: ThreadOverviewUpdate, stream: true }),
  /** This device's Cerium account now, then every change. */
  Rpc.make("WatchAccount", { success: AccountState, stream: true }),
  /** Starts signing this device in; the UI opens `url`, where the user confirms in their browser. */
  Rpc.make("SignIn", { success: Schema.Struct({ url: Schema.String }), error: CeriumError }),
  Rpc.make("CancelSignIn", {}),
  /**
   * Hands a sign-in waiting on the user the confirmation code its page showed, or the address an
   * older page sent the browser to. A wrong code ends the sign-in. Since `SIGN_IN_CODE_RPC_VERSION`.
   */
  Rpc.make("SubmitSignInCode", {
    payload: { input: Schema.String.check(Schema.isMaxLength(4096)) },
    error: CeriumError,
  }),
  /** Removes this device from the account and forgets its sign-in. */
  Rpc.make("SignOut", { error: CeriumError }),
  Rpc.make("RenameDevice", { payload: { deviceId: DeviceId, name: DeviceName }, error: CeriumError }),
  /** Removes a device from the account, signing it out. */
  Rpc.make("RemoveDevice", { payload: { deviceId: DeviceId }, error: CeriumError }),
  /**
   * The assistants connected to the account from outside Cerium (Grok, ChatGPT and others), and the
   * MCP address the user adds to one to connect it.
   */
  Rpc.make("ListAssistants", {
    success: Schema.Struct({ url: Schema.String, assistants: Schema.Array(ConnectedAssistant) }),
    error: CeriumError,
  }),
  /** Disconnects one of them: its tokens stop working at once. */
  Rpc.make("DisconnectAssistant", { payload: { id: Schema.NonEmptyString }, error: CeriumError }),
  /** Downloads every user-facing record kept in the relay for this account as JSON. */
  Rpc.make("ExportAccountData", { success: Schema.String, error: CeriumError }),
  /** Permanently deletes all synced data in the relay for this account and signs out all devices. */
  Rpc.make("DeleteAccountData", { error: CeriumError }),
  /**
   * Every thread of the account and what has been seen of them, now and after every change.
   * Empty while this device isn't signed in.
   */
  Rpc.make("WatchAccountThreads", { success: AccountThreads, stream: true }),
  /** Another machine's thread, read from the cloud copy: its events without streamed text. */
  Rpc.make("CloudThreadEvents", {
    payload: { machine: DeviceId, threadId: ThreadId },
    success: UiEvents,
    error: CeriumError,
  }),
  Rpc.make("CloudThreadHistory", {
    payload: {
      machine: DeviceId,
      threadId: ThreadId,
      before: Schema.optionalKey(Schema.Int),
      state: Schema.optionalKey(CloudThreadStateView),
    },
    success: CloudHistoryPage,
    error: CeriumError,
  }),
  /** Tells the account's other devices these threads were seen here. */
  Rpc.make("MarkThreadsRead", { payload: { entries: Schema.Array(ReadEntry) }, error: CeriumError }),
  /** Archives, unarchives or deletes a thread on another machine, queuing it if that machine is offline. */
  Rpc.make("RemoteThreadAction", {
    payload: { machine: DeviceId, threadId: ThreadId, action: RemoteThreadActionKind },
    error: CeriumError,
  }),
  /** The account's drafts, now and after every change. Empty, and not ready, while signed out. */
  Rpc.make("WatchAccountDrafts", { success: AccountDrafts, stream: true }),
  /** Shares drafts written, sent or discarded here with the account's other devices. */
  Rpc.make("SaveDrafts", { payload: { drafts: Schema.Array(DraftEntry) }, error: CeriumError }),
  /** The account's tasks, now and after every change. Empty, and not ready, while signed out. */
  Rpc.make("WatchAccountTasks", { success: AccountTasks, stream: true }),
  /** Shares tasks added, changed or deleted here with the account's other devices. */
  Rpc.make("SaveTasks", { payload: { tasks: Schema.Array(TaskEntry) }, error: CeriumError }),
  /**
   * Whether this device's own agents are working, now and after every change; always false for a
   * browser. The shell keeps a desktop awake for them while its window drives another machine.
   */
  Rpc.make("WatchWorking", { success: Schema.Boolean, stream: true }),
  /**
   * Whether this device's window shows, and the thread open in it: nobody is notified about a
   * thread someone is looking at.
   */
  Rpc.make("ReportPresence", {
    payload: { visible: Schema.Boolean, viewing: Schema.optionalKey(ThreadRef) },
  }),
  /** Sends this browser these kinds of push notifications from now on, at its subscription. */
  Rpc.make("SubscribePush", {
    payload: { subscription: PushSubscriptionInfo, kinds: Schema.Array(NotificationKind) },
    error: CeriumError,
  }),
  /** Sends this browser no more push notifications. */
  Rpc.make("UnsubscribePush", { error: CeriumError }),
  /**
   * Each time one of this device's own threads needs the user, finished or failed, once it settled,
   * signed in or not; a desktop shows it natively. Nothing for a browser.
   */
  Rpc.make("WatchNotifications", { success: ThreadNotification, stream: true }),
  /**
   * Checks an OpenRouter key with one decision and saves it for the effort router (encrypted in the
   * system keychain on signed builds, or in a user-only file on unsigned macOS builds and headless
   * hosts). Only a desktop's own window saves one: through the relay the key would pass readable.
   * Refused by a browser.
   */
  Rpc.make("SaveEffortRouterKey", {
    payload: { key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)) },
    success: EffortRouterStatus,
    error: CeriumError,
  }),
).merge(BrowserHostRpcs);

/** A desktop backend's own endpoint, for its own UI: the machine and the device. */
export const CeriumRpcs = MachineRpcs.merge(DeviceRpcs);
