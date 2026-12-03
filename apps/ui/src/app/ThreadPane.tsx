import { ThreadTeamContext } from "../features/teams/teams.ts";
import {
  ADVISOR_ROLE,
  type AgentEvent,
  type AgentId,
  type LimitPolicy,
  type ProviderId,
  type RestorePreview,
  type ThreadId,
} from "@cerium/protocol";
import type { ThreadOverview } from "@cerium/rpc";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Button } from "@base-ui/react/button";
import { ArrowLeft, CircleStop, GitBranch, Pause } from "lucide-react";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import {
  cloudEventsAtom,
  cloudHistoryAtom,
  queueEventsAtom,
  settingsAtom,
  summaryEventsAtom,
  threadEventsAtom,
  webAccountIdAtom,
} from "../backend/atoms.ts";
import { connectionAtom, reconnectNow } from "../backend/client.ts";
import { machineAtom } from "../backend/machine.ts";
import { WEB } from "../backend/target.ts";
import { historyKey, readThreadHistory, saveThreadHistory } from "../web/threadHistory.ts";
import { leadOf, modelLabel, toAgentSummaries, toThreadSummary } from "../backend/view.ts";
import { KeptViews, useKeptHidden, useKeptResult } from "../components/KeptViews.tsx";
import { Reveal } from "../components/Reveal.tsx";
import { ProviderMark } from "../components/ProviderMark.tsx";
import type { AgentActions } from "../features/agents/AgentMenu.tsx";
import { displayState, stateLabel } from "../features/agents/model.ts";
import { ThreadTasks } from "../features/tasks/ThreadTasks.tsx";
import { leadFinished, taskFromMessage, type NewTask } from "../features/tasks/tasks.ts";
import {
  ApprovalTray,
  type AnswerApproval,
  type AnswerQuestion,
  type AnswerSpawn,
} from "../features/agents/ApprovalTray.tsx";
import {
  Composer,
  type ComposerCommands,
  type ComposerOutbox,
  type OutgoingMessage,
  type ThreadSetup,
} from "../features/composer/Composer.tsx";
import { sentPrompts } from "../features/composer/promptHistory.ts";
import type { AskSide } from "../features/composer/SideQuestion.tsx";
import type { Followup } from "../features/composer/followup.ts";
import { draftProjectFolder, hasContent, segmentsOf } from "../features/composer/draft.ts";
import { draftAtom, draftsAtom, draftStartAtom, startedNow, withDraft } from "../features/composer/drafts.ts";
import { NewThreadStarts } from "../features/composer/NewThreadStarts.tsx";
import {
  cancelMessage,
  LOCAL_MACHINE,
  outboxKey,
  outboxMachine,
  queueMessage,
  restoreToDraft,
  retryMessage,
  shouldQueue,
  threadOutboxAtom,
} from "../features/composer/outbox.ts";
import { outboxOwnerAtom } from "../features/composer/OutboxDrain.tsx";
import { useMessageBoxHandle, type MessageBox } from "../features/composer/messageBox.ts";
import type { PaletteCommand } from "../features/palette/palette.ts";
import type { HandoffChoice, ModelSwitch } from "../features/composer/models.ts";
import { useModels } from "../features/composer/models.ts";
import type { TurnFileOpen } from "../features/transcript/TurnChanges.tsx";
import type { TurnFileTab } from "../features/viewer/model.ts";
import { CrashGuard } from "../features/crash/CrashGuard.tsx";
import { PaneCrash } from "../features/crash/CrashViews.tsx";
import { DEFAULT_LIMIT_POLICY } from "../features/settings/limitPolicy.ts";
import { SetupGuessNotice } from "../features/terminal/SetupGuessNotice.tsx";
import { ActivityLine } from "../features/composer/ActivityLine.tsx";
import { liveActivity } from "../features/composer/activity.ts";
import { outboxMessages, type Queue } from "../features/composer/QueueTray.tsx";
import type { Background } from "../features/composer/BackgroundTray.tsx";
import { ComputerTray } from "../features/composer/ComputerTray.tsx";
import {
  buildTranscript,
  IncrementalTranscript,
  holdsQueue,
  queuedMessages,
} from "../features/transcript/model.ts";
import { ThreadLog, type ThreadHistory, type AgentHistory } from "../backend/threadLog.ts";
import type { ForkRequest } from "../features/transcript/fork.ts";
import type { MoveToWorkChoice } from "../features/transcript/MoveToWorkDialog.tsx";
import { Transcript } from "../features/transcript/Transcript.tsx";
import type { PromptSteps } from "../features/transcript/PromptStepper.tsx";
import { EmptyThread } from "./EmptyThread.tsx";
import type { AppMode } from "./mode.ts";

type EventsAtom = Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<AgentEvent>, unknown>>;
type HistoryAtom = Atom.Atom<AsyncResult.AsyncResult<ThreadHistory, unknown>>;
const emptyHistory = new ThreadLog().state();
const emptyAgent: AgentHistory = { events: [], generation: 0, live: new Map() };
const noHistory = Atom.make(AsyncResult.success(emptyHistory));

const noEvents = Atom.make(AsyncResult.success<Array<AgentEvent>>([]));

/**
 * How many threads opened before the one a pane shows it keeps drawn, out of sight, to show again at
 * once: enough for the threads Ctrl and a digit open.
 */
const KEPT_THREADS = 2;

