import type {
  AccountState,
  AccountThreads,
  AgentEvent,
  AgentId,
  DeviceId,
  EventId,
  ThreadId,
} from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import type { ThreadSummary } from "../src/features/threads/model.ts";
import {
  cachedThreadsOf,
  canOpenWorkspace,
  decodeCached,
  encodeCached,
  forgetCachedThreads,
  newestThreads,
  THREADS_KEPT,
  type CachedThreads,
} from "../src/web/cache.ts";
import { awayTimer } from "../src/web/device.ts";
import { badgeCount, tappedFromMessage } from "../src/web/push.ts";
import { OPEN_MESSAGE } from "../src/web/serviceWorker.ts";
import { hexOf } from "../src/web/statusBar.ts";
import { historyKey, readThreadHistory, saveThreadHistory } from "../src/web/threadHistory.ts";

const thread = (id: string, updatedAt: number) => ({
  machine: "desk" as DeviceId,
  overview: {
    thread: { id: id as ThreadId, title: id, mode: "work" as const, createdAt: 1, updatedAt },
    agents: [],
    awaitingApproval: false,
  },
});

const threads = (count: number): AccountThreads => ({
  threads: Array.from({ length: count }, (_, index) => thread(`thr_${index}`, index + 1)),
  read: Array.from({ length: count }, (_, index) => ({ threadId: `thr_${index}` as ThreadId, seenAt: 1 })),
});

const cached = (snapshot: AccountThreads): CachedThreads => ({
  account: "acct",
  savedAt: 5,
  threads: snapshot,
  devices: [{ id: "desk", name: "Desk" }],
});

const signedIn = (id: string): AccountState =>
  ({ _tag: "SignedIn", account: { id }, deviceId: "phone", connection: "connecting", devices: [] }) as never;

describe("the web client's kept threads", () => {
  it("come back as they were written", () => {
    const written = cached(threads(3));
    expect(decodeCached(encodeCached(written))).toEqual(written);
  });

  it("keep the most recently active threads, and what was seen of those", () => {
    const kept = newestThreads(threads(THREADS_KEPT + 5));
    expect(kept.threads).toHaveLength(THREADS_KEPT);
    expect(kept.threads[0]!.overview.thread.id).toBe(`thr_${THREADS_KEPT + 4}`);
    expect(kept.threads.some((each) => each.overview.thread.id === "thr_0")).toBe(false);
    expect(kept.read).toHaveLength(THREADS_KEPT);
  });

  it("read as none when missing or written another way", () => {
    expect(decodeCached(null)).toBeUndefined();
    expect(decodeCached("not json")).toBeUndefined();
    expect(decodeCached(JSON.stringify({ account: "acct" }))).toBeUndefined();
  });

  it("opens a restored session before the relay only with that account's previously listed device", () => {
    const kept = { ...cached(threads(1)), devices: [{ id: "phone", name: "Phone" }] };
    const account = signedIn("acct");
    if (account._tag !== "SignedIn") throw new Error("Expected a signed-in fixture");
    expect(canOpenWorkspace(account, kept)).toBe(true);
    expect(canOpenWorkspace({ ...account, connection: "offline" }, kept)).toBe(true);
    expect(canOpenWorkspace({ ...account, connection: "online" }, kept)).toBe(false);
    expect(canOpenWorkspace(account, cached(threads(1)))).toBe(false);
    expect(canOpenWorkspace(account, undefined)).toBe(false);
    expect(canOpenWorkspace(signedIn("other"), kept)).toBe(false);
    expect(canOpenWorkspace({ _tag: "SignedOut", error: "Removed" }, kept)).toBe(false);
    expect(canOpenWorkspace({ _tag: "SigningIn", url: "", expiresAt: 1 }, kept)).toBe(false);
    expect(canOpenWorkspace(undefined, kept)).toBe(false);
  });

  it("show only to the account they're of", () => {
    const kept = cached(threads(1));
    expect(cachedThreadsOf(kept, signedIn("acct"))).toBe(kept);
    expect(cachedThreadsOf(kept, signedIn("other"))).toBeUndefined();
    expect(cachedThreadsOf(kept, { _tag: "SignedOut" })).toBeUndefined();
  });
});

