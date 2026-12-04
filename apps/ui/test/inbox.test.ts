import type { ThreadId } from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";

import { archiveConfirmed } from "../src/features/threads/Inbox.tsx";
import { toThreadSummary } from "../src/backend/view.ts";
import { offersNext } from "../src/features/threads/NextWaitingPill.tsx";
import { wordmark } from "../src/features/threads/ProjectBadge.tsx";
import { triageThreads } from "../src/features/threads/TriageSheet.tsx";
import { inboxFocusAfterRemoval, inboxNavigationTarget } from "../src/features/threads/inboxNavigation.ts";
import {
  archivedThreads,
  canArchive,
  entryThreads,
  groupRuns,
  isListed,
  nextWaitingThread,
  renamedTitle,
  sameSummary,
  type ThreadSummary,
} from "../src/features/threads/model.ts";
import { togglePin, withPinned } from "../src/features/threads/pins.ts";
import { isUnread } from "../src/features/threads/readState.ts";
import {
  chatSections,
  filterInboxEntries,
  firstOf,
  inboxProjects,
  inboxSections,
} from "../src/features/threads/sections.ts";
import { whenAgo } from "../src/lib/time.ts";

const now = new Date(2026, 9, 18, 15, 0).getTime();
const HOUR = 3_600_000;

const thread = (id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  title: id,
  mode: "work",
  project: "cerium",
  folder: "C:/code/cerium",
  status: "idle",
  providers: ["claude"],
  unread: false,
  updatedAt: now - HOUR,
  ...overrides,
});

const layout = (sections: ReturnType<typeof inboxSections>) =>
  sections.map(({ label, threads }) => [label, threads.map(({ id }) => id)]);

describe("nextWaitingThread", () => {
  it("prioritizes approvals and unread failures across both modes and wraps", () => {
    const threads = [
      thread("unread", { unread: true, updatedAt: now + 1 }),
      thread("failed", { status: "failed", unread: true, updatedAt: now - 1 }),
      thread("approval", { status: "awaitingApproval", mode: "chat", updatedAt: now }),
      thread("other-approval", { status: "awaitingApproval", updatedAt: now - 2 }),
    ];
    expect(nextWaitingThread(threads, "unread")?.id).toBe("approval");
    expect(nextWaitingThread(threads, "approval")?.id).toBe("failed");
    expect(nextWaitingThread(threads, "failed")?.id).toBe("other-approval");
    expect(nextWaitingThread(threads, "other-approval")?.id).toBe("approval");
  });

  it("falls back to unread threads and skips archived threads and seen failures", () => {
    const threads = [
      thread("archived", { unread: true, archivedAt: now }),
      thread("failed", { status: "failed", updatedAt: now }),
      thread("beta", { unread: true }),
      thread("alpha", { unread: true }),
    ];
    expect(nextWaitingThread(threads, undefined)?.id).toBe("alpha");
    expect(nextWaitingThread(threads, "alpha")?.id).toBe("beta");
    expect(nextWaitingThread(threads, "beta")?.id).toBe("alpha");
    expect(nextWaitingThread(threads.slice(0, 2), undefined)).toBeUndefined();
  });

  it("skips the current thread when it is the sole waiting match", () => {
    const waiting = thread("waiting", { status: "awaitingApproval", archivedAt: now });
    expect(nextWaitingThread([waiting], undefined)?.id).toBe("waiting");
    expect(nextWaitingThread([waiting], "waiting")).toBeUndefined();
    expect(nextWaitingThread([waiting, thread("unread", { unread: true })], "waiting")?.id).toBe("unread");
  });
});

