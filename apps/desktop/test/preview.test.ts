import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { BrowserWindow } from "electron";

type Handler = (event: { sender: unknown }, ...args: Array<unknown>) => unknown;
const fake = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>(),
  run: (): Promise<{ text: string }> => Promise.resolve({ text: "done" }),
  closed: [] as string[],
  parkingWindows: [] as Array<{ show: boolean }>,
  showInactive: vi.fn<() => void>(),
}));

vi.mock("electron", () => {
  const partition = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    setSpellCheckerEnabled() {},
  };
  class Contents {
    url = "";
    destroyed = false;
    attached = false;
    entries: Array<{ url: string; title: string }> = [];
    debugger = {
      on() {},
      once() {},
      off() {},
      isAttached: () => this.attached,
      attach: () => {
        this.attached = true;
      },
      detach: () => {
        this.attached = false;
      },
    };
    navigationHistory = {
      canGoBack: () => this.entries.length > 1,
      canGoForward: () => false,
      getActiveIndex: () => this.entries.length - 1,
      getAllEntries: () => this.entries,
      restore: async ({
        entries,
        index,
      }: {
        entries: Array<{ url: string; title: string }>;
        index: number;
      }) => {
        this.entries = entries;
        this.url = entries[index]!.url;
      },
    };
    isDestroyed() {
      return this.destroyed;
    }
    getURL() {
      return this.url;
    }
    getTitle() {
      return "Page";
    }
    isLoading() {
      return false;
    }
    setBackgroundThrottling() {}
    setWindowOpenHandler() {}
    on() {}
    async loadURL(url: string) {
      this.url = url;
      this.entries.push({ url, title: "Page" });
    }
    close() {
      this.destroyed = true;
      fake.closed.push(this.url);
    }
  }
  class BaseWindow {
    constructor(options: { show: boolean }) {
      fake.parkingWindows.push(options);
    }
    contentView = { addChildView() {}, removeChildView() {} };
    isDestroyed() {
      return false;
    }
    getContentBounds() {
      return { width: 1280, height: 800 };
    }
    setContentSize() {}
    isVisible() {
      return false;
    }
    showInactive = fake.showInactive;
    destroy() {}
  }
  return {
    BaseWindow,
    session: { fromPartition: () => partition },
    ipcMain: {
      handle: (name: string, handler: Handler) => fake.handlers.set(name, handler),
      on: (name: string, handler: Handler) => fake.listeners.set(name, handler),
    },
    WebContentsView: class {
      webContents = new Contents();
      setBackgroundColor() {}
      setBorderRadius() {}
      setVisible() {}
      setBounds() {}
    },
  };
});
vi.mock("@cerium/browser", async (original) => {
  const browser = await original<typeof import("@cerium/browser")>();
  return {
    ...browser,
    Page: { attach: async () => ({ cdp: { send: async () => ({}) } }) },
    runCommand: () => fake.run(),
  };
});

import { previews } from "../src/preview.ts";

