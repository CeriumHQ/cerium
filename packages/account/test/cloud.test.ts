import type { AccountThreads, DeviceId, ThreadId, ThreadOverview } from "@cerium/protocol";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";

import { Account, AccountError } from "../src/account.ts";
import { applyDraftNotice, applyNotice, applyTaskNotice, CloudThreads } from "../src/cloud.ts";

const cloudLayer = (readThread: Account["Service"]["readThread"]) =>
  CloudThreads.layer.pipe(
    Layer.provide(
      Layer.succeed(Account, {
        changes: Stream.never,
        relayEvents: Effect.never,
        readThread,
      } as unknown as Account["Service"]),
    ),
  );

const overview = (id: string, title = id): ThreadOverview => ({
  thread: { id: id as ThreadId, title, mode: "work", createdAt: 1, updatedAt: 1 },
  agents: [],
  awaitingApproval: false,
});

describe("the account's threads", () => {
  const desk = "desk" as DeviceId;
  const laptop = "laptop" as DeviceId;
  const start: AccountThreads = {
    threads: [
      { machine: desk, overview: overview("a") },
      { machine: laptop, overview: overview("b") },
    ],
    read: [{ threadId: "a" as ThreadId, seenAt: 5 }],
  };

  it("identifies the relay's full snapshot, even when it clears the cached inbox", () => {
    const full = applyNotice(start, { _tag: "AccountThreads", accountId: "owner", threads: [], read: [] });
    expect(full).toEqual({ accountId: "owner", threads: [], read: [] });
    expect(applyNotice(full, { _tag: "ReadChanged", entries: [] }).accountId).toBe("owner");
    expect(applyNotice(full, { _tag: "ThreadsChanged", threads: [], removed: [] }).accountId).toBe("owner");
  });
  it("replace changed threads and drop removed ones", () => {
    const next = applyNotice(start, {
      _tag: "ThreadsChanged",
      threads: [{ machine: desk, overview: overview("a", "Renamed") }],
      removed: [{ machine: laptop, threadId: "b" as ThreadId }],
    });
    expect(next.threads.map((each) => [each.machine, each.overview.thread.title])).toEqual([
      ["desk", "Renamed"],
    ]);
  });

  it("keep the latest time each thread was seen", () => {
    const next = applyNotice(start, {
      _tag: "ReadChanged",
      entries: [
        { threadId: "a" as ThreadId, seenAt: 3 },
        { threadId: "b" as ThreadId, seenAt: 9 },
      ],
    });
    expect(next.read).toEqual([
      { threadId: "a", seenAt: 5 },
      { threadId: "b", seenAt: 9 },
    ]);
  });
  it("stay the same value when a notice changes nothing, so no window is sent them again", () => {
    expect(
      applyNotice(start, { _tag: "ReadChanged", entries: [{ threadId: "a" as ThreadId, seenAt: 5 }] }),
    ).toBe(start);
    expect(
      applyNotice(start, {
        _tag: "ThreadsChanged",
        threads: [],
        removed: [{ machine: desk, threadId: "b" as ThreadId }],
      }),
    ).toBe(start);
    expect(
      applyNotice(start, { _tag: "ReadChanged", entries: [{ threadId: "a" as ThreadId, seenAt: 6 }] }).read,
    ).toEqual([{ threadId: "a", seenAt: 6 }]);
  });
});

describe("the account's drafts", () => {
  it("are ready once the relay sent them, keeping each key's latest edit", () => {
    const sent = applyDraftNotice(
      { ready: false, drafts: [{ key: "a", updatedAt: 9, draft: "mine" }] },
      {
        _tag: "AccountDrafts",
        drafts: [
          { key: "a", updatedAt: 4, draft: "old" },
          { key: "b", updatedAt: 2 },
        ],
      },
    );
    expect(sent).toEqual({
      ready: true,
      drafts: [
        { key: "a", updatedAt: 9, draft: "mine" },
        { key: "b", updatedAt: 2 },
      ],
    });
  });

  it("take newer changes, and wait for the relay again once the connection drops", () => {
    const changed = applyDraftNotice(
      { ready: true, drafts: [{ key: "a", updatedAt: 1, draft: "old" }] },
      { _tag: "DraftsChanged", drafts: [{ key: "a", updatedAt: 3 }] },
    );
    expect(changed).toEqual({ ready: true, drafts: [{ key: "a", updatedAt: 3 }] });
    expect(applyDraftNotice(changed, { _tag: "RelayLost" }).ready).toBe(false);
  });
});

describe("the account's tasks", () => {
  it("are ready once the relay sent them, keeping each task's latest edit", () => {
    const sent = applyTaskNotice(
      { ready: false, tasks: [{ id: "a", updatedAt: 9, task: { title: "mine" } }] },
      {
        _tag: "AccountTasks",
        tasks: [
          { id: "a", updatedAt: 4, task: { title: "old" } },
          { id: "b", updatedAt: 2 },
        ],
      },
    );
    expect(sent).toEqual({
      ready: true,
      tasks: [
        { id: "a", updatedAt: 9, task: { title: "mine" } },
        { id: "b", updatedAt: 2 },
      ],
    });
  });

  it("take newer changes, and wait for the relay again once the connection drops", () => {
    const changed = applyTaskNotice(
      { ready: true, tasks: [{ id: "a", updatedAt: 1, task: { title: "old" } }] },
      { _tag: "TasksChanged", tasks: [{ id: "a", updatedAt: 3 }] },
    );
    expect(changed).toEqual({ ready: true, tasks: [{ id: "a", updatedAt: 3 }] });
    expect(applyTaskNotice(changed, { _tag: "RelayLost" }).ready).toBe(false);
  });
});

describe("cloudHistory", () => {
  it.effect("passes the cloud's own error through", () => {
    const denied = new AccountError({ status: 403, message: "Denied" });
    return Effect.gen(function* () {
      const cloud = yield* CloudThreads;
      const error = yield* cloud.cloudHistory("desk" as DeviceId, "thread" as ThreadId).pipe(Effect.flip);
      assert.strictEqual(error, denied);
      assert.strictEqual(error.status, 403);
    }).pipe(Effect.provide(cloudLayer(() => Effect.fail(denied))), Effect.scoped);
  });

  it.effect("describes a history page it can't decode", () =>
    Effect.gen(function* () {
      const cloud = yield* CloudThreads;
      const error = yield* cloud.cloudHistory("desk" as DeviceId, "thread" as ThreadId).pipe(Effect.flip);
      assert.instanceOf(error, AccountError);
      assert.strictEqual(error.message, "Cerium's cloud sent a history page Cerium can't read.");
    }).pipe(
      Effect.provide(cloudLayer(() => Effect.succeed({ events: "malformed", more: false }))),
      Effect.scoped,
    ),
  );
});
