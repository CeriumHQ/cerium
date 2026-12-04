// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { Check } from "lucide-react";
import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  rubberBand,
  SWIPE,
  swipeArmed,
  swipeIntent,
  swipeOffset,
  swipeRelease,
  SwipeableCard,
  type SwipeSides,
} from "../src/features/threads/SwipeableCard.tsx";
import { waitingLabel } from "../src/features/threads/WaitingCapsule.tsx";

const inbox: SwipeSides = { leading: true, trailing: 2, leadingCommits: true, trailingCommits: true };
const moreOnly: SwipeSides = { leading: false, trailing: 1, leadingCommits: false, trailingCommits: false };
const width = 360;

describe("swipeIntent", () => {
  it("waits until the touch has moved far enough", () => {
    expect(swipeIntent(8, 2, 200)).toBe("undecided");
  });

  it("takes a mostly horizontal move as a swipe", () => {
    expect(swipeIntent(-16, 6, 200)).toBe("horizontal");
    expect(swipeIntent(16, 6, 200)).toBe("horizontal");
  });

  it("leaves a mostly vertical move to the scroll", () => {
    expect(swipeIntent(12, 10, 200)).toBe("ignore");
    expect(swipeIntent(2, 14, 200)).toBe("ignore");
  });

  it("leaves a swipe right from the screen's edge to the system's Back", () => {
    expect(swipeIntent(20, 0, SWIPE.edge - 1)).toBe("ignore");
    expect(swipeIntent(-20, 0, SWIPE.edge - 1)).toBe("horizontal");
    expect(swipeIntent(20, 0, SWIPE.edge)).toBe("horizontal");
  });

  it("lets an open card be swiped from the edge", () => {
    expect(swipeIntent(20, 0, 4, false)).toBe("horizontal");
  });
});

describe("swipeOffset", () => {
  it("follows the finger up to the revealed actions", () => {
    expect(swipeOffset(60, inbox)).toBe(60);
    expect(swipeOffset(-140, inbox)).toBe(-140);
  });

  it("resists past them", () => {
    expect(rubberBand(SWIPE.reveal + 100, SWIPE.reveal)).toBeCloseTo(SWIPE.reveal + 35);
    expect(swipeOffset(-(2 * SWIPE.reveal + 100), inbox)).toBeCloseTo(-(2 * SWIPE.reveal + 35));
  });

  it("resists from the start toward a side with no action", () => {
    expect(swipeOffset(100, moreOnly)).toBeCloseTo(35);
  });
});

describe("swipeArmed", () => {
  it("arms past the commit share of the card's width", () => {
    expect(swipeArmed(width * SWIPE.commit - 1, width, inbox)).toBe(false);
    expect(swipeArmed(width * SWIPE.commit, width, inbox)).toBe(true);
    expect(swipeArmed(-width * SWIPE.commit, width, inbox)).toBe(true);
  });

  it("never arms a side with nothing to commit", () => {
    expect(swipeArmed(-width, width, moreOnly)).toBe(false);
  });
});

describe("swipeRelease", () => {
  it("commits a full swipe", () => {
    expect(swipeRelease(250, 110, 0, width, inbox)).toBe("commitLeading");
    expect(swipeRelease(-250, -160, 0, width, inbox)).toBe("commitTrailing");
  });

  it("springs back below half the reveal", () => {
    expect(swipeRelease(30, 30, 0, width, inbox)).toBe("close");
    expect(swipeRelease(-60, -60, 0, width, inbox)).toBe("close");
  });

  it("stays open past half the reveal", () => {
    expect(swipeRelease(50, 50, 0, width, inbox)).toBe("openLeading");
    expect(swipeRelease(-90, -90, 0, width, inbox)).toBe("openTrailing");
  });

  it("follows a fling either way", () => {
    expect(swipeRelease(-30, -30, -1, width, inbox)).toBe("openTrailing");
    expect(swipeRelease(-120, -120, 1, width, inbox)).toBe("close");
  });
});

describe("waitingLabel", () => {
  it("counts the threads waiting", () => {
    expect(waitingLabel(1)).toBe("1 thread waiting for you");
    expect(waitingLabel(3)).toBe("3 threads waiting for you");
  });
});

describe("SwipeableCard committing a swipe", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query === "(pointer: coarse)",
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    Element.prototype.setPointerCapture = () => undefined;
    Element.prototype.releasePointerCapture = () => undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const layer = () => container.querySelector<HTMLElement>('[class*="touch-pan-y"]')!;
  const out = () => layer().style.translate !== "";

  const render = (run: () => Promise<boolean>) =>
    root.render(
      element(SwipeableCard, {
        leading: { label: "Done", icon: Check, tone: "success", leaves: true, run },
        trailing: [],
        children: element("div", {}, "card"),
      }),
    );

  const fire = (type: string, x: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      clientX: x,
      clientY: 200,
      pointerType: "touch",
      button: 0,
    });

  /** A full swipe right: down, far enough sideways, up. */
  const fullSwipe = async () => {
    await act(async () => {
      const target = layer();
      target.dispatchEvent(fire("pointerdown", 200));
      target.dispatchEvent(fire("pointermove", 460));
      target.dispatchEvent(fire("pointerup", 460));
    });
  };

  it("keeps the card out when the action succeeds, and never runs it twice", async () => {
    const run = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true));
    await act(async () => render(run));
    await fullSwipe();
    expect(out()).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(SWIPE.leave));
    expect(run).toHaveBeenCalledOnce();
    // A second swipe while the first still holds the card can't start another action.
    await fullSwipe();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(out()).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it("brings the card back when the action answers false", async () => {
    const run = vi.fn<() => Promise<boolean>>(() => Promise.resolve(false));
    await act(async () => render(run));
    await fullSwipe();
    await act(async () => vi.advanceTimersByTimeAsync(SWIPE.leave));
    expect(run).toHaveBeenCalledOnce();
    expect(out()).toBe(false);
  });

  it("brings the card back when the action rejects", async () => {
    const run = vi.fn<() => Promise<boolean>>(() => Promise.reject(new Error("offline")));
    await act(async () => render(run));
    await fullSwipe();
    await act(async () => vi.advanceTimersByTimeAsync(SWIPE.leave));
    expect(run).toHaveBeenCalledOnce();
    expect(out()).toBe(false);
  });

  it("waits for a pending action past the old revert time, then settles by its answer", async () => {
    let answer!: (done: boolean) => void;
    const run = vi.fn<() => Promise<boolean>>(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    await act(async () => render(run));
    await fullSwipe();
    await act(async () => vi.advanceTimersByTimeAsync(SWIPE.leave));
    expect(run).toHaveBeenCalledOnce();
    // Well past when a fixed wait would have restored it, the card still waits on the action.
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(out()).toBe(true);
    await act(async () => {
      answer(false);
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(out()).toBe(false);
  });

  it("waits for a pending action that then succeeds, keeping the card out", async () => {
    let answer!: (done: boolean) => void;
    const run = vi.fn<() => Promise<boolean>>(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    await act(async () => render(run));
    await fullSwipe();
    await act(async () => vi.advanceTimersByTimeAsync(SWIPE.leave + 5_000));
    expect(out()).toBe(true);
    await act(async () => {
      answer(true);
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(out()).toBe(true);
  });
});
