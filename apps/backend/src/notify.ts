import { Account } from "@cerium/account";
import { Orchestrator } from "@cerium/orchestrator";
import {
  MAX_NOTIFICATION_DETAIL,
  MAX_THREAD_TITLE,
  REVIEWER_ROLE,
  type AgentId,
  type AgentInfo,
  type NotificationKind,
  type ThreadId,
  type ThreadNotification,
} from "@cerium/protocol";
import { Context, Effect, FiberMap, Layer, PubSub, Stream, type Scope } from "effect";

// Notifications. This machine says when one of its threads waits on the user, finished or failed:
// to its own window, which shows it natively, and to the relay, which tells the account's browsers. A change
// settles before it's told, and is checked again then: a child handing its answer to the lead leaves
// the thread idle for a couple of seconds, and a request answered at once needs nobody told.

/** How long a thread's changes settle before they're told; longer than the lead's batch window (2s). */
const SETTLE_FOR = "4 seconds";

/** What a thread did since it was last told about. */
export interface Happened {
  /** The latest request it made of the user, in a line. */
  readonly asked?: string;
  /** An agent of it that failed. */
  readonly failed?: AgentId;
  /** One of its agents finished a turn. */
  readonly wentIdle?: boolean;
}

/** What an agent's last turn left, as its events said. */
export interface TurnEnd {
  readonly stopReason?: "completed" | "interrupted" | "steered" | "maxTurns" | "error";
  readonly message?: string;
  readonly error?: string;
}

export interface Verdict {
  /** What a thread tells; a `limit` is told by `LimitWarnings` (limits.ts). */
  readonly kind: Exclude<NotificationKind, "limit">;
  readonly detail?: string;
}

interface CompletionReview {
  readonly finish: (threadId: ThreadId) => Effect.Effect<string | undefined>;
  readonly isRunning: (threadId: ThreadId) => boolean;
}

/**
 * What to tell about a thread once its changes settled, given its agents now: a request still
 * waiting; else, with nothing working, a failure, or the lead done with a turn it wasn't stopped in.
 */
export const decide = (
  happened: Happened,
  agents: ReadonlyArray<AgentInfo>,
  awaitingApproval: boolean,
  turnEnd: (agentId: AgentId) => TurnEnd,
): Verdict | undefined => {
  const detail = (text: string | undefined) => (text === undefined ? {} : { detail: text });
  if (happened.asked !== undefined && awaitingApproval) return { kind: "needsYou", detail: happened.asked };
  if (awaitingApproval || agents.some((agent) => agent.state === "running" || agent.state === "queued"))
    return undefined;
  const failed = agents.find((agent) => agent.id === happened.failed && agent.state === "failed");
  if (failed !== undefined) return { kind: "failed", ...detail(turnEnd(failed.id).error) };
  const lead = agents.find((agent) => agent.parentId === undefined);
  if (!happened.wentIdle || lead?.state !== "idle") return undefined;
  const end = turnEnd(lead.id);
  // A steered turn goes straight on with the user's messages.
  if (end.stopReason === "interrupted" || end.stopReason === "steered") return undefined;
  if (end.stopReason === "error") return { kind: "failed", ...detail(end.error) };
  return { kind: "finished", ...detail(end.message) };
};

/** Markdown as one line of plain text, cut to fit a notification. */
export const notificationLine = (text: string): string | undefined => {
  const line = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return undefined;
  return line.length > MAX_NOTIFICATION_DETAIL
    ? `${line.slice(0, MAX_NOTIFICATION_DETAIL - 1).trimEnd()}…`
    : line;
};

/**
 * Tells this machine's own window about its threads (`told`), and the account's browsers too while
 * it's signed in. Requires `Account` and `Orchestrator`.
 */
export class Notifications extends Context.Service<
  Notifications,
  {
    /** Each notification from when it's subscribed to, once its thread settled. */
    readonly told: Stream.Stream<ThreadNotification>;
    /** Tells this machine's window and the account's browsers now: for what no thread's events say. */
    readonly tell: (notification: ThreadNotification) => Effect.Effect<void>;
    readonly reviewCompletionWith: (review: CompletionReview) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cerium/backend/Notifications") {
  static readonly layer = Layer.effect(
    Notifications,
    Effect.gen(function* () {
      const account = yield* Account;
      const orchestrator = yield* Orchestrator;
      let completionReview: CompletionReview | undefined;
      const feed = yield* PubSub.unbounded<ThreadNotification>();
      const tell = (notification: ThreadNotification) =>
        Effect.gen(function* () {
          yield* PubSub.publish(feed, notification);
          yield* account.send({ _tag: "Notify", ...notification }).pipe(Effect.ignore);
        });
      yield* startNotifier(orchestrator, tell, () => completionReview);
      return Notifications.of({
        told: Stream.fromPubSub(feed),
        tell,
        reviewCompletionWith: (review) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              completionReview = review;
            }),
            () =>
              Effect.sync(() => {
                completionReview = undefined;
              }),
          ),
      });
    }),
  );
}

