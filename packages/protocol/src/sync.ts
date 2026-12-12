import { Schema, Struct } from "effect";

import { LenientArray, Skippable } from "./compat.ts";
import { AgentEvent } from "./events.ts";
import { DeviceId, EpochMillis, NonNegativeInt, ThreadId } from "./ids.ts";
import { AgentInfo, ThreadInfo } from "./orchestration.ts";
import { byteBatches, jsonBytes, jsonStringEnd, MAX_SYNC_BATCH_BYTES, utf8Bytes } from "./syncBytes.ts";
import { TaskEntry } from "./tasks.ts";

// Synced threads: every machine keeps a copy of its threads in the account's cloud, so every device
// sees every thread, and can read one whose machine is offline.

/**
 * An event as the UI and the cloud copy see it. The provider's original message stays in the store:
 * the UI never reads it, and it isn't always strict JSON (SDKs leave `undefined` fields in), which
 * would fail the whole response. Encoding drops keys a struct doesn't declare.
 */
export const UiEvent = AgentEvent.mapFields(Struct.omit(["raw"]));
export type UiEvent = typeof UiEvent.Type;

/** A thread's events, skipping those of kinds this version doesn't know. */
export const UiEvents = LenientArray(UiEvent);

/** A live event, read as `undefined` when it's of a kind this version doesn't know. */
export const LiveUiEvent = Skippable(UiEvent);

/** The server confirms the live subscription before a reader starts its history catch-up. */
export const LiveEventDelivery = Schema.Union([
  Schema.TaggedStruct("Subscribed", {}),
  Schema.TaggedStruct("Event", { event: LiveUiEvent }),
]);
export type LiveEventDelivery = typeof LiveEventDelivery.Type;

/** What the inbox needs about one thread. */
export const ThreadOverview = Schema.Struct({
  thread: ThreadInfo,
  agents: Schema.Array(AgentInfo),
  awaitingApproval: Schema.Boolean,
});
export type ThreadOverview = typeof ThreadOverview.Type;

/** Threads, skipping any this version can't read, such as one led by a provider it doesn't know. */
export const ThreadOverviews = LenientArray(ThreadOverview);

/** A thread of the account, with the machine it lives on. */
export const AccountThread = Schema.Struct({ machine: DeviceId, overview: ThreadOverview });
export type AccountThread = typeof AccountThread.Type;

/** The account's threads, skipping any this version can't read. */
const AccountThreadList = LenientArray(AccountThread);

/** When a thread was last seen, on any of the account's devices, by its last activity then. */
export const ReadEntry = Schema.Struct({ threadId: ThreadId, seenAt: EpochMillis });
export type ReadEntry = typeof ReadEntry.Type;

/** Every thread of the account and what has been seen of them, as a device knows them. */
export const AccountThreads = Schema.Struct({
  /** Set by the receiving device once its relay sends a full snapshot, even an empty one. */
  accountId: Schema.optionalKey(Schema.String),
  threads: AccountThreadList,
  read: Schema.Array(ReadEntry),
});
export type AccountThreads = typeof AccountThreads.Type;

/**
 * A message being written, as the account's devices share it: keyed by its thread's id, or
 * `new:<uuid>` for a thread not started yet, and gone (`draft` absent) once sent, emptied or
 * discarded. The most recent edit wins. Its content is the UI's to read, so a version that writes
 * something new into it never makes another version's relay or device drop the message.
 */
export const DraftEntry = Schema.Struct({
  key: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  updatedAt: EpochMillis,
  draft: Schema.optionalKey(Schema.Json),
});
export type DraftEntry = typeof DraftEntry.Type;

/**
 * The account's drafts as a device knows them: `ready` once the relay sent them since this
 * device last connected, before which the list may be missing some.
 */
export const AccountDrafts = Schema.Struct({ ready: Schema.Boolean, drafts: Schema.Array(DraftEntry) });
export type AccountDrafts = typeof AccountDrafts.Type;

/** The relay keeps a draft only while its content stays under this size. */
export const MAX_DRAFT_BYTES = 256_000;

/**
 * One of the user's own tasks (the rail's Tasks), as the account's devices share it: keyed by an id
 * its device made, and gone (`task` absent) once deleted. The most recent edit wins. Like a draft's,
 * its content is the UI's to read, so the relay keeps whatever a newer version writes into it.
 */
export const AccountTasks = Schema.Struct({ ready: Schema.Boolean, tasks: Schema.Array(TaskEntry) });
export type AccountTasks = typeof AccountTasks.Type;

/** What another device can ask a machine to do to one of its threads, even while it is offline. */
export const RemoteThreadActionKind = Schema.Literals(["archive", "unarchive", "delete"]);
export type RemoteThreadActionKind = typeof RemoteThreadActionKind.Type;