/** How long the line to the machine may be down before the box says so and turns to queueing. */
const RECONNECT_GRACE_MS = 2_000;

/** Whether `on` has held for `delay`: a line back within a moment changes nothing on screen. */
function useHeld(on: boolean, delay: number): boolean {
  const [late, setLate] = useState(false);
  if (!on && late) setLate(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), delay);
    return () => clearTimeout(timer);
  }, [on, delay]);
  return on && late;
}

/** Another machine's thread, read from the cloud copy while that machine can't be reached. */
export interface ThreadPaneCloud {
  /** Its machine's id. */
  readonly machine: string;
  readonly name: string;
  readonly overview: ThreadOverview;
  /** Its machine is the one the window drives, which hasn't answered yet. */
  readonly driven: boolean;
  /** This desktop owns the cloud copy's thread. */
  readonly local: boolean;
  /**
   * How its machine stands: being reached again, away, or another machine's whose copy this is. Each
   * keeps the box, whose messages wait on this device until the machine takes them.
   */
  readonly state: ComposerOutbox["state"];
  /** Drives its machine, which answers, and opens the thread there. */
  readonly onOpen?: (() => void) | undefined;
}

/** What the window does for any of its thread panes. */
export interface ThreadPaneActions {
  /** The machine keeps workspaces: a new thread's box offers its checkouts. */
  readonly sourceControlEnabled: boolean;
  /** Runs a backend action, reporting a failure; resolves whether it worked. */
  readonly attempt: (action: Promise<unknown>) => Promise<boolean>;
  readonly send: (agentId: AgentId, message: OutgoingMessage) => Promise<unknown>;
  /**
   * Sends a new version of one of the user's earlier messages to a lead; absent when the machine's
   * backend can't.
   */
  readonly edit?:
    | ((agentId: AgentId, messageId: string, message: OutgoingMessage) => Promise<unknown>)
    | undefined;
  /**
   * Reads what restoring a lead's thread to before one of the user's messages would undo, and does
   * it; absent when the machine's backend can't.
   */
  /**
   * Forks a thread from one of its user's messages and opens the new sibling; rejects with the
   * reason it couldn't. Absent when the machine's backend can't.
   */
  readonly fork?:
    | {
        readonly preview: (threadId: ThreadId, turn: string) => Promise<{ readonly snapshot: boolean }>;
        readonly fork: (threadId: ThreadId, request: ForkRequest) => Promise<void>;
      }
    | undefined;
  /** Moves an existing chat thread into a project as a work thread; absent when backend can't. */
  readonly moveToWork?: ((threadId: ThreadId, choice: MoveToWorkChoice) => Promise<void>) | undefined;
  readonly restore?:
    | {
        readonly preview: (agentId: AgentId, messageId: string) => Promise<RestorePreview>;
        readonly restore: (agentId: AgentId, messageId: string) => Promise<unknown>;
      }
    | undefined;
  /**
   * Opens a file as one of an agent's turns changed it, and puts a turn's files back or forward again;
   * absent when the machine's backend can't.
   */
  readonly turnFiles?:
    | {
        readonly open: (tab: TurnFileTab) => void;
        readonly perFile: boolean;
        readonly revert: (
          agentId: AgentId,
          turnId: string,
          direction: "undone" | "redone",
          paths?: ReadonlyArray<string>,
        ) => Promise<unknown>;
      }
    | undefined;
  /**
   * Starts a thread from the draft `draft`, in `folder`, with `message`: one with each setup, laid
   * side by side, the first in the draft's place.
   */
  readonly start: (
    draft: string,
    message: OutgoingMessage,
    setups: readonly [ThreadSetup, ...Array<ThreadSetup>],
    folder: string | undefined,
    taskId: string | undefined,
  ) => Promise<unknown>;
  readonly interrupt: (agentId: AgentId) => Promise<unknown>;
  /**
   * Hands a lead the user's messages waiting behind its turn now; absent when the machine's backend
   * can't.
   */
  readonly steer?: ((agentId: AgentId) => Promise<unknown>) | undefined;
  /**
   * Takes back one of the user's messages waiting for a lead, resolving false when the agent took it
   * first; absent when the machine's backend can't.
   */
  readonly withdraw?: ((agentId: AgentId, messageId: string) => Promise<boolean>) | undefined;
  readonly switchLead: (agentId: AgentId, choice: ModelSwitch) => Promise<unknown>;
  /** Asks a lead's harness to compact its conversation. */
  readonly compact: (agentId: AgentId) => Promise<unknown>;
  /** Stops one of an agent's background tasks; absent when the machine's backend can't. */
  readonly stopBackground?: ((agentId: AgentId, taskId: string) => Promise<unknown>) | undefined;
  /**
   * Sets what a thread does when its harness's usage runs out; absent when the machine's backend
   * can't.
   */
  readonly setOnLimit?: ((threadId: ThreadId, policy: LimitPolicy) => Promise<unknown>) | undefined;
  /**
   * Answers a question about a thread from its lead's conversation, keeping nothing; absent when the
   * machine's backend can't.
   */
  readonly askSide?: ((agentId: AgentId, ...rest: Parameters<AskSide>) => ReturnType<AskSide>) | undefined;
  /**
   * Asks for a line the user might send a lead next, from its conversation up to its turn-completed
   * event `afterSeq`; absent when the machine's backend can't.
   */
  readonly suggestFollowup?:
    | ((threadId: ThreadId, agentId: AgentId, afterSeq: number) => Promise<string | null>)
    | undefined;
  /** Hands a lead to a model of another harness; absent when the machine's backend can't. */
  readonly handOff?: ((agentId: AgentId, choice: HandoffChoice) => Promise<unknown>) | undefined;
  readonly respond: (
    agentId: AgentId,
    requestId: string,
    decision: "allow" | "deny",
    scope: "once" | "session",
  ) => Promise<unknown>;
  readonly answerApproval: AnswerApproval;
  readonly answerSpawn: AnswerSpawn;
  readonly answerQuestion: AnswerQuestion;
  readonly agentActions: AgentActions;
  /** The user wrote to the thread: its tab is no longer only a preview. */
  readonly keep: (threadId: string) => void;
  /** The machine takes the user's word on a guessed setup from the thread, so the thread asks for it. */
  readonly confirmsSetup: boolean;
  /** Where a new thread is set up when no harness can run one. */
  readonly onSetUp: (() => void) | undefined;
  /** The new-thread folder the user picked. */
  readonly chooseFolder: (folder: string) => void;
  readonly supportsNoProject: boolean;
}