const setup = () => {
  vi.useFakeTimers();
  fake.closed = [];
  fake.parkingWindows = [];
  fake.showInactive.mockClear();
  fake.run = () => Promise.resolve({ text: "done" });
  const contents = { send() {}, getZoomFactor: () => 1 };
  const owner = {
    webContents: contents,
    isDestroyed: () => false,
    isVisible: () => true,
    contentView: { addChildView() {}, removeChildView() {} },
  } as unknown as BrowserWindow;
  const pages = previews(() => owner);
  const fire = (name: string, ...args: Array<unknown>) =>
    fake.listeners.get(`cerium:preview-${name}`)!({ sender: contents }, ...args);
  const call = (name: string, ...args: Array<unknown>) =>
    fake.handlers.get(`cerium:preview-${name}`)!({ sender: contents }, ...args);
  const states = () => call("states") as Array<{ threadId: string; url: string; canGoBack: boolean }>;
  return { pages, fire, call, states };
};
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("preview page lifetime", () => {
  it("keeps the parking window hidden when switching away from an agent's preview", async () => {
    const { pages, fire, call, states } = setup();
    const id = "thr_preview";
    const bounds = { x: 420, y: 70, width: 640, height: 480 };
    await call("navigate", id, "http://localhost/preview");
    fire("place", id, bounds);
    expect(await pages.answer(id, { _tag: "Read", text: true })).toMatchObject({ _tag: "Done" });
    fire("place", id, null);
    expect(fake.parkingWindows).toEqual([expect.objectContaining({ show: false })]);
    expect(fake.showInactive).not.toHaveBeenCalled();
    fire("place", id, bounds);
    expect(states()[0]?.url).toBe("http://localhost/preview");
    pages.closeAll();
  });

  it("closes the least recently used hidden pages while keeping the running agent's oldest page", async () => {
    const { pages, fire, call, states } = setup();
    for (let i = 0; i < 8; i++) {
      await call("navigate", `thr_${i}`, `http://localhost/page/${i}`);
      vi.advanceTimersByTime(1);
    }
    fire("place", "thr_1", { x: 0, y: 0, width: 640, height: 480 });
    fire("place", "thr_1", null);
    expect(states()).toHaveLength(8);
    pages.updateThreads(
      Array.from({ length: 8 }, (_, i) => ({ id: `thr_${i}`, active: i === 0, retired: false })),
    );
    expect(states().map(({ threadId }) => threadId)).toEqual(["thr_0", "thr_1", "thr_5", "thr_6", "thr_7"]);
    expect(fake.closed).toEqual([4, 3, 2].map((i) => `http://localhost/page/${i}`));
    pages.closeAll();
  });

  it("keeps a hidden page beyond the warm cap during screenshot grace after its call", async () => {
    const { pages, call, states } = setup();
    const id = "thr_screenshot";
    const warm = Array.from({ length: 4 }, (_, i) => `thr_warm_${i}`);
    const threads = [id, ...warm].map((id) => ({ id, active: false, retired: false }));
    await call("navigate", id, "http://localhost/screenshot");
    expect(await pages.answer(id, { _tag: "Read", text: true })).toMatchObject({ _tag: "Done" });
    for (const id of warm) {
      vi.advanceTimersByTime(1);
      await call("navigate", id, `http://localhost/${id}`);
    }
    pages.updateThreads(threads);
    expect(states().map(({ threadId }) => threadId)).toEqual([id, ...warm]);
    await vi.advanceTimersByTimeAsync(30_000);
    pages.updateThreads(threads);
    expect(states().map(({ threadId }) => threadId)).toEqual(warm);
    pages.closeAll();
  });

  it("keeps visible, active and in-flight pages past idle expiry, then releases unowned archived pages", async () => {
    const { pages, fire, call, states } = setup();
    const threads = ["thr_visible", "thr_active", "thr_call", "thr_idle"].map((id) => ({
      id,
      active: id === "thr_active",
      retired: false,
    }));
    for (const { id } of threads) await call("navigate", id, `http://localhost/${id}`);
    fire("place", "thr_visible", { x: 0, y: 0, width: 640, height: 480 });
    pages.updateThreads(threads);
    const finish = Promise.withResolvers<{ text: string }>();
    fake.run = () => finish.promise;
    const pending = pages.answer("thr_call", { _tag: "Read", text: true });
    const remaining = () => states().map(({ threadId }) => threadId);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 30_000);
    expect(remaining()).toEqual(["thr_visible", "thr_active", "thr_call"]);
    const archived = threads.map((thread) => ({ ...thread, retired: true }));
    pages.updateThreads(archived);
    expect(remaining()).toEqual(["thr_active", "thr_call"]);
    finish.resolve({ text: "done" });
    expect(await pending).toMatchObject({ _tag: "Done" });
    expect(remaining()).toEqual(["thr_active"]);
    pages.updateThreads(archived.map((thread) => ({ ...thread, active: false })));
    expect(remaining()).toEqual([]);
    pages.closeAll();
  });

  it("restores an evicted page's navigation and permits reopening an archived page", async () => {
    const { pages, fire, call, states } = setup();
    pages.updateThreads([{ id: "thr_old", active: false, retired: false }]);
    await call("navigate", "thr_old", "http://localhost/first");
    await call("navigate", "thr_old", "http://localhost/second");
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 30_000);
    expect(states()).toHaveLength(0);
    fire("place", "thr_old", { x: 0, y: 0, width: 640, height: 480 });
    expect(states()[0]).toMatchObject({ url: "http://localhost/second", canGoBack: true });
    pages.updateThreads([{ id: "thr_old", active: false, retired: true }]);
    expect(states()).toHaveLength(0);
    fire("place", "thr_old", { x: 0, y: 0, width: 640, height: 480 });
    pages.updateThreads([{ id: "thr_old", active: false, retired: true }]);
    expect(states()).toHaveLength(1);
    pages.closeAll();
  });

  it("lets only the current page's calls release it after an explicit close and reopen", async () => {
    const { pages, fire, call, states } = setup();
    pages.updateThreads([{ id: "thr_reopened", active: true, retired: false }]);
    const finishes: Array<(value: { text: string }) => void> = [];
    fake.run = () => new Promise((resolve) => finishes.push(resolve));
    await call("navigate", "thr_reopened", "http://localhost/old");
    const oldCall = pages.answer("thr_reopened", { _tag: "Read", text: true });
    for (let i = 0; i < 10 && finishes.length < 1; i++) await Promise.resolve();
    fire("close", "thr_reopened");
    await call("navigate", "thr_reopened", "http://localhost/new");
    const newCall = pages.answer("thr_reopened", { _tag: "Read", text: true });
    for (let i = 0; i < 10 && finishes.length < 2; i++) await Promise.resolve();
    fire("retire", "thr_reopened");
    finishes[0]!({ text: "old completed" });
    await oldCall;
    expect(states()).toHaveLength(1);
    expect(states()[0]!.url).toBe("http://localhost/new");
    finishes[1]!({ text: "new completed" });
    await newCall;
    expect(states()).toHaveLength(0);
    pages.closeAll();
  });
});