/** A queued action waiting for the machine that owns `threadId` to apply it locally. */
export const PendingThreadAction = Schema.Struct({
  threadId: ThreadId,
  action: RemoteThreadActionKind,
  at: EpochMillis,
});
export type PendingThreadAction = typeof PendingThreadAction.Type;

/** Streamed text isn't kept in the cloud copy: each stream ends in a completed event that holds it all. */
export const isStreamDelta = (tag: string) => tag === "MessageDelta" || tag === "ReasoningDelta";

/** What a desktop sends its relay socket to keep the cloud copy current. */
export const SyncMessage = Schema.Union([
  /** These threads of the sender, new or changed. */
  Schema.TaggedStruct("SyncThreads", { threads: ThreadOverviews }),
  /** These threads of the sender are gone. */
  Schema.TaggedStruct("SyncRemoved", { threadIds: Schema.Array(ThreadId) }),
  /**
   * A thread's events from position `start` on, in the order the machine stored them. The relay
   * keeps what follows what it has, and answers `SyncAccepted` with how many it has now. Strict,
   * unlike other lists of events: a skipped event would throw the counts off.
   */
  Schema.TaggedStruct("SyncEvents", {
    threadId: ThreadId,
    start: NonNegativeInt,
    events: Schema.Array(UiEvent),
  }),
  /** The user saw these threads, on this device. */
  Schema.TaggedStruct("MarkRead", { entries: Schema.Array(ReadEntry) }),
  /** Drafts written, sent or discarded on this device. */
  Schema.TaggedStruct("SaveDrafts", { drafts: Schema.Array(DraftEntry) }),
  /** Tasks added, changed or deleted on this device. A relay before tasks drops it unread. */
  Schema.TaggedStruct("SaveTasks", { tasks: Schema.Array(TaskEntry) }),
  /** Another device asks to archive, unarchive or delete a thread owned by `machine`. */
  Schema.TaggedStruct("ThreadAction", {
    machine: DeviceId,
    threadId: ThreadId,
    action: RemoteThreadActionKind,
  }),
  /** The owning desktop applied (or no longer has) a queued remote action stamped at `at`. */
  Schema.TaggedStruct("ThreadActionDone", { threadId: ThreadId, at: EpochMillis }),
]);
export type SyncMessage = typeof SyncMessage.Type;

/** What the relay tells devices about the cloud copy. */
export const SyncNotice = Schema.Union([
  /** On connecting, to a desktop: how many events of each of its threads the cloud has. */
  Schema.TaggedStruct("SyncCursors", {
    threads: Schema.Record(ThreadId, NonNegativeInt),
    more: Schema.optionalKey(Schema.Boolean),
  }),
  /** After `SyncEvents`: how many of the thread's events the cloud has now. */
  Schema.TaggedStruct("SyncAccepted", { threadId: ThreadId, count: NonNegativeInt }),
  /** Queued archive/unarchive/delete actions for this desktop to apply to its own threads. */
  Schema.TaggedStruct("PendingThreadActions", { actions: Schema.Array(PendingThreadAction) }),
  /** On connecting: every thread of the account, and what has been seen. */
  Schema.TaggedStruct("AccountThreads", {
    threads: AccountThreadList,
    read: Schema.Array(ReadEntry),
  }),
  /** Threads that changed or went, on another machine. */
  Schema.TaggedStruct("ThreadsChanged", {
    threads: AccountThreadList,
    removed: Schema.Array(Schema.Struct({ machine: DeviceId, threadId: ThreadId })),
  }),
  /** Threads seen on some device. */
  Schema.TaggedStruct("ReadChanged", { entries: Schema.Array(ReadEntry) }),
  /** On connecting: every draft of the account, gone ones included for a while. */
  Schema.TaggedStruct("AccountDrafts", { drafts: Schema.Array(DraftEntry) }),
  /**
   * Drafts changed on another connection; or, to the one that sent them, the newer drafts its
   * edits lost to.
   */
  Schema.TaggedStruct("DraftsChanged", { drafts: Schema.Array(DraftEntry) }),
  /** On connecting: every task of the account, deleted ones included for a while. */
  Schema.TaggedStruct("AccountTasks", { tasks: Schema.Array(TaskEntry) }),
  /**
   * Tasks changed on another connection; or, to the one that sent them, the newer tasks its edits
   * lost to.
   */
  Schema.TaggedStruct("TasksChanged", { tasks: Schema.Array(TaskEntry) }),
]);
export type SyncNotice = typeof SyncNotice.Type;

export interface SerializedValue<A> {
  readonly value: A;
  readonly json: string;
  readonly bytes: number;
}

const serialized = <A>(value: A): SerializedValue<A> => {
  const json = JSON.stringify(value);
  return { value, json, bytes: utf8Bytes(json) };
};

/**
 * Bound a cloud event and keep its serialized JSON and UTF-8 byte count so callers don't
 * re-stringify or re-measure it during batching and storage.
 */