export interface ThreadPaneProps {
  readonly inspectedAgent?: string | undefined;
  readonly onLeaveAgent?: (() => void) | undefined;
  readonly onOpenTask: (id: string) => void;
  readonly onAddTask: (task: NewTask) => void;
  readonly mode: AppMode;
  /** The thread, live from the machine the window drives. */
  readonly selected: ThreadOverview | undefined;
  /** Another machine's thread, read from the cloud copy while that machine can't be reached. */
  readonly cloud: ThreadPaneCloud | undefined;
  /** The thread isn't listed yet because the list hasn't loaded: it holds its place. */
  readonly loading: boolean;
  /** The draft the message box writes when there is no thread yet. */
  readonly draftKey: string;
  /** The folder a new thread starts in, unless its draft chose one. */
  readonly folder: string | undefined;
  /** Saved project folders offered by the Move to Work wizard. */
  readonly projects?: ReadonlyArray<string>;
  /** The providers ready to run a new thread. */
  readonly available: ReadonlySet<ProviderId>;
  /** The machine can give a new thread a worktree of its own. */
  readonly worktrees: boolean;
  /** The machine reads GitHub, so a new thread can start from a pull request whose checks fail. */
  readonly github?: boolean;
  /** Shown in place of the message box (the thread can't take messages here). */
  readonly bar?: ReactNode;
  /** Notices over the conversation. */
  readonly notices?: ReactNode;
  /** Above the message box, over its approvals: such as the pill to the next thread waiting. */
  readonly aboveComposer?: ReactNode;
  /** Opens what the window knows of the thread's connection, from the box's machine chip. */
  readonly onOpenConnection?: (() => void) | undefined;
  /** The thread's terminal drawer, docked under it. */
  readonly drawer?: ReactNode;
  /** The project's setup while it runs in one of the thread's terminals, which `onShow` opens. */
  readonly setup?: SetupRun;
  /** The pane has focus: opening a thread in it puts the cursor in its message box. */
  readonly focused: boolean;
  /**
   * Hands the window this pane's message box, by the thread it shows, so the rest of the window (the
   * files panel, shortcuts) reaches the open thread's box; none once the pane shows it no more.
   */
  readonly onHandles: (key: string, handles: PaneHandles | undefined) => void;
  /** The thread, or the thread not started yet, the pane shows. */
  readonly paneKey: string;
  readonly actions: ThreadPaneActions;
  /** The command palette's actions the message box's `/` list offers. */
  readonly slashCommands: ReadonlyArray<PaletteCommand>;
}

/** The project's setup running in a thread's terminal, as its message box shows it. */
export interface SetupRun {
  /** Its terminal's id, which keys its row. */
  readonly id: string;
  /** The command, once the project's scripts have resolved. */
  readonly command: string | undefined;
  readonly startedAt: number;
  /** Opens the terminal drawer on it. */
  readonly onShow: () => void;
}

/** A pane's message box, as the rest of the window reaches it. */
export interface PaneHandles {
  readonly input: RefObject<HTMLDivElement | null>;
  readonly box: MessageBox;
  readonly hasComposer: boolean;
  readonly composer: RefObject<ComposerCommands | null>;
  readonly prompts: RefObject<PromptSteps | null>;
}

