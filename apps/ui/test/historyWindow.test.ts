// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { act, createElement as element, createRef, use, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vite-plus/test";

import { HistoryReveal, HistoryWindow, HISTORY_EVENT } from "../src/features/transcript/HistoryWindow.tsx";
import {
  anchorScrollDelta,
  computeWindowRange,
  DEFAULT_GAP,
  measureOffsets,
  PREFETCH_PX,
  VIRTUALIZE_THRESHOLD,
} from "../src/features/transcript/historyRange.ts";
import { useStickToBottom } from "../src/features/transcript/useStickToBottom.ts";
import { useArrivals } from "../src/lib/motion.ts";

describe("historyWindow math", () => {
  it("computes exact flex-gap-compensated top and bottom spacers matching totalHeight", () => {
    const ids = Array.from({ length: 120 }, (_, i) => `item:${i}`);
    const heights = new Map(ids.map((id, i) => [id, 40 + (i % 5) * 30]));
    const { offsets, totalHeight } = measureOffsets(ids, heights, DEFAULT_GAP);

    const middle = computeWindowRange({
      ids,
      heights,
      gap: DEFAULT_GAP,
      viewportTop: offsets[50]!,
      viewportHeight: 600,
      following: false,
      overscan: 300,
    });
    expect(middle.start).toBeGreaterThan(0);
    expect(middle.end).toBeLessThan(ids.length);

    let mountedSum = 0;
    for (let i = middle.start; i < middle.end; i++) {
      mountedSum += heights.get(ids[i]!)! + (i < middle.end - 1 ? DEFAULT_GAP : 0);
    }
    const reconstructed =
      middle.topSpacer +
      (middle.topSpacer > 0 ? DEFAULT_GAP : 0) +
      mountedSum +
      (middle.bottomSpacer > 0 ? DEFAULT_GAP : 0) +
      middle.bottomSpacer;
    expect(reconstructed).toBe(totalHeight);
  });

  it("mounts every item without spacers below VIRTUALIZE_THRESHOLD", () => {
    const ids = Array.from({ length: VIRTUALIZE_THRESHOLD }, (_, i) => `item:${i}`);
    const range = computeWindowRange({
      ids,
      heights: new Map(),
      viewportTop: 0,
      viewportHeight: 600,
      following: false,
    });
    expect(range).toEqual({ start: 0, end: VIRTUALIZE_THRESHOLD, topSpacer: 0, bottomSpacer: 0 });
  });

  it("pins the tail when following and preserves pinned selection/navigation indices", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `item:${i}`);
    const heights = new Map(ids.map((id) => [id, 80]));
    const tail = computeWindowRange({
      ids,
      heights,
      viewportTop: 0,
      viewportHeight: 600,
      following: true,
    });
    expect(tail.end).toBe(200);
    expect(tail.bottomSpacer).toBe(0);
    expect(tail.start).toBeGreaterThan(0);

    const pinned = computeWindowRange({
      ids,
      heights,
      viewportTop: 0,
      viewportHeight: 600,
      following: false,
      pinnedIndices: [150],
    });
    expect(pinned.end).toBeGreaterThanOrEqual(151);
  });

  it("falls back to the first surviving anchor when the top item id changes", () => {
    const anchors = [
      { id: "work:old-step", topInViewport: 12 },
      { id: "message:m1", topInViewport: 48 },
    ];
    const mounted = new Map([["message:m1", 288]]);
    expect(anchorScrollDelta(anchors, mounted)).toBe(240);
    expect(anchorScrollDelta(anchors, new Map())).toBeUndefined();
  });
});