describe("inboxSections", () => {
  it("puts what needs the user first, then work in progress, then unread, then history", () => {
    const sections = inboxSections(
      [
        thread("old", { updatedAt: now - 30 * HOUR }),
        thread("finished", { unread: true }),
        thread("running", { status: "running" }),
        thread("approval", { status: "awaitingApproval" }),
        thread("today"),
      ],
      now,
    );
    expect(layout(sections)).toEqual([
      ["Needs you", ["approval"]],
      ["Working", ["running"]],
      ["Unread", ["finished"]],
      ["Today", ["today"]],
      ["Yesterday", ["old"]],
    ]);
  });

  it("asks about a failure until the user has seen it", () => {
    const sections = inboxSections(
      [thread("unseen", { status: "failed", unread: true }), thread("seen", { status: "failed" })],
      now,
    );
    expect(layout(sections)).toEqual([
      ["Needs you", ["unseen"]],
      ["Today", ["seen"]],
    ]);
  });

  it("lists newest first within a section", () => {
    const sections = inboxSections(
      [
        thread("a", { status: "running", updatedAt: now - 3 * HOUR }),
        thread("b", { status: "running", updatedAt: now - HOUR }),
      ],
      now,
    );
    expect(layout(sections)).toEqual([["Working", ["b", "a"]]]);
  });
});

describe("chatSections", () => {
  it("groups by recency only, whatever the chat is doing", () => {
    const sections = chatSections(
      [
        thread("waiting", { mode: "chat", status: "awaitingApproval" }),
        thread("older", { mode: "chat", updatedAt: now - 20 * 24 * HOUR }),
      ],
      now,
    );
    expect(layout(sections)).toEqual([
      ["Today", ["waiting"]],
      ["Older", ["older"]],
    ]);
  });
});

describe("Inbox status filters", () => {
  const threads = [
    thread("read"),
    thread("approval", { status: "awaitingApproval" }),
    thread("unseen-failure", { status: "failed", unread: true }),
    thread("seen-failure", { status: "failed" }),
    thread("working-unread", { status: "running", unread: true }),
    thread("first", { runId: "comparison" }),
    thread("worktree", { runId: "comparison", worktree: { branch: "patch", base: "main" } }),
    thread("other-project", { folder: "/other", worktree: { branch: "patch", base: "main" } }),
  ];
  const entries = groupRuns(threads.filter((thread) => thread.folder === "C:/code/cerium"));
  const ids = (status: Parameters<typeof filterInboxEntries>[1]) =>
    filterInboxEntries(entries, status)
      .flatMap(entryThreads)
      .map(({ id }) => id);

  it("matches approvals, unread failures, active work, and unread cards independently", () => {
    expect(ids("all")).toHaveLength(7);
    expect(ids("needsYou")).toEqual(["approval", "unseen-failure"]);
    expect(ids("working")).toEqual(["working-unread"]);
    expect(ids("unread")).toEqual(["unseen-failure", "working-unread"]);
  });

  it("keeps a matching comparison together within the project scope", () => {
    expect(ids("worktree")).toEqual(["first", "worktree"]);
    expect(filterInboxEntries(entries, "worktree")).toHaveLength(1);
    expect(filterInboxEntries(groupRuns([thread("read")]), "worktree")).toEqual([]);
  });
});

describe("Inbox keyboard navigation", () => {
  const cards = ["first", "comparison", "last"];
  it("moves through cards with J/K and the arrows, stopping at the ends", () => {
    expect(inboxNavigationTarget(cards, "first", "j")).toBe("comparison");
    expect(inboxNavigationTarget(cards, "comparison", "ArrowDown")).toBe("last");
    expect(inboxNavigationTarget(cards, "last", "J")).toBe("last");
    expect(inboxNavigationTarget(cards, "last", "k")).toBe("comparison");
    expect(inboxNavigationTarget(cards, "comparison", "ArrowUp")).toBe("first");
    expect(inboxNavigationTarget(cards, "first", "ArrowUp")).toBe("first");
    expect(inboxNavigationTarget(cards, "first", "h")).toBeUndefined();
  });

  it("enters from the panel in either direction and jumps across the whole list", () => {
    expect(inboxNavigationTarget(cards, undefined, "ArrowDown")).toBe("first");
    expect(inboxNavigationTarget(cards, undefined, "ArrowUp")).toBe("last");
    expect(inboxNavigationTarget(cards, "last", "Home")).toBe("first");
    expect(inboxNavigationTarget(cards, "first", "End")).toBe("last");
    expect(inboxNavigationTarget([], undefined, "ArrowDown")).toBeUndefined();
  });

  it("continues triage at the next surviving card or falls back to the previous card", () => {
    const afterArchive = ["last", "first"];
    const next = inboxFocusAfterRemoval(cards, afterArchive, "comparison");
    expect(next).toBe("last");
    expect(inboxFocusAfterRemoval(afterArchive, ["first"], next!)).toBe("first");
    expect(inboxFocusAfterRemoval(cards, ["first"], "last")).toBe("first");
    expect(inboxFocusAfterRemoval(["first"], [], "first")).toBeUndefined();
  });
});