/** A thread's conversation and its message box, or a new thread's empty page and box. */
export function ThreadPane({
  inspectedAgent,
  onLeaveAgent,
  onOpenTask,
  onAddTask,
  mode,
  selected,
  cloud,
  loading,
  draftKey,
  folder,
  projects = [],
  available,
  worktrees,
  github = false,
  bar,
  notices,
  aboveComposer,
  onOpenConnection,
  drawer,
  setup,
  focused,
  onHandles,
  paneKey,
  actions,
  slashCommands,
}: ThreadPaneProps) {
  const models = useModels();
  const registry = useContext(RegistryContext);
  const limitDefault =
    AsyncResult.getOrElse(useAtomValue(settingsAtom), () => undefined)?.limits.onLimit ??
    DEFAULT_LIMIT_POLICY;
  const input = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerCommands>(null);
  const prompts = useRef<PromptSteps>(null);
  const [boxRef, box] = useMessageBoxHandle();
  /** How tall the message box floating over the transcript is, with what sits above it, so the transcript's end stays visible. */
  const [composerHeight, setComposerHeight] = useState(0);
  /** Where a new thread's question seats the message box under it, in the window. */
  const [seat, setSeat] = useState<number>();

  const viewed = selected ?? cloud?.overview;
  const cloudEvents = cloud ? cloudEventsAtom(`${cloud.machine}:${cloud.overview.thread.id}`) : noEvents;
  // Every event, streamed text included, for the conversation alone; the pane around it, with its
  // message box and approvals, reads only those its agents' summaries come from.
  const eventsAtom: HistoryAtom = selected
    ? threadEventsAtom(selected.thread.id)
    : cloud
      ? cloudHistoryAtom(`${cloud.machine}:${cloud.overview.thread.id}`)
      : noHistory;
  const summaryAtom: EventsAtom = selected ? summaryEventsAtom(selected.thread.id) : cloudEvents;
  const queueAtom: EventsAtom = selected ? queueEventsAtom(selected.thread.id) : cloudEvents;
  const events = AsyncResult.getOrElse(useAtomValue(summaryAtom), (): ReadonlyArray<AgentEvent> => []);
  const draftStart = useAtomValue(draftStartAtom(draftKey));
  const newFolder = draftProjectFolder(draftStart, folder);
  /** The new thread's message holds something, so its starts give way to it. */
  const drafted = hasContent(useAtomValue(draftAtom(draftKey)));

  const lead = viewed ? leadOf(viewed.agents) : undefined;
  const child = viewed?.agents.find((agent) => agent.id === inspectedAgent && agent.parentId !== undefined);
  const hasComposer = child === undefined && bar == null;
  const handOver = useEffectEvent((available: boolean) =>
    onHandles(paneKey, { input, box, hasComposer: available, composer, prompts }),
  );
  useEffect(() => {
    handOver(hasComposer);
    return () => onHandles(paneKey, undefined);
  }, [paneKey, onHandles, hasComposer]);
  const agents = viewed ? toAgentSummaries(viewed.agents, events, models) : [];
  const leadModel =
    agents.find((agent) => agent.id === lead?.id)?.model ??
    (lead ? modelLabel(models, lead.provider, lead.model) : "");
  const leadRunning = lead?.state === "running" || lead?.state === "queued";
  // An ended lead picks the thread back up on the user's next message.
  const leadEnded = lead?.state === "stopped" || lead?.state === "failed" ? lead.state : undefined;
  const { attempt, restore, fork, turnFiles, handOff, askSide, suggestFollowup } = actions;
  /** Whether two of the lead's model ids name the same model. */
  const sameModel = (a: string, b: string) =>
    a === b ||
    (lead !== undefined && modelLabel(models, lead.provider, a) === modelLabel(models, lead.provider, b));
  const queueResult = useAtomValue(queueAtom);
  const queueEvents = AsyncResult.getOrElse(queueResult, (): ReadonlyArray<AgentEvent> => []);
  const promptHistory = () => {
    if (lead === undefined) return [];
    const history = AsyncResult.getOrElse(registry.get(eventsAtom), () => emptyHistory);
    return sentPrompts(history.agents.get(lead.id)?.events ?? []);
  };
  const queued = queuedMessages(lead ? queueEvents.filter((event) => event.agentId === lead.id) : []);
  const finished =
    viewed !== undefined &&
    lead !== undefined &&
    queued.messages.length === 0 &&
    toThreadSummary(viewed).status === "idle" &&
    leadFinished(queueEvents, lead.id);
  const addMessageTask =
    viewed === undefined
      ? undefined
      : (text: string) =>
          onAddTask(
            taskFromMessage(text, viewed.thread.id, viewed.thread.worktree?.project ?? viewed.thread.cwd),
          );
  const leadActivity = leadRunning ? "running" : leadEnded ? "ended" : "idle";

  // A thread whose machine can't be reached keeps its box: what the user sends waits on this device,
  // in order, and goes once the machine is back and the thread live again.
  const connection = useAtomValue(connectionAtom);
  const driven = useAtomValue(machineAtom);
  const lineDown = selected !== undefined && shouldQueue(connection);
  const reconnecting = useHeld(lineDown, RECONNECT_GRACE_MS);
  /** How the box queues, for a thread with a lead whose machine is away; none while it's live. */
  const outboxState: ComposerOutbox["state"] | undefined =
    viewed === undefined || lead === undefined
      ? undefined
      : cloud
        ? cloud.state
        : reconnecting
          ? "reconnecting"
          : undefined;
  /** Nothing that needs the machine now (approvals, answers, stop, handoff) can go from here. */
  const away = cloud !== undefined || outboxState !== undefined;
  /** The machine a message waits for: the driven one, or the cloud copy's own. */
  const outboxTarget = cloud?.local ? LOCAL_MACHINE : (cloud?.machine ?? outboxMachine(driven));
  const machineName = cloud?.name ?? driven?.name;
  const owner = useAtomValue(outboxOwnerAtom);
  const outboxEntries = useAtomValue(threadOutboxAtom(outboxKey(outboxTarget, viewed?.thread.id ?? "")));
  const kept = outboxMessages(
    outboxEntries.filter((entry) => entry.owner === undefined || entry.owner === owner),
  );
  const held = cloud
    ? cloud.state === "reconnecting"
      ? "reconnecting"
      : "offline"
    : lineDown
      ? "reconnecting"
      : undefined;
  /** Tries the machine again: drives another machine that answers, else the driven one's line. */
  const retryNow = cloud && !cloud.driven ? cloud.onOpen : reconnectNow;

  const onAskSide: AskSide | undefined =
    away || bar != null || !askSide || !lead
      ? undefined
      : (question, earlier) => askSide(lead.id, question, earlier);
  // Messages waiting behind a running turn, or for an ended lead, wait in the message box, where they
  // can be taken back. A thread whose machine is away can't touch them: that takes its machine. Those
  // kept on this device follow them, and can always be taken back.
  const { withdraw, steer } = actions;
  const onSteer =
    lead && !away && steer && kept.length === 0 ? () => void attempt(steer(lead.id)) : undefined;
  const machineQueued = lead !== undefined && holdsQueue(queued, leadActivity);
  const queue: Queue | undefined =
    viewed && lead && (machineQueued || kept.length > 0)
      ? {
          messages: [...(machineQueued ? queued.messages : []), ...kept],
          ended: leadActivity === "ended",
          onSteer,
          ...(away || !withdraw
            ? {}
            : {
                onWithdraw: async (messageId: string) => {
                  const taken = withdraw(lead.id, messageId);
                  return (await attempt(taken)) && (await taken);
                },
              }),
          ...(held ? { held, onRetryNow: retryNow } : {}),
          machine: machineName,
          onRetryItem: (id) => owner !== undefined && void attempt(retryMessage(registry, id, owner)),
          onRestore: (id) => void attempt(restoreToDraft(registry, id, viewed.thread.id)),
          onRemove: (id) => void attempt(cancelMessage(registry, id)),
        }
      : undefined;
  // What the message box needs to suggest a follow-up after a turn the lead finishes while the thread
  // is in view. A thread read from the cloud copy can't ask: that takes its machine.
  const followup: Followup | undefined =
    focused && !away && suggestFollowup && viewed && lead
      ? {
          agentId: lead.id,
          ready:
            AsyncResult.isSuccess(queueResult) &&
            leadEnded === undefined &&
            queued.messages.length === 0 &&
            queued.held.length === 0 &&
            agents.every((agent) => !agent.awaitingApproval && agent.questions.length === 0),
          suggest: (afterSeq) => suggestFollowup(viewed.thread.id, lead.id, afterSeq),
        }
      : undefined;
  // The project's setup while it runs, which the lead may wait on and which may wait on the user in
  // its terminal; then every agent's background work, the lead's first. A thread read from the cloud
  // copy can't stop any: that takes its machine.
  const { stopBackground } = actions;
  const background: Background = {
    entries: [
      ...(setup === undefined
        ? []
        : [
            {
              agentId: "terminal",
              task: {
                id: setup.id,
                kind: "command" as const,
                description: "Project setup",
                ...(setup.command === undefined ? {} : { command: setup.command }),
                startedAt: setup.startedAt,
              },
              onShow: setup.onShow,
            },
          ]),
      ...agents.flatMap((agent) =>
        agent.background.map((task) => ({
          agentId: agent.id,
          ...(agent.parentId === undefined ? {} : { role: agent.role }),
          task,
        })),
      ),
    ],
    ...(away || !stopBackground
      ? {}
      : {
          onStop: (agentId: string, taskId: string) =>
            attempt(stopBackground(agentId as AgentId, taskId)).then((done) =>
              done ? undefined : Promise.reject(new Error("Not stopped")),
            ),
        }),
  };

  return (
    <ThreadTeamContext value={viewed?.thread.team}>
      <div data-drawer-column="" className="relative flex h-full flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col">
          {notices}
          {viewed ? (
            <ThreadTasks threadId={viewed.thread.id} finished={finished} onOpenTask={onOpenTask} />
          ) : null}
          {child
            ? (() => {
                const summary = agents.find((agent) => agent.id === child.id);
                const childDisplay = summary ? displayState(summary) : child.state;
                const childBusy = child.state === "running" || child.state === "queued";
                const childEnded = child.state === "stopped" || child.state === "failed";
                const childBranch = child.worktree?.branch ?? summary?.worktree?.branch;
                return (
                  <header className="flex shrink-0 items-center gap-2.5 border-b border-line-subtle px-3 py-2 text-meta">
                    <Button
                      onClick={onLeaveAgent}
                      className="flex items-center gap-1.5 rounded-md px-2 py-1 text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
                    >
                      <ArrowLeft size={13} strokeWidth={1.75} />
                      Lead
                    </Button>
                    <span className="h-3.5 w-px bg-line-subtle" />
                    <ProviderMark provider={child.provider} size="sm" />
                    <span className="min-w-0 truncate font-medium text-fg-primary">{child.role}</span>
                    <span className="hidden truncate text-fg-tertiary sm:inline">
                      {summary?.model ?? modelLabel(models, child.provider, child.model)}
                    </span>
                    {childBranch ? (
                      <span
                        title={child.worktree?.root}
                        className="hidden items-center gap-1 truncate rounded-md border border-line-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-caption text-fg-secondary md:inline-flex"
                      >
                        <GitBranch size={11} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
                        <span className="truncate">{childBranch}</span>
                      </span>
                    ) : null}
                    <span className="ml-auto flex shrink-0 items-center gap-2">
                      <span
                        className={`text-caption ${
                          childDisplay === "running"
                            ? "text-running"
                            : childDisplay === "failed"
                              ? "text-error-text"
                              : childDisplay === "needsYou"
                                ? "text-attention-text"
                                : "text-fg-tertiary"
                        }`}
                      >
                        {summary ? stateLabel(summary) : child.state}
                      </span>
                      {!away && childBusy ? (
                        <Button
                          onClick={() => void attempt(actions.interrupt(child.id))}
                          className="flex h-6 items-center gap-1 rounded-md px-2 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
                        >
                          <Pause size={11} strokeWidth={1.75} />
                          Interrupt
                        </Button>
                      ) : null}
                      {!away && !childEnded && actions.agentActions.onStop ? (
                        <Button
                          onClick={() => actions.agentActions.onStop?.(child.id)}
                          className="flex h-6 items-center gap-1 rounded-md px-2 text-caption text-fg-secondary transition-colors hover:bg-error/10 hover:text-error-text"
                        >
                          <CircleStop size={11} strokeWidth={1.75} />
                          Stop
                        </Button>
                      ) : null}
                    </span>
                  </header>
                );
              })()
            : null}
          <div className="relative min-h-0 flex-1">
            {child && viewed ? (
              <CrashGuard fallback={PaneCrash}>
                <LeadTranscript
                  key={child.id}
                  events={eventsAtom}
                  lead={child.id}
                  sameModel={(a, b) =>
                    a === b || modelLabel(models, child.provider, a) === modelLabel(models, child.provider, b)
                  }
                  folder={child.worktree?.root ?? viewed.thread.cwd}
                  threadId={viewed.thread.id}
                  onAddTask={addMessageTask}
                  searchCloudKey={cloud ? `${cloud.machine}:${cloud.overview.thread.id}` : undefined}
                  focused={focused}
                  promptSteps={prompts}
                  agent={{ provider: child.provider }}
                  modelName={(model, provider) => modelLabel(models, provider, model)}
                  activity={child.state === "running" || child.state === "queued" ? "running" : "ended"}
                  childState={() => "idle"}
                  childAgent={(id) => agents.find((agent) => agent.id === id)}
                  agentActions={actions.agentActions.onShow ? { onShow: actions.agentActions.onShow } : {}}
                />
              </CrashGuard>
            ) : null}
            {/* No box of its own: a box taking the pane's height would push a new thread's question out of view. */}
            <div className={child ? "hidden" : "contents"}>
              <KeptViews shown={viewed && lead && !child ? viewed.thread.id : undefined} limit={KEPT_THREADS}>
                {viewed && lead ? (
                  // A conversation that can't be drawn leaves the thread's message box to write in.
                  <CrashGuard fallback={PaneCrash}>
                    <LeadTranscript
                      events={eventsAtom}
                      lead={lead.id}
                      sameModel={sameModel}
                      folder={viewed.thread.cwd}
                      threadId={viewed.thread.id}
                      onAddTask={addMessageTask}
                      searchCloudKey={cloud ? `${cloud.machine}:${cloud.overview.thread.id}` : undefined}
                      focused={focused}
                      promptSteps={prompts}
                      agent={{ provider: lead.provider }}
                      modelName={(model, provider) => modelLabel(models, provider, model)}
                      {...(cloud ? {} : { messageBox: box })}
                      onOpenSideQuestion={onAskSide ? (quote) => box.openSide({ quote }) : undefined}
                      activity={leadActivity}
                      bottomInset={composerHeight}
                      childState={(childId) => {
                        const child = agents.find((agent) => agent.id === childId);
                        if (!child) return "idle";
                        const state = displayState(child);
                        return state === "needsYou"
                          ? "needsYou"
                          : state === "running" || state === "queued"
                            ? "running"
                            : state === "failed"
                              ? "failed"
                              : state === "stopped"
                                ? "stopped"
                                : "idle";
                      }}
                      childAgent={(childId) => agents.find((agent) => agent.id === childId)}
                      // A thread read from the cloud copy offers no agent actions: they take its machine.
                      agentActions={away ? {} : actions.agentActions}
                      // Approvals and answers never wait on this device: each needs the machine now.
                      onAnswerPermission={(requestId, decision, scope) =>
                        away
                          ? Promise.resolve(false)
                          : attempt(actions.respond(lead.id, requestId, decision, scope))
                      }
                      onAnswerQuestion={(requestId, response) =>
                        away ? Promise.resolve(false) : actions.answerQuestion(lead.id, requestId, response)
                      }
                      // A thread read from the cloud copy can't go back: that takes its machine.
                      {...(cloud || !actions.edit
                        ? {}
                        : {
                            onEditMessage: (messageId: string, message: OutgoingMessage) => {
                              actions.keep(viewed.thread.id);
                              return attempt(
                                actions.edit?.(lead.id, messageId, message) ?? Promise.resolve(),
                              );
                            },
                          })}
                      {...(cloud || !restore
                        ? {}
                        : {
                            onPreviewRestore: (messageId: string) => restore.preview(lead.id, messageId),
                            onRestoreMessage: (messageId: string) => {
                              actions.keep(viewed.thread.id);
                              return attempt(restore.restore(lead.id, messageId));
                            },
                          })}
                      {...(cloud || !fork
                        ? {}
                        : {
                            onFork: {
                              folder: viewed.thread.worktree?.root ?? viewed.thread.cwd,
                              worktrees,
                              provider: lead.provider,
                              model: lead.model,
                              available,
                              preview: (turn) => fork.preview(viewed.thread.id, turn),
                              fork: (request) => fork.fork(viewed.thread.id, request),
                            },
                          })}
                      {...(cloud || away || viewed.thread.mode !== "chat" || !actions.moveToWork
                        ? {}
                        : {
                            moveToWork: {
                              projects,
                              defaultFolder: folder,
                              available,
                              worktrees,
                              onMove: (choice) => actions.moveToWork!(viewed.thread.id, choice),
                            },
                          })}
                      {...(cloud || !turnFiles || viewed.thread.cwd === undefined
                        ? {}
                        : {
                            turnFiles: {
                              perFile: turnFiles.perFile && bar == null,
                              open: (file: TurnFileOpen) =>
                                turnFiles.open({ root: viewed.thread.cwd ?? "", ...file }),
                              revert: (turnId, direction, paths) =>
                                attempt(turnFiles.revert(lead.id, turnId, direction, paths)),
                            },
                          })}
                    />
                  </CrashGuard>
                ) : null}
              </KeptViews>
            </div>
            {viewed && lead ? null : loading ? null : (
              <EmptyThread
                mode={mode}
                {...(actions.onSetUp ? { onSetUp: actions.onSetUp } : {})}
                onSeat={setSeat}
                boxHeight={composerHeight}
                starts={
                  drafted ? undefined : (
                    <NewThreadStarts
                      mode={mode}
                      folder={newFolder}
                      github={github}
                      onPick={(start) => {
                        registry.set(
                          draftsAtom,
                          withDraft(registry.get(draftsAtom), draftKey, (draft) => ({
                            ...draft,
                            segments: [{ kind: "text", text: start.text }],
                            start: {
                              ...(draft.start ?? startedNow({ mode })),
                              ...(start.folder === undefined
                                ? {}
                                : { folder: start.folder, noProject: false }),
                              ...(start.taskId === undefined ? {} : { taskId: start.taskId }),
                            },
                          })),
                        );
                        input.current?.focus();
                      }}
                    />
                  )
                }
              />
            )}
          </div>

          {child
            ? null
            : (bar ?? (
                // While the thread's machine can't be reached, the box keeps taking messages, which
                // wait on this device until it can.
                <Composer
                  draftKey={viewed && lead ? viewed.thread.id : draftKey}
                  connecting={cloud !== undefined && outboxState === undefined}
                  outbox={
                    outboxState === undefined
                      ? undefined
                      : {
                          state: outboxState,
                          machine: machineName,
                          onOpenConnection: onOpenConnection ?? retryNow,
                        }
                  }
                  inputRef={input}
                  messageBox={boxRef}
                  commands={composer}
                  promptHistory={promptHistory}
                  seat={seat}
                  // Panes opening side by side leave the cursor where the user put it: only the focused one takes it.
                  takesFocus={focused}
                  target={
                    viewed && lead
                      ? {
                          kind: "thread",
                          provider: lead.provider,
                          model: leadModel,
                          modelId: lead.model,
                          effort: lead.effort,
                          autoEffort: lead.autoEffort,
                          speed: lead.speed,
                          folder: viewed.thread.cwd,
                          worktree: viewed.thread.worktree,
                          ...(leadEnded ? { ended: leadEnded } : {}),
                          // A thread whose machine is away can't be switched: it takes its machine.
                          ...(away
                            ? {}
                            : { onSwitch: (choice) => attempt(actions.switchLead(lead.id, choice)) }),
                          context: agents.find((agent) => agent.id === lead.id)?.context,
                          ...(away ? {} : { onCompact: () => void attempt(actions.compact(lead.id)) }),
                          ...(away || actions.setOnLimit === undefined
                            ? {}
                            : {
                                onLimit: {
                                  value: viewed.thread.onLimit ?? limitDefault,
                                  inherited: viewed.thread.onLimit === undefined,
                                  onPick: (policy) =>
                                    void attempt(
                                      actions.setOnLimit?.(viewed.thread.id, policy) ?? Promise.resolve(),
                                    ),
                                },
                              }),
                          ...(followup ? { followup } : {}),
                          ...(onAskSide ? { onAskSide } : {}),
                          ...(away || handOff === undefined
                            ? {}
                            : {
                                handoff: {
                                  available,
                                  agents: agents.filter(
                                    (agent) =>
                                      agent.parentId === lead.id &&
                                      agent.role !== ADVISOR_ROLE &&
                                      (agent.state === "running" ||
                                        agent.state === "queued" ||
                                        agent.state === "idle"),
                                  ).length,
                                  onHandOff: (choice) => attempt(handOff(lead.id, choice)),
                                },
                              }),
                        }
                      : {
                          kind: "new",
                          mode,
                          folder: newFolder,
                          onChooseFolder: actions.chooseFolder,
                          supportsNoProject: actions.supportsNoProject,
                          available,
                          worktrees,
                          workspaceControls: actions.sourceControlEnabled,
                        }
                  }
                  running={leadRunning && !away}
                  activity={
                    leadRunning && lead ? (
                      <LeadActivity events={eventsAtom} lead={lead.id} sameModel={sameModel} />
                    ) : undefined
                  }
                  queue={queue}
                  onSteer={onSteer}
                  background={viewed && lead ? background : undefined}
                  computer={
                    viewed && cloud === undefined ? <ComputerTray threadId={viewed.thread.id} /> : undefined
                  }
                  above={
                    <>
                      {aboveComposer}
                      {/* Approvals and questions wait on the machine, never on this device. */}
                      <div inert={away} className={away ? "opacity-50" : "contents"}>
                        <ApprovalTray
                          agents={agents}
                          onAnswer={actions.answerApproval}
                          onAnswerSpawn={actions.answerSpawn}
                          onAnswerQuestion={actions.answerQuestion}
                          onFocusComposer={() => input.current?.focus({ preventScroll: true })}
                        />
                      </div>
                      {viewed && !away && actions.confirmsSetup ? (
                        <SetupGuessNotice thread={viewed.thread} attempt={actions.attempt} />
                      ) : null}
                    </>
                  }
                  onHeight={setComposerHeight}
                  onSend={(message, setups, taskId) => {
                    // Writing to a thread keeps its tab: it's no longer only a preview.
                    if (viewed) actions.keep(viewed.thread.id);
                    // Its machine away, or messages already waiting here, it waits behind them.
                    if (viewed && lead && (cloud || shouldQueue(connection) || kept.length > 0)) {
                      if (owner === undefined) return Promise.resolve(false);
                      return attempt(
                        queueMessage(
                          registry,
                          { machine: outboxTarget, threadId: viewed.thread.id, owner },
                          message,
                          segmentsOf(message.text, message.mentions),
                        ),
                      );
                    }
                    return attempt(
                      selected && lead
                        ? actions.send(lead.id, message)
                        : actions.start(draftKey, message, setups, newFolder, taskId),
                    );
                  }}
                  onStop={() => {
                    if (lead) void attempt(actions.interrupt(lead.id));
                  }}
                  slashCommands={slashCommands}
                />
              ))}
        </div>
        {/* Rises from the pane's foot as it opens, and drops back into it. */}
        <Reveal shift={0} className="shrink-0">
          {drawer}
        </Reveal>
      </div>
    </ThreadTeamContext>
  );
}

