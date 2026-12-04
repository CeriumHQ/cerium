import { useCallback, useEffect, useEffectEvent, useRef } from "react";

// The narrow window shows one pane at a time, so a phone's Back (the gesture, the hardware button, the
// browser's arrow) should step back to the pane before rather than leave the app. Each pane the
// window goes deeper into puts an entry on the browser's history; Back takes one off and the window
// steps back to match. The address never changes.

const KEY = "ceriumDepth";

const depthOf = (state: unknown): number =>
  typeof state === "object" && state !== null && KEY in state && typeof state[KEY] === "number"
    ? state[KEY]
    : 0;

/** How long the window waits for the browser to answer its own trip through the history. */
const SETTLE_MS = 300;

/**
 * Keeps the browser's history as deep as the window: `depth` is how many panes down it is (0 for the
 * list), and `back` steps it up by one.
 */
export function useBackNavigation(depth: number, back: () => void) {
  /** How many entries sit above the page's own, counting any a reload left behind. */
  const pushed = useRef(depthOf(history.state));
  /** Set while the window moves through the history itself, so the event that causes isn't a Back. */
  const settling = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The frames a growing depth waits on before pushing its entries; 0 when none is pending. */
  const firstFrame = useRef(0);
  const secondFrame = useRef(0);
  const stepBack = useEffectEvent(back);

  /** Drops both pending frames of a push that hasn't happened yet. */
  const cancelPush = useCallback(() => {
    if (firstFrame.current !== 0) {
      cancelAnimationFrame(firstFrame.current);
      firstFrame.current = 0;
    }
    if (secondFrame.current !== 0) {
      cancelAnimationFrame(secondFrame.current);
      secondFrame.current = 0;
    }
  }, []);

  const settle = (steps: number) => {
    settling.current = true;
    // An out-of-range trip gets no answer; don't swallow the next real Back waiting for one.
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settling.current = false;
    }, SETTLE_MS);
    history.go(steps);
  };

  useEffect(() => {
    if (depth > pushed.current) {
      // A swipe back shows the picture the browser last painted of the pane it leaves, so the pane has
      // to paint its selection before the entry is made: the first frame paints it, the second is past it.
      firstFrame.current = requestAnimationFrame(() => {
        firstFrame.current = 0;
        secondFrame.current = requestAnimationFrame(() => {
          secondFrame.current = 0;
          for (let level = pushed.current + 1; level <= depth; level += 1) {
            history.pushState({ [KEY]: level }, "");
            pushed.current = level;
          }
        });
      });
      // A depth that replaces this one, or the window going away, drops both frames before either pushes.
      return cancelPush;
    }
    if (depth < pushed.current) {
      // The window stepped back by its own buttons: drop the entries it no longer needs.
      const extra = pushed.current - depth;
      pushed.current = depth;
      settle(-extra);
    }
  }, [depth, cancelPush]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (settling.current) {
        settling.current = false;
        return;
      }
      const level = depthOf(event.state);
      if (level < pushed.current) {
        pushed.current = level;
        cancelPush();
        stepBack();
      } else if (level > pushed.current) {
        // Forward into a pane the window has left: undo it.
        settle(pushed.current - level);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      clearTimeout(settleTimer.current);
    };
  }, [cancelPush]);
}