describe("firstOf", () => {
  const sections = chatSections(
    [
      thread("a", { mode: "chat", updatedAt: now - HOUR }),
      thread("b", { mode: "chat", updatedAt: now - 2 * HOUR }),
      thread("c", { mode: "chat", updatedAt: now - 30 * HOUR }),
      thread("d", { mode: "chat", updatedAt: now - 31 * HOUR }),
    ],
    now,
  );

  it("counts the threads across the sections in order, dropping the sections past them", () => {
    expect(layout(firstOf(sections, 3))).toEqual([
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
    ]);
    expect(layout(firstOf(sections, 2))).toEqual([["Today", ["a", "b"]]]);
  });
});

describe("inboxProjects", () => {
  it("lists each folder once, most recently active first, keeping same-named folders apart", () => {
    const projects = inboxProjects([
      thread("a", { folder: "C:/code/cerium", updatedAt: now - 3 * HOUR }),
      thread("b", { folder: "D:/fork/cerium", updatedAt: now - HOUR }),
      thread("c", { folder: "C:/code/cerium", updatedAt: now - 2 * HOUR }),
    ]);
    expect(projects.map(({ folder }) => folder)).toEqual(["D:/fork/cerium", "C:/code/cerium"]);
  });
});

describe("wordmark", () => {
  it("takes the initials of a project's first two words, or a single word's first two letters", () => {
    expect(wordmark("roblox-suite")).toBe("RS");
    expect(wordmark("myApp")).toBe("MA");
    expect(wordmark("cerium")).toBe("Ce");
    expect(wordmark(".dotfiles")).toBe("Do");
  });
});

describe("sameSummary", () => {
  it("finds summaries built afresh from the same thread the same", () => {
    const built = () =>
      thread("a", {
        providers: ["claude", "codex"],
        worktree: { branch: "fix", base: "main" },
        lead: { id: "agt_1", model: "claude-opus-5-5" },
      });
    expect(sameSummary(built(), built())).toBe(true);
  });

  it("tells apart summaries that show something different", () => {
    const base = thread("a", { providers: ["claude"], lead: { id: "agt_1", model: "claude-opus-5-5" } });
    expect(sameSummary(base, { ...base, unread: true })).toBe(false);
    expect(sameSummary(base, { ...base, providers: ["claude", "codex"] })).toBe(false);
    expect(sameSummary(base, { ...base, lead: { id: "agt_1", model: "claude-sonnet-5-5" } })).toBe(false);
    expect(sameSummary(base, { ...base, laterUntil: now })).toBe(false);
  });
});

describe("isUnread", () => {
  const state = { since: now - 10 * HOUR, seen: { opened: now - 2 * HOUR, flagged: 0 } };

  it("treats history from before tracking started as read", () => {
    expect(isUnread(state, "untracked", now - 11 * HOUR)).toBe(false);
    expect(isUnread(state, "untracked", now - 9 * HOUR)).toBe(true);
  });

  it("is unread once a thread changed after the user saw it, or when they marked it", () => {
    expect(isUnread(state, "opened", now - 2 * HOUR)).toBe(false);
    expect(isUnread(state, "opened", now - HOUR)).toBe(true);
    expect(isUnread(state, "flagged", now - 20 * HOUR)).toBe(true);
  });
});