/**
 * The lead's conversation from the thread's events, which renders again for every batch of them that
 * streams in. Only it does: rendering the pane around it as well redrew its message box, approvals
 * and every card that reads the transcript's actions, even for words a subagent streamed. Kept out
 * of sight, it holds what it showed.
 */
function LeadTranscript({
  events: eventsAtom,
  lead,
  sameModel,
  focused,
  ...props
}: Omit<ComponentProps<typeof Transcript>, "blocks" | "queued"> & {
  readonly events: HistoryAtom;
  readonly lead: AgentId;
  /** Whether two of the lead's model ids name the same model. */
  readonly sameModel: (a: string, b: string) => boolean;
}) {
  const hidden = useKeptHidden();
  const accountId = useAtomValue(webAccountIdAtom);
  const machine = useAtomValue(machineAtom);
  const home = props.searchCloudKey?.split(":", 1)[0] ?? machine?.id;
  const key =
    WEB && accountId && home && props.threadId ? historyKey(accountId, home, props.threadId) : undefined;
  const current = AsyncResult.getOrElse(useKeptResult(eventsAtom), () => undefined);
  const settled = current?.settled;
  const received = current !== undefined && (current.loadError === undefined || current.settled.length > 0);
  const kept = useMemo(() => {
    const events = key === undefined || received ? undefined : readThreadHistory(key);
    if (!events) return undefined;
    const log = new ThreadLog();
    log.add(events);
    return log.state();
  }, [key, received]);
  useEffect(() => {
    if (hidden || key === undefined || settled === undefined || !received) return;
    const write = () => saveThreadHistory(key, settled);
    const timer = setTimeout(write, 250);
    const onHide = () => {
      if (document.visibilityState === "hidden") write();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [hidden, key, settled, received]);
  const history = (received ? current : (kept ?? current)) ?? emptyHistory;
  const leadHistory = history.agents.get(lead) ?? emptyAgent;
  const [projection] = useState(() => new IncrementalTranscript());
  const transcript = projection.project(leadHistory.events, leadHistory.generation, sameModel);
  return (
    <Transcript
      {...props}
      focused={focused === true && !hidden}
      blocks={transcript.blocks}
      queued={transcript.queued}
      live={leadHistory.live}
      history={history}
      searchAgent={lead}
    />
  );
}

/**
 * The step the lead's running turn is on, in the message box. It reads every event, as the
 * conversation does, so only it renders again as the turn's words and tool calls stream in.
 */
function LeadActivity({
  events: eventsAtom,
  lead,
  sameModel,
}: {
  readonly events: HistoryAtom;
  readonly lead: AgentId;
  readonly sameModel: (a: string, b: string) => boolean;
}) {
  const history = AsyncResult.getOrElse(useAtomValue(eventsAtom), () => emptyHistory);
  const leadEvents = (history.agents.get(lead) ?? emptyAgent).events;
  // The step lies in the running turn: folding only that keeps each batch cheap in a long thread.
  const turn = leadEvents.slice(
    Math.max(
      0,
      leadEvents.findLastIndex((event) => event.payload._tag === "TurnInput"),
    ),
  );
  const activity = liveActivity(buildTranscript(turn, sameModel), turn);
  return activity ? <ActivityLine activity={activity} /> : null;
}
