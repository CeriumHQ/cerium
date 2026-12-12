import {
  boundedCloudEventSerialized,
  boundedOverviewSerialized,
  byteBatches,
  jsonBytes,
  MAX_SYNC_BATCH_BYTES,
  utf8Bytes,
  utf8Fits,
  type ReadEntry,
  type ThreadOverview,
  type UiEvent,
} from "@cerium/protocol";

// The cloud copy of each thread: its events in the order the machine
// stored them, appended in batches. A batch can arrive again (its answer was lost) or out of turn
// (an earlier one was), so the relay keeps only what follows on from what it has. A device that
// connects is sent the threads' overviews and the account's drafts as the relay stored them.

export interface Appended<A> {
  /** The events to store, starting at the count the cloud had. */
  readonly keep: ReadonlyArray<A>;
  /** How many of the thread's events the cloud has afterwards. */
  readonly count: number;
}

/**
 * What a batch adds to a thread the cloud has `stored` events of. A batch starting past them leaves
 * a gap, so nothing is kept and the machine resends from `stored`; one starting earlier is trimmed.
 */
export const appendBatch = <A>(stored: number, start: number, events: ReadonlyArray<A>): Appended<A> => {
  if (start > stored) return { keep: [], count: stored };
  const keep = events.slice(stored - start);
  return { keep, count: stored + keep.length };
};

/**
 * Older clients counted code units. Split their accepted suffix into byte-bounded SQLite rows,
 * keeping each row's pre-serialized JSON to avoid re-stringifying on insert.
 */
export function* eventUploadSerializedRows(start: number, events: ReadonlyArray<UiEvent>) {
  const serialized = events.map(boundedCloudEventSerialized);
  for (const batch of byteBatches(serialized, (entry) => entry.bytes)) {
    const values: Array<UiEvent> = new Array(batch.length);
    const jsons: Array<string> = new Array(batch.length);
    for (let i = 0; i < batch.length; i++) {
      values[i] = batch[i]!.value;
      jsons[i] = batch[i]!.json;
    }
    yield { start, events: values, json: `[${jsons.join(",")}]` };
    start += batch.length;
  }
}

/** Older clients counted code units. Split their accepted suffix into byte-bounded SQLite rows. */
export function* eventUploadRows(start: number, events: ReadonlyArray<UiEvent>) {
  for (const { start: batchStart, events: batch } of eventUploadSerializedRows(start, events)) {
    yield { start: batchStart, events: batch };
  }
}

/** The latest bounded part of one immutable upload, continued by its exclusive append position. */
export const cloudHistorySlice = (
  batch: { readonly start: number; readonly events: string },
  before?: number,
) => {
  const events: ReadonlyArray<unknown> = JSON.parse(batch.events);
  const end = Math.min(events.length, before === undefined ? events.length : before - batch.start);
  let start = end;
  let size = 2;
  while (start > 0 && end - start < 256) {
    const bytes = jsonBytes(events[start - 1]) + (start === end ? 0 : 1);
    // Historical uploads can contain a single event over the new budget. Return it alone over HTTP.
    if (start !== end && size + bytes > MAX_SYNC_BATCH_BYTES) break;
    start--;
    size += bytes;
  }
  return { events: events.slice(start, end), before: batch.start + start, more: batch.start + start > 0 };
};

/**
 * Same result as `JSON.stringify(cloudHistorySlice(batch, before))`, reusing the stored JSON
 * verbatim when the whole batch fits, or serializing each selected event once.
 */
export const cloudHistorySliceJson = (
  batch: { readonly start: number; readonly events: string },
  before?: number,
): string => {
  const events: ReadonlyArray<unknown> = JSON.parse(batch.events);
  const end = Math.min(events.length, before === undefined ? events.length : before - batch.start);
  if (end === events.length && end <= 256 && utf8Fits(batch.events, MAX_SYNC_BATCH_BYTES)) {
    return `{"events":${batch.events},"before":${batch.start},"more":${batch.start > 0}}`;
  }
  let start = end;
  let size = 2;
  const serializedReversed: Array<string> = [];
  while (start > 0 && end - start < 256) {
    const json = JSON.stringify(events[start - 1]);
    const bytes = utf8Bytes(json) + (start === end ? 0 : 1);
    if (start !== end && size + bytes > MAX_SYNC_BATCH_BYTES) break;
    serializedReversed.push(json);
    start--;
    size += bytes;
  }
  serializedReversed.reverse();
  const nextBefore = batch.start + start;
  return `{"events":[${serializedReversed.join(",")}],"before":${nextBefore},"more":${nextBefore > 0}}`;
};