describe("HistoryWindow component", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  function Harness({
    items,
    more = false,
    loadOlder,
    pageRevision = 0,
    loadError,
    following = false,
    initialScrollTop = 0,
  }: {
    items: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    more?: boolean;
    loadOlder?: () => void;
    pageRevision?: number;
    loadError?: string;
    following?: boolean;
    initialScrollTop?: number;
  }) {
    const [viewport] = useState(() => createRef<HTMLDivElement>());
    useLayoutEffect(() => {
      if (viewport.current && initialScrollTop > 0) {
        viewport.current.scrollTo({ top: initialScrollTop, behavior: "instant" });
      }
    }, [viewport, initialScrollTop]);
    return element(
      "div",
      {
        ref: viewport,
        style: { height: "600px", overflowY: "auto" },
      },
      element(HistoryWindow<{ readonly id: string; readonly label: string }>, {
        items,
        viewport,
        following,
        history: {
          more,
          pageRevision,
          ...(loadOlder ? { loadOlder } : {}),
          ...(loadError === undefined ? {} : { loadError }),
        },
        render: (item) => element("p", null, item.label),
      }),
    );
  }

  it("renders no manual Show earlier / Show later buttons and prefetches automatically near the top", async () => {
    const loadOlder = vi.fn<() => void>();
    const items = Array.from({ length: 10 }, (_, i) => ({ id: `m:${i}`, label: `Message ${i}` }));

    await act(async () => {
      root.render(element(Harness, { items, more: true, loadOlder, initialScrollTop: PREFETCH_PX + 400 }));
    });
    expect(container.textContent).not.toContain("Show earlier messages");
    expect(container.textContent).not.toContain("Show later messages");
    expect(loadOlder).not.toHaveBeenCalled();

    const viewport = container.firstElementChild as HTMLDivElement;
    await act(async () => {
      viewport.scrollTop = 200;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it("stops auto-prefetch on error and retries only when the user clicks Retry", async () => {
    const loadOlder = vi.fn<() => void>();
    const items = Array.from({ length: 6 }, (_, i) => ({ id: `m:${i}`, label: `Message ${i}` }));

    await act(async () => {
      root.render(
        element(Harness, {
          items,
          more: true,
          loadOlder,
          loadError: "Earlier messages couldn't load. Try again.",
        }),
      );
    });
    expect(loadOlder).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Earlier messages couldn't load. Try again.");

    const retry = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it("virtualizes long lists with spacers and mounts targeted items on HISTORY_EVENT", async () => {
    const items = Array.from({ length: 200 }, (_, i) => ({ id: `m:${i}`, label: `Message ${i}` }));
    await act(async () => {
      root.render(element(Harness, { items, following: true }));
    });
    const mountedInitially = container.querySelectorAll("[data-history-id]").length;
    expect(mountedInitially).toBeLessThan(items.length);
    expect(container.querySelector('[data-history-id="m:199"]')).not.toBeNull();
    expect(container.querySelector('[data-history-id="m:10"]')).toBeNull();
    expect(container.textContent).not.toContain("Show earlier messages");
    expect(container.textContent).not.toContain("Show later messages");

    const viewport = container.firstElementChild as HTMLDivElement;
    vi.spyOn(viewport, "checkVisibility").mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(HISTORY_EVENT, { detail: { id: "m:10" } }));
    });
    expect(container.querySelector('[data-history-id="m:10"]')).not.toBeNull();
  });

  it("retains the reveal target for late-mounted nested windows, then expires it with the pin", async () => {
    function RevealProbe() {
      const target = use(HistoryReveal);
      return element("span", { "data-retained": target?.id ?? "none" });
    }
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `m:${i}`, label: `Message ${i}` }));
    function Harness() {
      const [viewport] = useState(() => createRef<HTMLDivElement>());
      return element(
        "div",
        { ref: viewport, style: { height: "600px", overflowY: "auto" } },
        element(HistoryWindow<{ readonly id: string; readonly label: string }>, {
          items,
          viewport,
          following: true,
          render: () => element(RevealProbe),
        }),
      );
    }
    await act(async () => root.render(element(Harness)));
    const retained = () => container.querySelector("[data-retained]")?.getAttribute("data-retained");
    expect(retained()).toBe("none");

    const viewport = container.firstElementChild as HTMLDivElement;
    vi.spyOn(viewport, "checkVisibility").mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(HISTORY_EVENT, { detail: { id: "m:3" } }));
    });
    expect(retained()).toBe("m:3");

    // When the navigation pin expires, the retained target goes with it: a row virtualized out and
    // back later must not reopen what the reveal once asked for.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    expect(retained()).toBe("none");
  });

  it("keeps prepended history still in useArrivals when tailOnly is enabled", async () => {
    function Probe({ keys }: { keys: ReadonlyArray<string> }) {
      const arrived = useArrivals(keys, { tailOnly: true });
      return element(
        "div",
        null,
        keys.map((key) => element("span", { key, "data-key": key, "data-arrived": String(arrived(key)) })),
      );
    }
    const isArrived = (key: string) =>
      container.querySelector(`[data-key="${key}"]`)?.getAttribute("data-arrived") === "true";

    await act(async () => root.render(element(Probe, { keys: ["u10", "m10"] })));
    expect(isArrived("u10")).toBe(false);
    expect(isArrived("m10")).toBe(false);

    // Prepending 2 older items (<= ARRIVAL_BATCH) must still NOT animate.
    await act(async () => root.render(element(Probe, { keys: ["u9", "m9", "u10", "m10"] })));
    expect(isArrived("u9")).toBe(false);
    expect(isArrived("m9")).toBe(false);

    // Appending a brand-new live item at the tail DOES animate.
    await act(async () => root.render(element(Probe, { keys: ["u9", "m9", "u10", "m10", "u11"] })));
    expect(isArrived("u11")).toBe(true);
    expect(isArrived("u9")).toBe(false);
  });

  it("does not re-pin useStickToBottom when pinKey resets to undefined", async () => {
    function PinProbe({ pinKey }: { pinKey: string | undefined }) {
      const { attachViewport, following, unfollow } = useStickToBottom(pinKey);
      return element(
        "div",
        { ref: attachViewport, "data-following": String(following) },
        element("button", { type: "button", onClick: unfollow }, "Unfollow"),
      );
    }
    const following = () => container.firstElementChild?.getAttribute("data-following") === "true";

    await act(async () => root.render(element(PinProbe, { pinKey: undefined })));
    expect(following()).toBe(true);

    await act(async () => container.querySelector("button")?.click());
    expect(following()).toBe(false);

    // Sending a new prompt (non-undefined pinKey) re-pins to bottom.
    await act(async () => root.render(element(PinProbe, { pinKey: "msg_1" })));
    expect(following()).toBe(true);

    // User scrolls up again; pinKey going back to undefined must NOT re-pin.
    await act(async () => container.querySelector("button")?.click());
    expect(following()).toBe(false);
    await act(async () => root.render(element(PinProbe, { pinKey: undefined })));
    expect(following()).toBe(false);
  });
});