describe("archiveConfirmed", () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };

  it("answers only the threads the archive confirmed, in order", async () => {
    const gone = [thread("a"), thread("b"), thread("c")];
    const answers = new Map([
      ["a", deferred<boolean>()],
      ["b", deferred<boolean>()],
      ["c", deferred<boolean>()],
    ]);
    const pending = archiveConfirmed(gone, (id) => answers.get(id)!.promise);
    answers.get("b")!.resolve(false);
    answers.get("c")!.reject(new Error("offline"));
    answers.get("a")!.resolve(true);
    expect((await pending).map(({ id }) => id)).toEqual(["a"]);
  });

  it("answers every thread when all confirm, however they settle", async () => {
    const gone = [thread("a"), thread("b")];
    const answers = new Map([
      ["a", deferred<boolean>()],
      ["b", deferred<boolean>()],
    ]);
    const pending = archiveConfirmed(gone, (id) => answers.get(id)!.promise);
    answers.get("b")!.resolve(true);
    answers.get("a")!.resolve(true);
    expect((await pending).map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("answers none when every archive fails or refuses", async () => {
    const gone = [thread("a"), thread("b")];
    const answers = new Map([
      ["a", deferred<boolean>()],
      ["b", deferred<boolean>()],
    ]);
    const pending = archiveConfirmed(gone, (id) => answers.get(id)!.promise);
    answers.get("a")!.reject(new Error("offline"));
    answers.get("b")!.resolve(false);
    expect(await pending).toEqual([]);
  });
});

const pinnedThread = (id: string, updatedAt: number): ThreadSummary => ({
  id,
  title: id,
  mode: "chat",
  status: "idle",
  providers: ["claude"],
  unread: false,
  updatedAt,
});

describe("pins", () => {
  it("toggles a pin, newest pin first", () => {
    expect(togglePin(["a"], "b")).toEqual(["b", "a"]);
    expect(togglePin(["b", "a"], "b")).toEqual(["a"]);
  });

  it("lists pinned threads in their own group first, in pinned order, and drops emptied groups", () => {
    const sections = chatSections(
      [pinnedThread("a", now), pinnedThread("b", now - 1), pinnedThread("c", now - 9 * 86_400_000)],
      now,
    );
    const pinned = withPinned(sections, ["c", "a", "gone"]);
    expect(pinned.map(({ label, threads }) => [label, threads.map(({ id }) => id)])).toEqual([
      ["Pinned", ["c", "a"]],
      ["Today", ["b"]],
    ]);
  });
});

const MINUTE = 60_000;

const archiveThread = (id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  title: id,
  mode: "work",
  status: "idle",
  providers: ["claude"],
  unread: false,
  updatedAt: now - HOUR,
  ...overrides,
});

describe("archiving", () => {
  it("hides archived threads, except while they wait on the user", () => {
    expect(isListed(archiveThread("open"))).toBe(true);
    expect(isListed(archiveThread("archived", { archivedAt: now }))).toBe(false);
    expect(isListed(archiveThread("asking", { archivedAt: now, status: "awaitingApproval" }))).toBe(true);
  });

  it("only archives threads whose agents aren't working or waiting on the user", () => {
    expect(canArchive(archiveThread("idle"))).toBe(true);
    expect(canArchive(archiveThread("failed", { status: "failed" }))).toBe(true);
    expect(canArchive(archiveThread("running", { status: "running" }))).toBe(false);
    expect(canArchive(archiveThread("asking", { status: "awaitingApproval" }))).toBe(false);
  });

  it("lists archived threads, the most recently archived first", () => {
    const listed = archivedThreads([
      archiveThread("first", { archivedAt: now - HOUR }),
      archiveThread("kept"),
      archiveThread("last", { archivedAt: now }),
    ]);
    expect(listed.map(({ id }) => id)).toEqual(["last", "first"]);
  });

  it("says when a thread was archived the way people say it", () => {
    expect(whenAgo(now - 20_000, now)).toBe("just now");
    expect(whenAgo(now - 5 * MINUTE, now)).toBe("5 minutes ago");
    expect(whenAgo(now - 3 * HOUR, now)).toBe("3 hours ago");
    expect(whenAgo(now - 20 * HOUR, now)).toBe("yesterday");
    expect(whenAgo(new Date(2026, 9, 2).getTime(), now)).toBe("on 2 Oct");
    expect(whenAgo(new Date(2025, 11, 24).getTime(), now)).toBe("on 24 Dec 2025");
  });
});

