import {
  RelayMessage,
  utf8Bytes,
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
  historyStream,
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
  it("pages a historical upload by UTF-8 size and returns a jumbo singleton intact", () => {
    const events = ["early", "界".repeat(310_000), "later", "🦉".repeat(150_000)];
    const batch = { start: 0, events: JSON.stringify(events) };
    const last = cloudHistorySlice(batch);
    const middle = cloudHistorySlice(batch, last.before);
    const first = cloudHistorySlice(batch, middle.before);
    expect([first.events.length, middle.events.length, last.events.length]).toEqual([1, 1, 2]);
    expect([...first.events, ...middle.events, ...last.events]).toEqual(events);
    expect(first.more).toBe(false);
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
    expect([...accountThreadsJson(threads, read)][0]!).toBe(JSON.stringify(message));
    expect(decode([...accountThreadsJson(threads, read)][0]!)).toEqual(message);
    expect([...accountThreadsJson([], [])][0]!).toBe(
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
    expect([...accountDraftsJson(drafts)][0]!).toBe(JSON.stringify(message));
    expect(decode([...accountDraftsJson(drafts)][0]!)).toEqual(message);
    expect([...accountDraftsJson([])][0]!).toBe(JSON.stringify({ _tag: "AccountDrafts", drafts: [] }));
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
    expect([...accountTasksJson(tasks)][0]!).toBe(JSON.stringify(message));
    expect(decode([...accountTasksJson(tasks)][0]!)).toEqual(message);
  });
  it("replays an accumulated catalog with exactly one reset, including a large historical overview", () => {
    const rows = Array.from({ length: 10 }, (_, n) => ({
      machine: "desk",
      overview: JSON.stringify(overview(String(n), "界".repeat(n === 2 ? 320_000 : 70_000))),
    }));
    const pages = [...accountThreadsJson(rows, read)];
    expect(pages.length).toBeGreaterThan(1);
    const ids: string[] = [];
    let resets = 0;
    for (const json of pages) {
      expect(utf8Bytes(json)).toBeLessThan(1024 * 1024);
      const message = decode(json);
      if (message._tag === "AccountThreads") resets++;
      if (message._tag === "AccountThreads" || message._tag === "ThreadsChanged")
        ids.push(...message.threads.map((row) => row.overview.thread.id));
    }
    expect(resets).toBe(1);
    expect(ids).toEqual(rows.map((_, n) => String(n)));
  });

  it("sends accumulated multibyte drafts in order and marks the snapshot ready only at the end", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, n) => ({
        key: String(n),
        draft: JSON.stringify("文".repeat(75_000)),
        updatedAt: n + 1,
      })),
      { key: "gone", draft: null, updatedAt: 20 },
    ];
    const pages = [...accountDraftsJson(rows)];
    const keys: string[] = [];
    for (const [index, json] of pages.entries()) {
      expect(utf8Bytes(json)).toBeLessThan(1024 * 1024);
      const message = decode(json);
      expect(message._tag).toBe(index === pages.length - 1 ? "AccountDrafts" : "DraftsChanged");
      if (message._tag === "AccountDrafts" || message._tag === "DraftsChanged")
        keys.push(...message.drafts.map((entry) => entry.key));
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(keys).toEqual(rows.map((row) => row.key));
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

describe("a whole thread for older clients", () => {
  const read = async (uploads: ReadonlyArray<string>) => {
    const queue = [...uploads];
    let asked = 0;
    const stream = historyStream(() => {
      asked++;
      return queue.shift();
    });
    const chunks: Array<string> = [];
    const decoder = new TextDecoder();
    for await (const chunk of stream) chunks.push(decoder.decode(chunk));
    return { text: chunks.join(""), chunks, asked };
  };

  it("is the same JSON array the joined uploads were, one upload read at a time", async () => {
    const uploads = ['[{"id":"a"}]', "[]", '[{"id":"b"},{"id":"文🦉"}]', '[{"id":"c"}]'];
    const { text, chunks, asked } = await read(uploads);
    const joined = `[${uploads
      .map((events) => events.slice(1, -1))
      .filter((inner) => inner !== "")
      .join(",")}]`;
    expect(text).toBe(joined);
    expect(JSON.parse(text)).toEqual([{ id: "a" }, { id: "b" }, { id: "文🦉" }, { id: "c" }]);
    // The opening bracket, each non-empty upload, then the closing bracket.
    expect(chunks).toHaveLength(5);
    expect(asked).toBe(uploads.length + 1);
  });

  it("is an empty array for a thread with no uploads, or only empty ones", async () => {
    expect((await read([])).text).toBe("[]");
    expect((await read(["[]", "[]"])).text).toBe("[]");
  });
});
