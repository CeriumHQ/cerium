import {
  byteBatches,
  jsonBytes,
  MAX_DRAFT_BYTES,
  MAX_TASK_BYTES,
  UiEvents,
  CloudHistoryPage,
  type AccountDrafts,
  type AccountTasks,
  type AccountThreads,
  type DraftEntry,
  type TaskEntry,
  type UiEvent,
  type DeviceId,
  type ReadEntry,
  type RemoteThreadActionKind,
  type ThreadId,
  type CloudThreadStateView,
} from "@cerium/protocol";
import { Context, Effect, Layer, Option, PubSub, Schema, Stream, SubscriptionRef } from "effect";

import { Account, AccountError, type RelayEvent } from "./account.ts";

// The account's threads as a device knows them: every machine's, as the relay tells them, what was
// seen of them on any device, the drafts being written to them, and reading another machine's thread
// from the cloud copy. A desktop also keeps its own threads' copy current, which its backend does.

const empty: AccountThreads = { threads: [], read: [] };
const noDrafts: AccountDrafts = { ready: false, drafts: [] };
const noTasks: AccountTasks = { ready: false, tasks: [] };

const decodeEvents = Schema.decodeUnknownEffect(UiEvents);
const decodeHistoryPage = Schema.decodeUnknownEffect(CloudHistoryPage);

/** The account's threads after a notice from the relay. */
export const applyNotice = (current: AccountThreads, event: RelayEvent): AccountThreads => {
  switch (event._tag) {
    case "AccountThreads":
      return {
        ...(event.accountId === undefined ? {} : { accountId: event.accountId }),
        threads: event.threads,
        read: event.read,
      };
    case "ThreadsChanged": {
      const key = (machine: string, threadId: string) => `${machine}:${threadId}`;
      const gone = new Set(event.removed.map(({ machine, threadId }) => key(machine, threadId)));
      const changed = new Map(
        event.threads.map((each) => [key(each.machine, each.overview.thread.id), each]),
      );
      const kept = current.threads.filter((each) => {
        const id = key(each.machine, each.overview.thread.id);
        return !gone.has(id) && !changed.has(id);
      });
      // Removing only threads this device never had changes nothing every window must hear of.
      if (changed.size === 0 && kept.length === current.threads.length) return current;
      return { ...current, threads: [...kept, ...changed.values()] };
    }
    case "ReadChanged": {
      const seen = new Map(current.read.map((entry) => [entry.threadId, entry.seenAt]));
      let advanced = false;
      for (const { threadId, seenAt } of event.entries) {
        const known = seen.get(threadId);
        if (known !== undefined && known >= seenAt) continue;
        seen.set(threadId, Math.max(known ?? 0, seenAt));
        advanced = true;
      }
      // Each window is sent the whole account's threads again on a change; a repeat isn't one.
      if (!advanced) return current;
      return { ...current, read: [...seen].map(([threadId, seenAt]) => ({ threadId, seenAt })) };
    }
    default:
      return current;
  }
};

/** Each key's most recent draft of `current` and `changed`. */
export const latestDrafts = (
  current: ReadonlyArray<DraftEntry>,
  changed: ReadonlyArray<DraftEntry>,
): ReadonlyArray<DraftEntry> => {
  const byKey = new Map(current.map((entry) => [entry.key, entry]));
  for (const entry of changed) {
    const known = byKey.get(entry.key);
    if (known === undefined || entry.updatedAt > known.updatedAt) byKey.set(entry.key, entry);
  }
  return [...byKey.values()];
};

/** The account's drafts after a notice from the relay. */
export const applyDraftNotice = (current: AccountDrafts, event: RelayEvent): AccountDrafts => {
  switch (event._tag) {
    case "AccountDrafts":
      return { ready: true, drafts: latestDrafts(current.drafts, event.drafts) };
    case "DraftsChanged":
      return { ...current, drafts: latestDrafts(current.drafts, event.drafts) };
    // What the relay sends again on reconnecting replaces what may have been missed meanwhile.
    case "RelayLost":
      return { ...current, ready: false };
    default:
      return current;
  }
};