/** Each frame embeds SQLite's JSON directly. Only an oversized historical overview needs decoding. */
export function* accountThreadsJson(
  threads: Iterable<{ readonly machine: string; readonly overview: string }>,
  read: Iterable<ReadEntry>,
) {
  function* rows() {
    for (const { machine, overview } of threads) {
      const json = !utf8Fits(overview, MAX_SYNC_BATCH_BYTES - 2)
        ? boundedOverviewSerialized(JSON.parse(overview) as ThreadOverview).json
        : overview;
      const entry = `{"machine":${JSON.stringify(machine)},"overview":${json}}`;
      yield { entry, bytes: utf8Bytes(entry) };
    }
  }
  const overviews = byteBatches(rows(), (row) => row.bytes);
  const reads = byteBatches(read);
  const firstBatch: ReadonlyArray<{ readonly entry: string; readonly bytes: number }> =
    overviews.next().value ?? [];
  const threadsJson = firstBatch.map((row) => row.entry).join(",");
  const threadsBytes =
    firstBatch.length === 0
      ? 0
      : firstBatch.reduce((total, row) => total + row.bytes, 0) + (firstBatch.length - 1);
  const firstRead = reads.next().value ?? [];
  const readsJson = JSON.stringify(firstRead);
  const together = threadsBytes + utf8Bytes(readsJson) <= MAX_SYNC_BATCH_BYTES;
  yield `{"_tag":"AccountThreads","threads":[${threadsJson}],"read":${together ? readsJson : "[]"}}`;
  for (const batch of overviews)
    yield `{"_tag":"ThreadsChanged","threads":[${batch.map((row) => row.entry).join(",")}],"removed":[]}`;
  if (!together) yield `{"_tag":"ReadChanged","entries":${readsJson}}`;
  for (const entries of reads) yield JSON.stringify({ _tag: "ReadChanged", entries });
}

/**
 * A whole thread's events as the one JSON array older clients read, written as it's read: each
 * stored upload is already a JSON array, so only its brackets go. `next` gives the uploads in order,
 * one at a time, so the relay holds one upload in memory instead of the whole thread.
 */
export const historyStream = (next: () => string | undefined): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let first = true;
  let open = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!open) {
        open = true;
        controller.enqueue(encoder.encode("["));
        return;
      }
      // An empty upload adds nothing; keep reading until there is something to send or no more.
      for (let events = next(); events !== undefined; events = next()) {
        const inner = events.slice(1, -1);
        if (inner === "") continue;
        controller.enqueue(encoder.encode(first ? inner : `,${inner}`));
        first = false;
        return;
      }
      controller.enqueue(encoder.encode("]"));
      controller.close();
    },
  });
};

type DraftRow = { readonly key: string; readonly updatedAt: number; readonly draft: string | null };
type TaskRow = { readonly id: string; readonly updatedAt: number; readonly task: string | null };

/** Earlier pages merge as changes. The final snapshot tells the client it may reconcile local edits. */
function* snapshotJson(tag: "Drafts" | "Tasks", rows: Iterable<string>) {
  let last: string[] = [];
  const key = tag === "Drafts" ? "drafts" : "tasks";
  for (const batch of byteBatches(rows, utf8Bytes)) {
    if (last.length > 0) yield `{"_tag":"${tag}Changed","${key}":[${last.join(",")}]}`;
    last = batch;
  }
  yield `{"_tag":"Account${tag}","${key}":[${last.join(",")}]}`;
}

export function* accountDraftsJson(drafts: Iterable<DraftRow>) {
  function* rows() {
    for (const { key, updatedAt, draft } of drafts)
      yield `{"key":${JSON.stringify(key)},"updatedAt":${updatedAt}${draft === null ? "" : `,"draft":${draft}`}}`;
  }
  yield* snapshotJson("Drafts", rows());
}

export function* accountTasksJson(tasks: Iterable<TaskRow>) {
  function* rows() {
    for (const { id, updatedAt, task } of tasks)
      yield `{"id":${JSON.stringify(id)},"updatedAt":${updatedAt}${task === null ? "" : `,"task":${task}`}}`;
  }
  yield* snapshotJson("Tasks", rows());
}

/** Applies a queued archive or unarchive action to a stored overview without losing its other fields. */
export const withArchivedState = (
  overview: ThreadOverview,
  action: "archive" | "unarchive",
  at: number,
): ThreadOverview => {
  if (action === "archive") {
    const { laterUntil: _, ...thread } = overview.thread;
    return { ...overview, thread: { ...thread, archivedAt: at } };
  }
  const { archivedAt: _, ...thread } = overview.thread;
  return { ...overview, thread };
};