export const boundedCloudEventSerialized = (event: UiEvent): SerializedValue<UiEvent> => {
  const initial = serialized(event);
  if (initial.bytes + 2 <= MAX_SYNC_BATCH_BYTES) return initial;
  const shorten = (value: unknown): unknown => {
    if (typeof value === "string" && value.length > 50_000)
      return value.slice(0, jsonStringEnd(value, 0, 50_000)) + "\n… (shortened in the cloud copy)";
    if (Array.isArray(value)) return value.map(shorten);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shorten(inner)]));
    return value;
  };
  // Imported identifiers are normally short. Keep a bounded identity even for malformed historical
  // metadata. Upload cursors always use the original local id.
  const compactId = <A extends string>(id: A): A =>
    id.length <= 4096 ? id : (`${id.slice(0, 256)}…${event.at}-${event.sequence}` as A);
  const shortened = {
    ...event,
    id: compactId(event.id),
    agentId: compactId(event.agentId),
    threadId: compactId(event.threadId),
    payload: shorten(event.payload) as UiEvent["payload"],
  };
  const shortenedSerialized = serialized(shortened);
  if (shortenedSerialized.bytes + 2 <= MAX_SYNC_BATCH_BYTES) return shortenedSerialized;
  const text = `${event.payload._tag} was too large to include in the cloud copy.`;
  const payload = shortened.payload;
  if (payload._tag === "ToolCallCompleted")
    return serialized({ ...shortened, payload: { ...payload, output: text } });
  if (payload._tag === "ToolCallStarted")
    return serialized({ ...shortened, payload: { ...payload, input: text } });
  return serialized({ ...shortened, payload: { _tag: "NoticeHeld", id: shortened.id, text } });
};

/** A cloud event must fit a singleton batch even when a tool produced thousands of small values. */
export const boundedCloudEvent = (event: UiEvent): UiEvent => boundedCloudEventSerialized(event).value;

/** Bound an overview and keep its serialized JSON and UTF-8 byte count. */
export const boundedOverviewSerialized = (overview: ThreadOverview): SerializedValue<ThreadOverview> => {
  const initial = serialized(overview);
  if (initial.bytes + 2 <= MAX_SYNC_BATCH_BYTES) return initial;
  const { id, title, mode, createdAt, updatedAt, archivedAt, laterUntil } = overview.thread;
  const compact = {
    ...overview,
    thread: {
      id,
      title: title.slice(0, 1000),
      mode,
      createdAt,
      updatedAt,
      ...(archivedAt === undefined ? {} : { archivedAt }),
      ...(laterUntil === undefined ? {} : { laterUntil }),
    },
    agents: [],
  };
  // Keep project, fork and worktree details when the agent list was what made the row large.
  if (jsonBytes({ ...overview, agents: [] }) < MAX_SYNC_BATCH_BYTES / 2) compact.thread = overview.thread;
  const limit = MAX_SYNC_BATCH_BYTES - jsonBytes(compact) - 2;
  const agents = overview.agents.filter((agent) => jsonBytes(agent) + 2 <= limit);
  const lead = agents.find((agent) => agent.role === "lead");
  const ordered = lead === undefined ? agents : [lead, ...agents.filter((agent) => agent !== lead)];
  return serialized({ ...compact, agents: byteBatches(ordered, jsonBytes, limit).next().value ?? [] });
};

/** Keep an unusually large overview usable in the cloud, including its lead and recent state. */
export const boundedOverview = (overview: ThreadOverview): ThreadOverview =>
  boundedOverviewSerialized(overview).value;

/**
 * Merge adjacent contiguous `MessageDelta`/`ReasoningDelta` events from the same agent and message
 * into one event. Leaves non-delta events and non-contiguous offsets untouched so ordering and
 * semantics remain identical.
 */
export const coalesceUiEvents = <E extends UiEvent>(events: ReadonlyArray<E>): ReadonlyArray<E> => {
  if (events.length < 2) return events;
  let merged: Array<E> | undefined;
  let prev = events[0]!;
  for (let i = 1; i < events.length; i++) {
    const next = events[i]!;
    const pp = prev.payload;
    const np = next.payload;
    if (
      prev.agentId === next.agentId &&
      prev.threadId === next.threadId &&
      (pp._tag === "MessageDelta" || pp._tag === "ReasoningDelta") &&
      np._tag === pp._tag &&
      pp.messageId === np.messageId &&
      pp.offset !== undefined &&
      np.offset !== undefined &&
      pp.offset + pp.text.length === np.offset
    ) {
      if (merged === undefined) {
        merged = events.slice(0, i);
      }
      prev = {
        ...next,
        payload: {
          ...pp,
          text: pp.text + np.text,
        },
      } as E;
      merged[merged.length - 1] = prev;
    } else {
      if (merged !== undefined) merged.push(next);
      prev = next;
    }
  }
  return merged ?? events;
};
