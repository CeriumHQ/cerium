import {
  RelayMessage,
  type AgentId,
  type DeviceId,
  type DraftEntry,
  type TaskEntry,
  type ThreadId,
  type ThreadOverview,
} from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  accountDraftsJson,
  accountTasksJson,
  accountThreadsJson,
  appendBatch,
  cloudHistorySlice,
  withArchivedState,
} from "../src/sync.ts";

describe("cloud history pages", () => {
  it("continues within an immutable upload and then at the previous upload without gaps", () => {
    const events = Array.from({ length: 600 }, (_, n) => n);
    const batch = { start: 100, events: JSON.stringify(events) };
    const last = cloudHistorySlice(batch);
    const middle = cloudHistorySlice(batch, last.before);
    const first = cloudHistorySlice(batch, middle.before);
    expect(last.events).toHaveLength(256);
    expect(middle.events).toHaveLength(256);
    expect([...first.events, ...middle.events, ...last.events]).toEqual(events);
    expect(first.before).toBe(100);
    expect(first.more).toBe(true);
    expect(
      cloudHistorySlice({ start: 0, events: JSON.stringify(events.slice(0, 100)) }, first.before),
    ).toEqual({ events: events.slice(0, 100), before: 0, more: false });
  });
});

describe("appending a batch to the cloud copy", () => {
  it("keeps a batch that follows on from what the cloud has", () => {
    expect(appendBatch(3, 3, ["d", "e"])).toEqual({ keep: ["d", "e"], count: 5 });
    expect(appendBatch(0, 0, ["a"])).toEqual({ keep: ["a"], count: 1 });
  });

  it("trims what the cloud already has from a batch sent again", () => {
    expect(appendBatch(5, 3, ["d", "e", "f"])).toEqual({ keep: ["f"], count: 6 });
    expect(appendBatch(5, 3, ["d", "e"])).toEqual({ keep: [], count: 5 });
  });

  it("keeps nothing from a batch past a gap, so the machine resends from what the cloud has", () => {
    expect(appendBatch(2, 4, ["e", "f"])).toEqual({ keep: [], count: 2 });
  });
});

describe("what a device is sent on connecting", () => {
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(RelayMessage));
  const overview = (id: string, title: string): ThreadOverview => ({
    thread: {
      id: id as ThreadId,
      title,
      mode: "work",
      cwd: "C:\\Users\\me\\repo",
      createdAt: 1,
      updatedAt: 2,
    },
    agents: [
      {
        id: `${id}-lead` as AgentId,
        threadId: id as ThreadId,
        role: "lead",
        provider: "claude",
        model: "opus",
        access: "ask",
        state: "idle",
        createdAt: 1,
        updatedAt: 2,
      },
    ],
    awaitingApproval: true,
  });
  // Stored as the relay stores them: the JSON of what it decoded.
  const threads = [
    { machine: "desk", overview: JSON.stringify(overview("a", 'Quotes " and \\ and </script>')) },
    { machine: "laptop", overview: JSON.stringify(overview("b", "Ünïcødé \u2028 \ud83d\ude80 \ud800")) },
  ];
  const read = [{ threadId: "a" as ThreadId, seenAt: 5 }];
  const drafts = [
    { key: "a", updatedAt: 7, draft: JSON.stringify({ text: 'Hi "there"\n', images: [1, 2.5, null] }) },
    { key: "new:1", updatedAt: 8, draft: null },
  ];

  it("sends the stored overviews as the very bytes parsing and stringifying each would", () => {
    const message = {
      _tag: "AccountThreads",
      threads: threads.map((row) => ({
        machine: row.machine as DeviceId,
        overview: JSON.parse(row.overview) as ThreadOverview,
      })),
      read,
    } satisfies RelayMessage;
    expect(accountThreadsJson(threads, read)).toBe(JSON.stringify(message));
    expect(decode(accountThreadsJson(threads, read))).toEqual(message);
    expect(accountThreadsJson([], [])).toBe(
      JSON.stringify({ _tag: "AccountThreads", threads: [], read: [] }),
    );
  });

  it("sends the stored drafts likewise, leaving out the content of gone ones", () => {
    const message = {
      _tag: "AccountDrafts",
      drafts: drafts.map((row): DraftEntry => ({
        key: row.key,
        updatedAt: row.updatedAt,
        ...(row.draft === null
          ? {}
          : { draft: JSON.parse(row.draft) as Exclude<DraftEntry["draft"], undefined> }),
      })),
    } satisfies RelayMessage;
    expect(accountDraftsJson(drafts)).toBe(JSON.stringify(message));
    expect(decode(accountDraftsJson(drafts))).toEqual(message);
    expect(accountDraftsJson([])).toBe(JSON.stringify({ _tag: "AccountDrafts", drafts: [] }));
  });

  it("sends the stored tasks likewise, leaving out the content of deleted ones", () => {
    const tasks = [
      { id: "t1", updatedAt: 3, task: JSON.stringify({ title: 'Ship "it"', done: false }) },
      { id: "t2", updatedAt: 4, task: null },
    ];
    const message = {
      _tag: "AccountTasks",
      tasks: tasks.map((row): TaskEntry => ({
        id: row.id,
        updatedAt: row.updatedAt,
        ...(row.task === null ? {} : { task: JSON.parse(row.task) as Exclude<TaskEntry["task"], undefined> }),
      })),
    } satisfies RelayMessage;
    expect(accountTasksJson(tasks)).toBe(JSON.stringify(message));
    expect(decode(accountTasksJson(tasks))).toEqual(message);
  });
});

describe("queued archive and unarchive state", () => {
  const base: ThreadOverview = {
    thread: {
      id: "thr_1" as ThreadId,
      title: "Offline thread",
      mode: "work",
      createdAt: 1,
      updatedAt: 2,
      laterUntil: 999,
    },
    agents: [],
    awaitingApproval: false,
  };

  it("sets archivedAt and clears laterUntil when archiving, and removes archivedAt when unarchiving", () => {
    const archived = withArchivedState(base, "archive", 500);
    expect(archived.thread.archivedAt).toBe(500);
    expect(archived.thread.laterUntil).toBeUndefined();
    const restored = withArchivedState(archived, "unarchive", 600);
    expect(restored.thread.archivedAt).toBeUndefined();
  });
});