/** Each id's most recent task of `current` and `changed`. */
export const latestTasks = (
  current: ReadonlyArray<TaskEntry>,
  changed: ReadonlyArray<TaskEntry>,
): ReadonlyArray<TaskEntry> => {
  const byId = new Map(current.map((entry) => [entry.id, entry]));
  for (const entry of changed) {
    const known = byId.get(entry.id);
    if (known === undefined || entry.updatedAt > known.updatedAt) byId.set(entry.id, entry);
  }
  return [...byId.values()];
};

/** The account's tasks after a notice from the relay. */
export const applyTaskNotice = (current: AccountTasks, event: RelayEvent): AccountTasks => {
  switch (event._tag) {
    case "AccountTasks":
      return { ready: true, tasks: latestTasks(current.tasks, event.tasks) };
    case "TasksChanged":
      return { ...current, tasks: latestTasks(current.tasks, event.tasks) };
    case "RelayLost":
      return { ...current, ready: false };
    default:
      return current;
  }
};

export class CloudThreads extends Context.Service<
  CloudThreads,
  {
    /** Every thread of the account and what was seen of them, now and after every change. */
    readonly accountThreads: Stream.Stream<AccountThreads>;
    /** Another machine's thread, read from the cloud copy. */
    cloudEvents(machine: DeviceId, threadId: ThreadId): Effect.Effect<ReadonlyArray<UiEvent>, AccountError>;
    cloudHistory(
      machine: DeviceId,
      threadId: ThreadId,
      before?: number,
      state?: CloudThreadStateView,
    ): Effect.Effect<CloudHistoryPage, AccountError>;
    /** Tells the account's other devices these threads were seen here. */
    markRead(entries: ReadonlyArray<ReadEntry>): Effect.Effect<void, AccountError>;
    /** Archives, unarchives or deletes another machine's thread via the relay. */
    threadAction(
      machine: DeviceId,
      threadId: ThreadId,
      action: RemoteThreadActionKind,
    ): Effect.Effect<void, AccountError>;
    /** The account's drafts, now and after every change. */
    readonly accountDrafts: Stream.Stream<AccountDrafts>;
    /** Shares drafts written, sent or discarded here with the account's other devices. */
    saveDrafts(drafts: ReadonlyArray<DraftEntry>): Effect.Effect<void, AccountError>;
    /** The account's tasks, now and after every change. */
    readonly accountTasks: Stream.Stream<AccountTasks>;
    /** Shares tasks added, changed or deleted here with the account's other devices. */
    saveTasks(tasks: ReadonlyArray<TaskEntry>): Effect.Effect<void, AccountError>;
  }
