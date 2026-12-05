import type { AgentId, Attachment, FromUser, InputItem, ThreadId } from "@cerium/protocol";
import { Deferred, Effect, Exit, Option, Queue } from "effect";

import type { AgentSessions } from "./agentSessions.ts";
import type { OrchestratorContext } from "./context.ts";
import { notAllowed, notFound, OrchestratorError, unavailable } from "./errors.ts";
import type { UserMessageExtras } from "./inputs.ts";
import { liveEvents, undeliveredIds } from "./rewind.ts";
import type { Rewinding } from "./rewinding.ts";
import type { Runtime } from "./runtime.ts";

/**
 * What reaches an agent's inbox from outside its team: the user's messages (and taking one back
 * before it is delivered), and Cerium's notices, held for its next turn or waking it.
 */
export const makeInbox = (ctx: OrchestratorContext, sessions: AgentSessions, rewinding: Rewinding) => {
  const {
    store,
    titles,
    worktrees,
    layerScope,
    runtimes,
    messageDelivery,
    untitled,
    held,
    threadWorktrees,
    checkouts,
    forAgent,
    inThread,
    agentInfo,
    makeId,
    emit,
    emitStored,
    holdNotice,
    recordNotice,
    endPause,
    updateThread,
  } = ctx;
  const { liveLead } = sessions;
  const { rewind } = rewinding;

  /** Gives a worktree planned with the message's first line the branch a quick model named for its change. */
  const renameProvisionalBranch = (threadId: ThreadId, branch: string, named: string) =>
    Effect.gen(function* () {
      const making = checkouts.get(threadId);
      if (making !== undefined) {
        const checkedOut = yield* Effect.exit(Deferred.await(making));
        if (Exit.isFailure(checkedOut)) return;
      }
      yield* inThread(threadId)(
        Effect.gen(function* () {
          const thread = yield* store.getThread(threadId).pipe(Effect.mapError(unavailable));
          const worktree = Option.isSome(thread) ? thread.value.worktree : undefined;
          if (worktree?.managed !== true || worktree.branch !== branch) return;
          const renamed = yield* worktrees.rename(worktree, named);
          if (renamed.branch === worktree.branch) return;
          yield* updateThread(threadId, { worktree: renamed });
          threadWorktrees.set(threadId, renamed);
        }),
      );
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("Couldn't rename a worktree branch", cause)));

  /**
   * Names a new thread from its first message while the lead works on it, unless the user
   * renamed the thread meanwhile. The lead's live feed tells the lists at once.
   */
  const nameThread = (
    lead: Runtime,
    naming: { readonly title: string; readonly naming: true; readonly worktreeBranch?: string },
    text: string,
    attachments: ReadonlyArray<Attachment>,
  ) =>
    Effect.gen(function* () {
      const { threadId, provider, model } = lead.info;
      const input = {
        agentId: lead.info.id,
        text,
        attachments: attachments.map((attachment) => attachment.name),
        lead: { provider, model },
      };
      // A branch names the change, not the conversation, so it gets its own name rather than the title's.
      const [title, branch] = yield* Effect.all(
        [titles.name(input), naming.worktreeBranch === undefined ? Effect.succeedNone : titles.branch(input)],
        { concurrency: 2 },
      );
      yield* inThread(threadId)(
        Effect.gen(function* () {
          if (Option.isNone(title) || untitled.get(threadId) !== naming) return;
          const thread = yield* store.getThread(threadId).pipe(Effect.mapError(unavailable));
          if (Option.isNone(thread) || thread.value.title !== naming.title) return;
          yield* updateThread(threadId, { title: title.value });
          yield* emit(lead, { _tag: "ThreadRenamed", title: title.value });
        }),
      );
      // The branch is the worktree's, so a thread the user renamed still gets one that names its change.
      if (naming.worktreeBranch !== undefined && Option.isSome(branch)) {
        yield* renameProvisionalBranch(threadId, naming.worktreeBranch, branch.value);
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Couldn't name a thread", cause)),
      Effect.ensuring(
        Effect.sync(() => {
          if (untitled.get(lead.info.threadId) === naming) untitled.delete(lead.info.threadId);
        }),
      ),
    );

  /**
   * The user's message to a lead; one a lead wrote for them when it started the thread says so.
   * With `rewindBefore`, the conversation first goes back to before that earlier message.
   */
  const acceptUserMessage = (
    agentId: AgentId,
    text: string,
    extras: UserMessageExtras & Pick<FromUser, "writtenBy"> = {},
    options: { readonly rewindBefore?: string } = {},
  ) => {
    const { attachments = [], mentions = [], writtenBy, sentVia } = extras;
    if (text.trim() === "" && attachments.length === 0) {
      return Effect.fail(new OrchestratorError({ reason: "invalid", message: "The message is empty." }));
    }
    return forAgent(agentId)(
      Effect.gen(function* () {
        if (options.rewindBefore !== undefined) yield* rewind(agentId, options.rewindBefore);
        const { rt, undelivered, notices } = yield* liveLead(agentId);
        // A message to a paused lead is sent at once: the user may know the limit is lifted.
        yield* endPause(rt, "message");
        const message: FromUser = {
          _tag: "FromUser",
          id: yield* makeId("msg"),
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(writtenBy ? { writtenBy } : {}),
          ...(sentVia ? { sentVia } : {}),
        };
        // Recorded before it waits on the session or a running turn, so the user sees it at once.
        messageDelivery.userTurn(rt.info.threadId);
        yield* emit(rt, { _tag: "MessageQueued", message });
        // Offered together, so the user's messages and any notices make one turn.
        // A turn in progress takes it at its next step, between tool calls. Marked first: the turn
        // loop clears the mark when it takes the inbox.
        rt.userWaiting = true;
        yield* Queue.offerAll(rt.inbox, [...undelivered, message, ...notices]);
        const intent = untitled.get(rt.info.threadId);
        if (intent !== undefined && intent.naming !== true) {
          if (text.trim() === "") untitled.delete(rt.info.threadId);
          else {
            const naming = { ...intent, naming: true } as const;
            untitled.set(rt.info.threadId, naming);
            yield* Effect.forkIn(nameThread(rt, naming, text, attachments), layerScope);
          }
        }
      }),
    );
  };

  const sendUserMessage = (agentId: AgentId, text: string, extras: UserMessageExtras = {}) =>
    acceptUserMessage(agentId, text, {
      ...(extras.attachments ? { attachments: extras.attachments } : {}),
      ...(extras.mentions ? { mentions: extras.mentions } : {}),
      ...(extras.sentVia ? { sentVia: extras.sentVia } : {}),
    });

  const editMessage = (agentId: AgentId, messageId: string, text: string, extras: UserMessageExtras = {}) =>
    acceptUserMessage(
      agentId,
      text,
      {
        ...(extras.attachments ? { attachments: extras.attachments } : {}),
        ...(extras.mentions ? { mentions: extras.mentions } : {}),
      },
      { rewindBefore: messageId },
    );

  // Under the accept permit, so a message being accepted can't slip between taking the inbox
  // and putting the rest back.

  const withdrawMessage = (agentId: AgentId, messageId: string) =>
    forAgent(agentId)(
      Effect.gen(function* () {
        const isIt = (item: InputItem) => item._tag === "FromUser" && item.id === messageId;
        const live = runtimes.get(agentId);
        const session = live !== undefined && !live.ended ? live : undefined;
        // A lead picked back up after a rewind holds what waited for the user's next message.
        const kept = held.get(agentId);
        let found = kept?.undelivered.some(isIt) === true;
        if (found && kept !== undefined) {
          held.set(agentId, { ...kept, undelivered: kept.undelivered.filter((item) => !isIt(item)) });
        }
        if (!found && session !== undefined) {
          // Only what still waits in the inbox: one the turn loop has taken is on its way in.
          const waiting = yield* Queue.clear(session.inbox);
          const rest = waiting.filter((item) => !isIt(item));
          found = rest.length < waiting.length;
          yield* Queue.offerAll(session.inbox, rest);
          // Nothing left of the user's to steer the running turn for.
          if (found) session.userWaiting = rest.some((item) => item._tag === "FromUser");
        }
        if (!found && session === undefined) {
          // A lead without a session keeps what it never took in its history, for its next one.
          const events = liveEvents(
            yield* store
              .listEvents(agentId, {
                tags: ["MessageQueued", "MessageWithdrawn", "TurnInput", "ConversationRewound"],
              })
              .pipe(Effect.mapError(unavailable)),
          );
          found = undeliveredIds(events).has(messageId);
        }
        if (!found) return false;
        const withdrawn = { _tag: "MessageWithdrawn", messageId } as const;
        if (session !== undefined) yield* emit(session, withdrawn);
        else {
          const info = yield* agentInfo(agentId);
          yield* emitStored(info, withdrawn);
        }
        return true;
      }),
    );

  const notify = (agentId: AgentId, text: string) =>
    Effect.gen(function* () {
      const rt = runtimes.get(agentId);
      if (rt === undefined || rt.ended) return;
      const notice = yield* recordNotice(rt, text);
      holdNotice(agentId, notice);
    });

  const wake = (agentId: AgentId, text: string) =>
    forAgent(agentId)(
      Effect.gen(function* () {
        const notice: InputItem = { _tag: "SystemNotice", text };
        const live = runtimes.get(agentId);
        if (live !== undefined && !live.ended) return yield* Queue.offer(live.inbox, notice);
        const stored = Option.getOrUndefined(
          yield* store.getAgent(agentId).pipe(Effect.mapError(unavailable)),
        );
        if (stored === undefined) return yield* notFound(`Agent ${agentId} does not exist.`);
        if (stored.parentId !== undefined) {
          return yield* notAllowed("That agent has ended: tell the thread's lead instead.");
        }
        const { rt, undelivered, notices } = yield* liveLead(agentId);
        yield* Queue.offerAll(rt.inbox, [...undelivered, notice, ...notices]);
      }),
    ).pipe(Effect.asVoid);

  return {
    acceptUserMessage,
    sendUserMessage,
    editMessage,
    withdrawMessage,
    notify,
    wake,
  };
};

export type Inbox = ReturnType<typeof makeInbox>;