/** Follows the orchestrator's events and calls `notify` once each thread's changes settled. */
const startNotifier = (
  orchestrator: Orchestrator["Service"],
  notify: (notification: ThreadNotification) => Effect.Effect<void>,
  completionReview: () => CompletionReview | undefined,
) =>
  Effect.gen(function* () {
    const settling = yield* FiberMap.make<ThreadId>();
    const happened = new Map<ThreadId, Happened>();
    const turnEnds = new Map<AgentId, TurnEnd>();
    const turnEnd = (agentId: AgentId) => turnEnds.get(agentId) ?? {};
    const endTurn = (agentId: AgentId, change: TurnEnd) => {
      turnEnds.set(agentId, { ...turnEnd(agentId), ...change });
      if (turnEnds.size > 512) {
        const oldest = turnEnds.keys().next().value;
        if (oldest !== undefined) turnEnds.delete(oldest);
      }
    };

    /** Tells about a thread whose changes settled, if there's anything to tell. */
    const tell = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const changes = happened.get(threadId) ?? {};
        happened.delete(threadId);
        const agents = yield* orchestrator.listAgents(threadId);
        const verdict = decide(changes, agents, orchestrator.awaitingApproval(threadId), turnEnd);
        if (verdict === undefined) return;
        const thread = (yield* orchestrator.listThreads).find((each) => each.id === threadId);
        if (thread === undefined) return;
        const title = thread.title.slice(0, MAX_THREAD_TITLE);
        const gate = completionReview();
        const review =
          verdict.kind === "finished" && gate !== undefined ? yield* gate.finish(threadId) : undefined;
        const detail =
          review === undefined
            ? verdict.detail
            : `${review}${verdict.detail === undefined ? "" : ` ${verdict.detail}`}`.slice(
                0,
                MAX_NOTIFICATION_DETAIL,
              );
        yield* notify({ threadId, title, kind: verdict.kind, ...(detail === undefined ? {} : { detail }) });
      }).pipe(Effect.ignore);

    const note = (threadId: ThreadId, change: Happened) =>
      Effect.gen(function* () {
        happened.set(threadId, { ...happened.get(threadId), ...change });
        // Each change restarts the wait, so a burst of them is told once.
        yield* FiberMap.run(settling, threadId, tell(threadId).pipe(Effect.delay(SETTLE_FOR)));
      });

    yield* orchestrator.activity.pipe(
      Stream.runForEach(({ threadId, agentId, payload }) => {
        switch (payload._tag) {
          case "TurnInput":
            return Effect.sync(() => turnEnds.delete(agentId));
          case "MessageCompleted": {
            const message = notificationLine(payload.text);
            return Effect.sync(() => endTurn(agentId, message === undefined ? {} : { message }));
          }
          case "LimitReached":
          case "AgentError": {
            const error = notificationLine(payload.message);
            return Effect.sync(() => endTurn(agentId, error === undefined ? {} : { error }));
          }
          case "TurnCompleted":
            return Effect.sync(() => endTurn(agentId, { stopReason: payload.stopReason }));
          case "PermissionRequested":
            return note(threadId, { asked: notificationLine(payload.summary) ?? payload.toolName });
          case "QuestionAsked":
            return note(threadId, {
              asked: notificationLine(payload.questions[0].question) ?? "Waiting for your answer",
            });
          case "SpawnApprovalRequested":
            return note(threadId, {
              asked: notificationLine(`Start a ${payload.role} agent on ${payload.model}`) ?? payload.role,
            });
          case "AgentStateChanged":
            return Effect.gen(function* () {
              if (payload.state !== "failed" && payload.state !== "idle") return;
              if (completionReview()?.isRunning(threadId)) {
                const agents = yield* orchestrator.listAgents(threadId).pipe(Effect.orElseSucceed(() => []));
                if (
                  agents.some(
                    (agent) =>
                      agent.id === agentId && agent.parentId !== undefined && agent.role === REVIEWER_ROLE,
                  )
                )
                  return;
              }
              yield* note(threadId, payload.state === "failed" ? { failed: agentId } : { wentIdle: true });
            });
          default:
            return Effect.void;
        }
      }),
      Effect.forkScoped,
    );
  });