>()("cerium/account/CloudThreads") {
  /** Requires `Account`. */
  static readonly layer = Layer.effect(
    CloudThreads,
    Effect.gen(function* () {
      const account = yield* Account;
      const threads = yield* SubscriptionRef.make<AccountThreads>(empty);
      const drafts = yield* SubscriptionRef.make<AccountDrafts>(noDrafts);
      const tasks = yield* SubscriptionRef.make<AccountTasks>(noTasks);

      // Most of what the relay says (an upload accepted, a tunnel's frame) changes neither, and every
      // value set goes whole to every window watching, so only a changed one is set.
      const changedFrom = <A>(current: A, next: A) => (next === current ? Option.none() : Option.some(next));
      yield* Effect.gen(function* () {
        const events = yield* account.relayEvents;
        while (true) {
          const event = yield* PubSub.take(events);
          switch (event._tag) {
            case "AccountThreads":
            case "ThreadsChanged":
            case "ReadChanged":
              yield* SubscriptionRef.updateSome(threads, (current) =>
                changedFrom(current, applyNotice(current, event)),
              );
              break;
            case "AccountDrafts":
            case "DraftsChanged":
              yield* SubscriptionRef.updateSome(drafts, (current) =>
                changedFrom(current, applyDraftNotice(current, event)),
              );
              break;
            case "AccountTasks":
            case "TasksChanged":
              yield* SubscriptionRef.updateSome(tasks, (current) =>
                changedFrom(current, applyTaskNotice(current, event)),
              );
              break;
            default:
              break;
          }
        }
      }).pipe(Effect.scoped, Effect.forkScoped);

      // Signed out, this device knows no account's threads, drafts or tasks.
      yield* account.changes.pipe(
        Stream.runForEach((state) =>
          state._tag === "SignedIn"
            ? Effect.void
            : Effect.all([
                SubscriptionRef.set(threads, empty),
                SubscriptionRef.set(drafts, noDrafts),
                SubscriptionRef.set(tasks, noTasks),
              ]),
        ),
        Effect.forkScoped,
      );

      return CloudThreads.of({
        accountThreads: SubscriptionRef.changes(threads),
        cloudEvents: (machine, threadId) =>
          account.readThread(machine, threadId).pipe(
            Effect.flatMap(decodeEvents),
            Effect.mapError((error) =>
              error._tag === "AccountError"
                ? error
                : new AccountError({ message: "Cerium's cloud sent a thread Cerium can't read." }),
            ),
          ),
        cloudHistory: (machine, threadId, before, state) => {
          const historyPage = () =>
            account.readThread(machine, threadId, before === undefined ? {} : { before });
          // If the relay can't finish upgrading a large old copy, bounded transcript pages still work.
          // Continuations are always transcript pages when the first answer indicated there are more.
          const read =
            state === undefined || before !== undefined
              ? historyPage()
              : account
                  .readThread(machine, threadId, { state })
                  .pipe(Effect.catchIf((error) => (error.status ?? 0) >= 500, historyPage));
          return read.pipe(
            // A relay not upgraded yet returns its legacy array, still validated by the usual schema.
            Effect.flatMap((value) =>
              Array.isArray(value)
                ? decodeEvents(value).pipe(Effect.map((events) => ({ events, more: false })))
                : decodeHistoryPage(value),
            ),
            Effect.mapError((error) =>
              error._tag === "AccountError"
                ? error
                : new AccountError({ message: "Cerium's cloud sent a history page Cerium can't read." }),
            ),
          );
        },
        markRead: (entries) =>
          Effect.forEach(
            byteBatches(entries),
            (batch) => account.send({ _tag: "MarkRead", entries: batch }),
            { discard: true },
          ),
        threadAction: (machine, threadId, action) =>
          account.send({ _tag: "ThreadAction", machine, threadId, action }),
        accountDrafts: SubscriptionRef.changes(drafts),
        // The relay tells the sender only of the edits that lost, so its own count as known once sent.
        saveDrafts: (entries) =>
          Effect.forEach(
            byteBatches(
              entries.filter(
                (entry) => entry.draft === undefined || jsonBytes(entry.draft) <= MAX_DRAFT_BYTES,
              ),
            ),
            (batch) =>
              account.send({ _tag: "SaveDrafts", drafts: batch }).pipe(
                Effect.andThen(
                  SubscriptionRef.update(drafts, (current) => ({
                    ...current,
                    drafts: latestDrafts(current.drafts, batch),
                  })),
                ),
              ),
            { discard: true },
          ),
        accountTasks: SubscriptionRef.changes(tasks),
        saveTasks: (entries) =>
          Effect.forEach(
            byteBatches(
              entries.filter((entry) => entry.task === undefined || jsonBytes(entry.task) <= MAX_TASK_BYTES),
            ),
            (batch) =>
              account.send({ _tag: "SaveTasks", tasks: batch }).pipe(
                Effect.andThen(
                  SubscriptionRef.update(tasks, (current) => ({
                    ...current,
                    tasks: latestTasks(current.tasks, batch),
                  })),
                ),
              ),
            { discard: true },
          ),
      });
    }),
  );
}
