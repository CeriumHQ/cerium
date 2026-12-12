import { Button } from "@base-ui/react/button";
import { Loader2 } from "lucide-react";
import {
  createContext,
  startTransition,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import type { ThreadHistory } from "../../backend/threadLog.ts";
import { useKeptHidden } from "../../components/KeptViews.tsx";
import {
  anchorScrollDelta,
  computeWindowRange,
  DEFAULT_GAP,
  DEFAULT_ITEM_HEIGHT,
  measureOffsets,
  MIN_MOUNTED,
  PREFETCH_PX,
  VIRTUALIZE_THRESHOLD,
  type ScrollAnchor,
  type WindowRange,
} from "./historyRange.ts";
import { REVEAL_EVENT } from "./useStickToBottom.ts";
import { useLatestCallback } from "../../lib/useLatestCallback.ts";

/** Navigation names one model item; it never asks to mount the entire conversation. */
export const HISTORY_EVENT = "cerium:history";

/** Delay before showing the top loading indicator so fast local loads never flash. */
const LOADER_DELAY_MS = 150;

export interface HistoryTarget {
  readonly id: string;
  /** The one viewport the reveal is for; a target naming another's is ignored. */
  readonly viewport?: HTMLDivElement;
  /** An artifact reveal's signal: once it aborts, the target is nobody's business any more. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * The reveal a window last honoured, handed down so a window nested inside one of its items (an
 * earlier version's) can honour it too whenever it mounts — even long after the event itself.
 */
export const HistoryReveal = createContext<HistoryTarget | undefined>(undefined);

const sameRange = (a: WindowRange, b: WindowRange): boolean =>
  a.start === b.start &&
  a.end === b.end &&
  Math.abs(a.topSpacer - b.topSpacer) <= 0.5 &&
  Math.abs(a.bottomSpacer - b.bottomSpacer) <= 0.5;

const findPrependedCount = (previous: ReadonlyArray<string>, current: ReadonlyArray<string>): number => {
  if (previous.length === 0 || current.length <= previous.length) return 0;
  const first = previous[0];
  if (first === undefined) return 0;
  const at = current.indexOf(first);
  return at > 0 ? at : 0;
};

/**
 * Seamless scroll-driven history window with measured-height virtualization.
 * Loads older pages automatically before the reader reaches the top, keeps the DOM bounded via
 * height-matched spacers in both directions, and preserves scroll position without layout jumps.
 */
export function HistoryWindow<A extends { readonly id: string }>({
  items,
  viewport,
  render,
  history,
  following = true,
  scale = 1,
  contains,
  onReveal,
  onTailMounted,
  adjustScroll,
  nested = false,
}: {
  items: ReadonlyArray<A>;
  viewport: RefObject<HTMLDivElement | null>;
  render: (item: A) => ReactNode;
  /** A window inside another's item: it follows its parent's reveals, never the window event. */
  nested?: boolean;
  history?:
    | Pick<ThreadHistory, "more" | "loadOlder" | "pageRevision" | "loadError" | "skipped" | "fillGaps">
    | undefined;
  following?: boolean;
  scale?: number;
  contains?: ((item: A, id: string) => boolean) | undefined;
  onReveal?: (() => void) | undefined;
  onTailMounted?: ((mounted: boolean) => void) | undefined;
  adjustScroll?: ((delta: number) => void) | undefined;
}) {
  const hidden = useKeptHidden();
  const parentTarget = use(HistoryReveal);
  const [target, setTarget] = useState<HistoryTarget>();
  const containerRef = useRef<HTMLDivElement>(null);
  const heightsRef = useRef(new Map<string, number>());
  const nodesRef = useRef(new Map<string, HTMLDivElement>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const anchorsRef = useRef<ReadonlyArray<ScrollAnchor>>([]);
  const prevIdsRef = useRef<ReadonlyArray<string>>([]);
  const prevStartRef = useRef(0);
  const prevTopBannerRef = useRef("");
  const prevScrollHeightRef = useRef(0);
  const navTargetRef = useRef<string | undefined>(undefined);
  const navTimerRef = useRef<number | undefined>(undefined);
  const selectionIdsRef = useRef<ReadonlyArray<string>>([]);
  const pendingRef = useRef<{ readonly revision: number | undefined; readonly length: number } | undefined>(
    undefined,
  );
  const followingRef = useRef(following);
  const scaleRef = useRef(scale);
  const gapCacheRef = useRef<{
    readonly container: HTMLDivElement;
    readonly scale: number;
    readonly gap: number;
  }>(undefined);

  const [loading, setLoading] = useState(false);
  const [lateLoading, setLateLoading] = useState(false);
  if (!loading && lateLoading) setLateLoading(false);
  const showLoading = loading && lateLoading;
  const [windowState, setWindowState] = useState<{
    readonly range: WindowRange;
    readonly count: number;
    readonly firstId: string | undefined;
  }>(() => ({
    range: {
      start: items.length <= VIRTUALIZE_THRESHOLD ? 0 : Math.max(0, items.length - MIN_MOUNTED),
      end: items.length,
      topSpacer: 0,
      bottomSpacer: 0,
    },
    count: items.length,
    firstId: items[0]?.id,
  }));

  // Derive a render-safe slice before commit (no ref reads) so appends, prepends, and jump-to-end
  // mount the right items in the same commit without flicker.
  let renderRange = windowState.range;
  if (items.length <= VIRTUALIZE_THRESHOLD) {
    renderRange = { start: 0, end: items.length, topSpacer: 0, bottomSpacer: 0 };
  } else {
    let { start, end, topSpacer, bottomSpacer } = renderRange;
    if (windowState.firstId !== undefined && items[0]?.id !== windowState.firstId) {
      const shifted = items.findIndex((item) => item.id === windowState.firstId);
      if (shifted > 0) {
        start += shifted;
        end += shifted;
      }
    }
    if (following) {
      end = items.length;
      if (end - start < MIN_MOUNTED) start = Math.max(0, end - MIN_MOUNTED);
      bottomSpacer = 0;
    } else {
      start = Math.max(0, Math.min(start, Math.max(0, items.length - 1)));
      end = Math.max(start, Math.min(end, items.length));
      if (end - start === 0) {
        start = Math.max(0, items.length - MIN_MOUNTED);
        end = items.length;
      }
    }
    renderRange = { start, end, topSpacer, bottomSpacer };
  }

  const { start, end, topSpacer, bottomSpacer } = renderRange;

  const shiftScroll = useEffectEvent((delta: number) => {
    if (Math.abs(delta) < 0.5) return;
    if (adjustScroll) adjustScroll(delta);
    else viewport.current?.scrollBy({ top: delta, behavior: "instant" });
  });

  const readGap = () => {
    const container = containerRef.current;
    if (!container) return DEFAULT_GAP;
    const currentScale = scaleRef.current || 1;
    const cached = gapCacheRef.current;
    if (cached !== undefined && cached.container === container && cached.scale === currentScale) {
      return cached.gap;
    }
    const parsed = Number.parseFloat(getComputedStyle(container).rowGap);
    const gap = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GAP;
    gapCacheRef.current = { container, scale: currentScale, gap };
    return gap;
  };

  const contentOffsetTop = () => {
    const view = viewport.current;
    const container = containerRef.current;
    if (!view || !container) return 0;
    return container.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;
  };

  const captureAnchors = useEffectEvent(() => {
    const view = viewport.current;
    if (!view || hidden) return;
    const viewTop = view.getBoundingClientRect().top;
    const anchors: Array<ScrollAnchor> = [];
    for (let i = start; i < end && anchors.length < 3; i++) {
      const id = items[i]?.id;
      if (id === undefined) continue;
      const node = nodesRef.current.get(id);
      if (!node || !node.isConnected) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > viewTop + 1) {
        anchors.push({ id, topInViewport: rect.top - viewTop });
      }
    }
    anchorsRef.current = anchors;
    prevScrollHeightRef.current = view.scrollHeight;
  });

  const pinnedIndicesOf = (list: ReadonlyArray<A>): ReadonlyArray<number> => {
    const pinned: number[] = [];
    const nav = navTargetRef.current;
    if (nav !== undefined) {
      const idx = list.findIndex((item) => item.id === nav);
      if (idx >= 0) pinned.push(idx);
    }
    for (const id of selectionIdsRef.current) {
      const idx = list.findIndex((item) => item.id === id);
      if (idx >= 0) pinned.push(idx);
    }
    return pinned;
  };

  const recomputeWindow = useEffectEvent((overrideScrollTop?: number, forceFollow?: boolean) => {
    const view = viewport.current;
    if (!view || hidden) return;
    const currentScale = scaleRef.current || 1;
    const ids = items.map((item) => item.id);
    const gap = readGap();
    const scrollTop = overrideScrollTop ?? view.scrollTop;
    const offsetTop = contentOffsetTop();
    const viewportTop = Math.max(0, (scrollTop - offsetTop) / currentScale);
    const viewportHeight = Math.max(200, view.clientHeight / currentScale);
    const next = computeWindowRange({
      ids,
      heights: heightsRef.current,
      gap,
      viewportTop,
      viewportHeight,
      following: forceFollow ?? followingRef.current,
      pinnedIndices: pinnedIndicesOf(items),
    });
    setWindowState((prev) =>
      sameRange(prev.range, next) && prev.count === items.length && prev.firstId === items[0]?.id
        ? prev
        : { range: next, count: items.length, firstId: items[0]?.id },
    );
  });

  const requestOlder = useLatestCallback(() => {
    if (!history?.more || !history.loadOlder || pendingRef.current !== undefined) return;
    pendingRef.current = { revision: history.pageRevision, length: items.length };
    setLoading(true);
    history.loadOlder();
  });

  const maybePrefetch = useEffectEvent(() => {
    const view = viewport.current;
    if (
      hidden ||
      !view ||
      !history?.more ||
      !history.loadOlder ||
      history.loadError ||
      pendingRef.current !== undefined ||
      items.length === 0
    ) {
      return;
    }
    if (view.scrollTop < PREFETCH_PX) {
      requestOlder();
    }
  });

  // Delay showing the inline loading spinner so fast local loads never flash.
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setLateLoading(true), LOADER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  // Keep refs synced before paint and report whether the live tail is mounted.
  useLayoutEffect(() => {
    followingRef.current = following;
    scaleRef.current = scale;
    onTailMounted?.(end === items.length);
  }, [following, scale, end, items.length, onTailMounted]);

  // Core commit-time layout pass: settle pending loads, restore scroll anchor without flicker,
  // measure mounted item heights, refine the virtual window, and prefetch if near the top.
  useLayoutEffect(() => {
    if (hidden) return;
    const pending = pendingRef.current;
    if (
      pending !== undefined &&
      (pending.length !== items.length || pending.revision !== history?.pageRevision || !history?.more)
    ) {
      pendingRef.current = undefined;
      setLoading(false);
    }

    const view = viewport.current;
    const currentIds = items.map((item) => item.id);
    const prepended = findPrependedCount(prevIdsRef.current, currentIds);
    const topBannerKey = `${showLoading ? 1 : 0}:${history?.loadError ? 1 : 0}:${history?.skipped ? 1 : 0}`;
    const structureChanged =
      prepended > 0 ||
      currentIds.length !== prevIdsRef.current.length ||
      currentIds[0] !== prevIdsRef.current[0] ||
      start !== prevStartRef.current ||
      topBannerKey !== prevTopBannerRef.current;

    if (view && !following && structureChanged) {
      const viewTop = view.getBoundingClientRect().top;
      const mountedTops = new Map<string, number>();
      for (const [id, node] of nodesRef.current) {
        if (node.isConnected) mountedTops.set(id, node.getBoundingClientRect().top - viewTop);
      }
      const delta = anchorScrollDelta(anchorsRef.current, mountedTops);
      if (delta !== undefined && Math.abs(delta) > 0.5) {
        shiftScroll(delta);
      } else if (delta === undefined && prepended > 0) {
        const diff = view.scrollHeight - prevScrollHeightRef.current;
        if (Math.abs(diff) > 0.5) shiftScroll(diff);
      }
    }

    // Record accurate heights for every mounted node right after commit so ResizeObserver won't
    // double-compensate on initial mount.
    for (const [id, node] of nodesRef.current) {
      if (!node.isConnected) continue;
      const height = node.offsetHeight;
      if (height > 0) heightsRef.current.set(id, height);
    }

    // Prune stale height entries when items are removed (e.g. rewinds).
    if (heightsRef.current.size > currentIds.length + 128) {
      const active = new Set(currentIds);
      for (const id of heightsRef.current.keys()) {
        if (!active.has(id)) heightsRef.current.delete(id);
      }
    }

    prevIdsRef.current = currentIds;
    prevStartRef.current = start;
    prevTopBannerRef.current = topBannerKey;
    recomputeWindow();
    captureAnchors();
    maybePrefetch();
  }, [
    items,
    start,
    end,
    following,
    scale,
    hidden,
    showLoading,
    history?.pageRevision,
    history?.more,
    history?.loadError,
    history?.skipped,
    viewport,
  ]);

  // Observe mounted item size changes (e.g. async code highlighting, diagrams, expanded work)
  // and compensate scrollTop when an item strictly above the viewport changes height.
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      if (hidden) return;
      const view = viewport.current;
      if (!view) return;
      const viewTop = view.getBoundingClientRect().top;
      const currentScale = scaleRef.current || 1;
      let aboveDelta = 0;
      let changed = false;
      for (const entry of entries) {
        const node = entry.target as HTMLDivElement;
        const id = node.dataset["historyId"];
        if (id === undefined || !node.isConnected) continue;
        const nextHeight = node.offsetHeight;
        if (nextHeight <= 0) continue;
        const prevHeight = heightsRef.current.get(id) ?? DEFAULT_ITEM_HEIGHT;
        if (Math.abs(nextHeight - prevHeight) <= 0.5) continue;
        heightsRef.current.set(id, nextHeight);
        changed = true;
        if (!followingRef.current && node.getBoundingClientRect().bottom <= viewTop + 1) {
          aboveDelta += (nextHeight - prevHeight) * currentScale;
        }
      }
      if (Math.abs(aboveDelta) > 0.5) shiftScroll(aboveDelta);
      if (changed) {
        recomputeWindow();
        captureAnchors();
      }
    });
    observerRef.current = observer;
    for (const node of nodesRef.current.values()) {
      if (node.isConnected) observer.observe(node);
    }
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [hidden, viewport]);

  // Scroll listener: update virtual window smoothly on animation frames, keep scroll anchors fresh,
  // and prefetch older history as soon as the reader approaches the top.
  useEffect(() => {
    const view = viewport.current;
    if (!view || hidden) return;
    let frame = 0;
    const onScroll = () => {
      maybePrefetch();
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          // Defer anchor reads to rAF and skip them while pinned to the live tail.
          if (!followingRef.current) captureAnchors();
          // Re-windowing is catch-up work: input and paint stay ahead of it, while the overscan
          // keeps the rows it is about to mount covered.
          startTransition(() => recomputeWindow());
        });
      }
    };
    view.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      view.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [viewport, hidden]);

  // Explicit navigation (PromptStepper, FindBar, Artifacts) and active text selection pinning.
  const reveal = useEffectEvent((target: HistoryTarget, forward: boolean) => {
    const view = viewport.current;
    if (!view?.checkVisibility()) return;
    if (target.signal?.aborted) return;
    if (target.viewport !== undefined && target.viewport !== view) return;
    const id = target.id;
    const at = items.findIndex((item) => item.id === id || contains?.(item, id));
    if (at < 0) return;
    // A window the event is for passes it down: a nested window revealing inside one of its items
    // finds it here whenever it mounts, however late.
    if (forward) setTarget(target);
    onReveal?.();
    view.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
    const targetId = items[at]!.id;
    anchorsRef.current = [];
    navTargetRef.current = targetId;
    window.clearTimeout(navTimerRef.current);
    navTimerRef.current = window.setTimeout(() => {
      if (navTargetRef.current === targetId) navTargetRef.current = undefined;
      // The retained target expires with the pin: a later virtualization must not reopen it.
      if (forward) setTarget((current) => (current === target ? undefined : current));
    }, 600);
    const ids = items.map((item) => item.id);
    const { offsets } = measureOffsets(ids, heightsRef.current, readGap());
    const currentScale = scaleRef.current || 1;
    const targetScrollTop = Math.max(0, contentOffsetTop() + offsets[at]! * currentScale - 24);
    recomputeWindow(targetScrollTop, false);
    if (!nodesRef.current.has(targetId)) {
      view.scrollTo({ top: targetScrollTop, behavior: "instant" });
    }
  });

  // A nested window answers its parent's retained target instead of the window event, both when it
  // first mounts inside a disclosure just opened and when the target moves on.
  useEffect(() => {
    // Revealing pins and scrolls the window: state that only exists so the target mounts.
    // oxlint-disable-next-line react/set-state-in-effect
    if (nested && parentTarget) reveal(parentTarget, false);
  }, [nested, parentTarget]);

  useEffect(() => {
    const navigate = (event: Event) => {
      // Only the outermost window answers the event; nested ones hear it through HistoryReveal.
      const detail = (event as CustomEvent<HistoryTarget>).detail;
      if (detail?.id === undefined) return;
      reveal(detail, true);
    };
    const onSelection = () => {
      const container = containerRef.current;
      const selection = document.getSelection();
      if (!container || !selection || selection.isCollapsed) {
        if (selectionIdsRef.current.length > 0) {
          selectionIdsRef.current = [];
          recomputeWindow();
        }
        return;
      }
      const next: string[] = [];
      const addNode = (node: Node | null) => {
        if (!node || !container.contains(node)) return;
        const el = node instanceof Element ? node : node.parentElement;
        const id = el?.closest<HTMLElement>("[data-history-id]")?.dataset["historyId"];
        if (id !== undefined && !next.includes(id)) next.push(id);
      };
      addNode(selection.anchorNode);
      addNode(selection.focusNode);
      const changed =
        next.length !== selectionIdsRef.current.length ||
        next.some((id, index) => selectionIdsRef.current[index] !== id);
      if (changed) {
        selectionIdsRef.current = next;
        recomputeWindow();
      }
    };
    if (!nested) window.addEventListener(HISTORY_EVENT, navigate);
    document.addEventListener("selectionchange", onSelection);
    return () => {
      if (!nested) window.removeEventListener(HISTORY_EVENT, navigate);
      document.removeEventListener("selectionchange", onSelection);
      window.clearTimeout(navTimerRef.current);
    };
  }, [viewport, nested]);

  const onRowMount = useLatestCallback((id: string, node: HTMLDivElement) => {
    nodesRef.current.set(id, node);
    observerRef.current?.observe(node);
  });

  const onRowUnmount = useLatestCallback((id: string, node: HTMLDivElement) => {
    observerRef.current?.unobserve(node);
    if (nodesRef.current.get(id) === node) nodesRef.current.delete(id);
  });

  const retryButton =
    "rounded-md px-2 py-1 text-meta font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40";

  return (
    <HistoryReveal value={nested ? parentTarget : target}>
      <div ref={containerRef} className="flex min-w-0 flex-col gap-3">
        {showLoading ? (
          <output
            aria-live="polite"
            className="flex items-center justify-center gap-2 py-1 text-meta text-fg-tertiary"
          >
            <Loader2 size={13} className="animate-spin" />
            <span>Loading earlier messages…</span>
          </output>
        ) : null}
        {history?.loadError ? (
          <output
            aria-live="polite"
            className="flex items-center justify-center gap-2 py-1 text-meta text-fg-secondary"
          >
            <span>{history.loadError}</span>
            {history.more && history.loadOlder ? (
              <Button className={retryButton} disabled={loading} onClick={requestOlder}>
                Retry
              </Button>
            ) : null}
          </output>
        ) : null}
        {history?.skipped && history.fillGaps ? (
          <div className="flex items-center justify-center py-1">
            <Button className={retryButton} onClick={history.fillGaps}>
              Tool activity was skipped in this jump · Load it
            </Button>
          </div>
        ) : null}
        {topSpacer > 0 ? (
          <div aria-hidden data-history-spacer="top" style={{ height: topSpacer }} className="shrink-0" />
        ) : null}
        {items.slice(start, end).map((item) => (
          <HistoryRow key={item.id} id={item.id} onMount={onRowMount} onUnmount={onRowUnmount}>
            {render(item)}
          </HistoryRow>
        ))}
        {bottomSpacer > 0 ? (
          <div
            aria-hidden
            data-history-spacer="bottom"
            style={{ height: bottomSpacer }}
            className="shrink-0"
          />
        ) : null}
      </div>
    </HistoryReveal>
  );
}

function HistoryRow({
  id,
  onMount,
  onUnmount,
  children,
}: {
  readonly id: string;
  readonly onMount: (id: string, node: HTMLDivElement) => void;
  readonly onUnmount: (id: string, node: HTMLDivElement) => void;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    onMount(id, node);
    return () => onUnmount(id, node);
  }, [id, onMount, onUnmount]);
  return (
    <div ref={ref} data-history-id={id} className="flex min-w-0 flex-col gap-3">
      {children}
    </div>
  );
}
