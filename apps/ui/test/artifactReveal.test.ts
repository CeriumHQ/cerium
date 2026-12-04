// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { revealArtifact, type ArtifactRevealTarget } from "../src/features/artifacts/model.ts";
import { HISTORY_EVENT } from "../src/features/transcript/HistoryWindow.tsx";
import { REVEAL_EVENT } from "../src/features/transcript/useStickToBottom.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("revealArtifact", () => {
  let root: HTMLDivElement;
  let reveals: number;
  let dispatched: Array<ArtifactRevealTarget>;
  const onReveal = () => {
    reveals += 1;
  };
  const onHistory = (event: Event) => {
    const detail = (event as CustomEvent<ArtifactRevealTarget>).detail;
    if (detail?.artifact !== undefined) dispatched.push(detail);
  };

  beforeEach(() => {
    reveals = 0;
    dispatched = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 0),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    if (!("checkVisibility" in HTMLElement.prototype)) {
      (HTMLElement.prototype as { checkVisibility?: () => boolean }).checkVisibility = () => true;
    }
    if (!("matchMedia" in window)) {
      (window as { matchMedia?: unknown }).matchMedia = () => ({ matches: false });
    }
    document.body.innerHTML = "";
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    root.addEventListener(REVEAL_EVENT, onReveal);
    window.addEventListener(HISTORY_EVENT, onHistory);
  });

  afterEach(() => {
    root.removeEventListener(REVEAL_EVENT, onReveal);
    window.removeEventListener(HISTORY_EVENT, onHistory);
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  const column = (threadId: string) => {
    const element = document.createElement("div");
    element.setAttribute("data-transcript-thread", threadId);
    root.append(element);
    return element;
  };
  const artifact = (parent: HTMLElement, id: string) => {
    const element = document.createElement("div");
    element.setAttribute("data-artifact-id", id);
    parent.append(element);
    return element;
  };

  it("resolves false at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const found = await revealArtifact("art_1", "thr_1", controller.signal);
    expect(found).toBe(false);
    expect(reveals).toBe(0);
  });

  it("resolves false on abort and never reveals a target that mounts later", async () => {
    const home = column("thr_1");
    const controller = new AbortController();
    const promise = revealArtifact("art_1", "thr_1", controller.signal);
    controller.abort();
    expect(await promise).toBe(false);
    artifact(home, "art_1");
    await tick();
    await tick();
    expect(reveals).toBe(0);
    expect(home.querySelector("[data-artifact-id]")!.hasAttribute("data-found")).toBe(false);
  });

  it("finds the artifact only in the requested thread, once it mounts there", async () => {
    const other = column("thr_2");
    artifact(other, "art_1");
    const home = column("thr_1");
    const controller = new AbortController();
    let settled: boolean | undefined;
    const promise = revealArtifact("art_1", "thr_1", controller.signal).then((found) => {
      settled = found;
      return found;
    });
    // The copy in the other thread's column never counts.
    await tick();
    await tick();
    expect(settled).toBeUndefined();
    const target = artifact(home, "art_1");
    expect(await promise).toBe(true);
    expect(reveals).toBeGreaterThan(0);
    expect(target.hasAttribute("data-found")).toBe(true);
  });

  it("notifies each eligible column of the requested thread exactly, and no other", async () => {
    const first = column("thr_1");
    const second = column("thr_1");
    column("thr_2");
    const controller = new AbortController();
    const promise = revealArtifact("art_1", "thr_1", controller.signal);
    await tick();
    controller.abort();
    await promise;
    expect(dispatched.length).toBe(2);
    expect(new Set(dispatched.map((detail) => detail.scope))).toEqual(new Set([first, second]));
    for (const detail of dispatched) {
      expect(detail.artifact).toBe("art_1");
      expect(detail.scope.getAttribute("data-transcript-thread")).toBe("thr_1");
      expect(detail.signal).toBeInstanceOf(AbortSignal);
    }
    // Settling the reveal aborts what find was told, cancelling any outstanding navigation.
    expect(dispatched.every((detail) => detail.signal.aborted)).toBe(true);
  });

  it("aborts what find was told when the wait times out", async () => {
    vi.useFakeTimers();
    try {
      column("thr_1");
      const controller = new AbortController();
      let settled: boolean | undefined;
      const promise = revealArtifact("art_1", "thr_1", controller.signal).then((found) => {
        settled = found;
        return found;
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(dispatched.length).toBe(1);
      expect(dispatched[0]!.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(6000);
      await promise;
      expect(settled).toBe(false);
      expect(dispatched[0]!.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