describe("renamedTitle", () => {
  it("trims the typed title and cuts it to 80 characters", () => {
    expect(renamedTitle("Old", "  New title  ")).toBe("New title");
    expect(renamedTitle("Old", "x".repeat(90))).toBe("x".repeat(80));
  });

  it("saves nothing for an empty or unchanged title", () => {
    expect(renamedTitle("Old", "   ")).toBeUndefined();
    expect(renamedTitle("Old", " Old ")).toBeUndefined();
  });
});

const triageThread = (id: string, patch: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  title: id,
  mode: "work",
  project: "cerium",
  status: "awaitingApproval",
  providers: ["claude"],
  unread: false,
  updatedAt: now,
  ...patch,
});

const threads = [
  triageThread("a", { updatedAt: now - 1_000 }),
  triageThread("b", {
    updatedAt: now - 2_000,
    machine: "studio-mac",
    elsewhere: { machine: "dev-1", online: false },
  }),
  triageThread("idle", { status: "idle", updatedAt: now - 3_000 }),
  triageThread("c", { updatedAt: now - 4_000 }),
  triageThread("failed", { status: "failed", unread: true, updatedAt: now - 500 }),
];

describe("triageThreads", () => {
  it("lists only threads waiting on an approval, newest first", () => {
    expect(triageThreads(threads, undefined).map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("starts where nextWaitingThread goes and keeps the open thread last", () => {
    const order = triageThreads(threads, "b");
    expect(order.map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(order[0]?.id).toBe(
      nextWaitingThread(
        threads.filter((t) => t.id !== "failed"),
        "b",
      )?.id,
    );
  });

  it("keeps archived threads that still wait", () => {
    expect(triageThreads([triageThread("x", { archivedAt: now })], undefined)).toHaveLength(1);
  });
});

describe("offersNext", () => {
  const next = { id: "b", status: "awaitingApproval" as const };
  it("offers the next thread once the open one stops waiting", () => {
    expect(offersNext("awaitingApproval", "running", next, "a")).toBe(true);
  });
  it("offers nothing when it didn't just stop waiting, or none other waits", () => {
    expect(offersNext("running", "idle", next, "a")).toBe(false);
    expect(offersNext("awaitingApproval", "awaitingApproval", next, "a")).toBe(false);
    expect(offersNext("awaitingApproval", "running", undefined, "a")).toBe(false);
    expect(offersNext("awaitingApproval", "running", { id: "b", status: "idle" }, "a")).toBe(false);
    expect(offersNext("awaitingApproval", "running", { ...next, id: "a" }, "a")).toBe(false);
  });
});

describe("a thread in a worktree", () => {
  const worktree = { branch: "cerium/fix-login", base: "main" };

  it("is listed with its project, and carries its branch", () => {
    const summary = toThreadSummary({
      thread: {
        id: "thr_1" as ThreadId,
        title: "Fix login",
        mode: "work",
        cwd: "C:\\Users\\me\\.cerium\\worktrees\\app\\fix-login",
        worktree: {
          project: "C:\\Projects\\app",
          root: "C:\\Users\\me\\.cerium\\worktrees\\app\\fix-login",
          ...worktree,
        },
        createdAt: 1,
        updatedAt: 1,
      },
      agents: [],
      awaitingApproval: false,
    });
    expect(summary.project).toBe("app");
    expect(summary.folder).toBe("C:\\Projects\\app");
    expect(summary.worktree).toEqual(worktree);
  });
});
