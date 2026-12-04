// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vite-plus/test";

import { useBackNavigation } from "../src/app/backNavigation.ts";

function Probe({ depth }: { depth: number }) {
  useBackNavigation(depth, () => {});
  return null;
}

describe("useBackNavigation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let frames: Array<{ id: number; callback: FrameRequestCallback }>;
  let nextId: number;
  let pushes: Array<unknown>;
  let goes: Array<number>;

  const flushFrame = () => {
    const pending = frames;
    frames = [];
    for (const { callback } of pending) callback(0);
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    frames = [];
    nextId = 1;
    pushes = [];
    goes = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextId++;
      frames.push({ id, callback });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames = frames.filter((frame) => frame.id !== id);
    });
    vi.spyOn(history, "pushState").mockImplementation((state) => {
      pushes.push(state);
    });
    vi.spyOn(history, "go").mockImplementation((steps) => {
      goes.push(steps ?? 0);
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("cancels both frames of a push the window steps back out of", () => {
    act(() => root.render(element(Probe, { depth: 0 })));
    act(() => root.render(element(Probe, { depth: 1 })));
    expect(frames).toHaveLength(1);
    // The first frame passes; before the second can push, the window is back at the list.
    flushFrame();
    act(() => root.render(element(Probe, { depth: 0 })));
    expect(frames).toHaveLength(0);
    flushFrame();
    expect(pushes).toEqual([]);
    expect(goes).toEqual([]);
  });

  it("pushes one entry per level once both frames pass", () => {
    act(() => root.render(element(Probe, { depth: 0 })));
    act(() => root.render(element(Probe, { depth: 2 })));
    flushFrame();
    expect(pushes).toEqual([]);
    flushFrame();
    expect(pushes).toEqual([{ ceriumDepth: 1 }, { ceriumDepth: 2 }]);
    expect(goes).toEqual([]);
  });
});