describe("the browser's saved conversation", () => {
  it("keeps recent settled events for the same owner, machine and thread, and forgets them at sign-out", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
    try {
      const key = historyKey("acct", "studio", "thread");
      const events = Array.from({ length: 110 }, (_, sequence): AgentEvent => ({
        id: `event-${sequence}` as EventId,
        sequence,
        threadId: "thread" as ThreadId,
        agentId: "lead" as AgentId,
        at: sequence,
        payload: { _tag: "MessageCompleted", messageId: "message", text: "Ready to review" },
      }));
      saveThreadHistory(key, events);
      expect(readThreadHistory(key)).toEqual(events.slice(-100));
      expect(readThreadHistory(historyKey("other", "studio", "thread"))).toBeUndefined();
      expect(readThreadHistory(historyKey("acct", "other", "thread"))).toBeUndefined();
      expect(readThreadHistory(historyKey("acct", "studio", "other"))).toBeUndefined();
      saveThreadHistory(key, []);
      expect(readThreadHistory(key)).toEqual([]);
      forgetCachedThreads();
      expect(readThreadHistory(key)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("how long the page was away", () => {
  const clock = () => {
    let now = 1_000;
    return { now: () => now, pass: (ms: number) => void (now += ms) };
  };

  it("measures from when the page left the screen", () => {
    const time = clock();
    const away = awayTimer(time.now);
    away.hidden();
    time.pass(4_000);
    // Hidden again before it's shown, as pagehide after visibilitychange, it still left at the first.
    away.hidden();
    time.pass(3_000);
    expect(away.shown()).toBe(7_000);
  });

  it("counts a second notice of the same return as no time away", () => {
    const time = clock();
    const away = awayTimer(time.now);
    away.hidden();
    time.pass(60_000);
    expect(away.shown()).toBe(60_000);
    expect(away.shown()).toBe(0);
  });

  it("counts from the start a page that opened hidden", () => {
    const time = clock();
    const away = awayTimer(time.now, true);
    time.pass(45_000);
    expect(away.shown()).toBe(45_000);
  });
});

describe("hexOf", () => {
  it("reads rgb and rgba", () => {
    expect(hexOf("rgb(18, 52, 86)")).toBe("#123456");
    expect(hexOf("rgba(255, 0, 16, 0.5)")).toBe("#ff0010");
    expect(hexOf("rgb(18 52 86)")).toBe("#123456");
  });
  it("reads color(srgb) from color-mix", () => {
    expect(hexOf("color(srgb 0.0705882 0.203922 0.337255)")).toBe("#123456");
    expect(hexOf("color(srgb 1.2 -0.1 0.5)")).toBe("#ff0080");
  });
  it("leaves other forms unread", () => {
    expect(hexOf("oklch(0.5 0.1 200)")).toBeUndefined();
  });
});

const badgeThread = (id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  title: id,
  mode: "work",
  status: "idle",
  providers: ["claude"],
  unread: false,
  updatedAt: 1,
  ...overrides,
});

describe("a tapped notification", () => {
  it("names its thread and the machine it's on", () => {
    expect(tappedFromMessage({ type: OPEN_MESSAGE, machine: "desk", threadId: "thr_1" })).toEqual({
      machine: "desk",
      threadId: "thr_1",
    });
    expect(tappedFromMessage({ type: OPEN_MESSAGE, threadId: "thr_1" })).toEqual({ threadId: "thr_1" });
  });

  it("is only the service worker's message about a thread", () => {
    expect(tappedFromMessage({ type: "other", threadId: "thr_1" })).toBeUndefined();
    expect(tappedFromMessage({ type: OPEN_MESSAGE })).toBeUndefined();
    expect(tappedFromMessage({ type: OPEN_MESSAGE, threadId: "" })).toBeUndefined();
    expect(tappedFromMessage(null)).toBeUndefined();
  });
});

describe("the app's badge", () => {
  it("counts the listed threads waiting on the user or unread", () => {
    expect(
      badgeCount([
        badgeThread("idle"),
        badgeThread("unread", { unread: true }),
        badgeThread("asking", { status: "awaitingApproval" }),
        badgeThread("failed", { status: "failed", unread: true }),
        badgeThread("archived", { unread: true, archivedAt: 1 }),
        badgeThread("archived-asking", { status: "awaitingApproval", archivedAt: 1 }),
      ]),
    ).toBe(4);
  });
});
