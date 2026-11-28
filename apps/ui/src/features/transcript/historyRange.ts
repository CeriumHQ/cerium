/** Threads with this many items or fewer render directly without spacers. */
export const VIRTUALIZE_THRESHOLD = 60;

/** Default height estimate for an unmeasured item, in unzoomed CSS pixels. */
export const DEFAULT_ITEM_HEIGHT = 72;

/** Default flex column gap (`gap-3`), in unzoomed CSS pixels. */
export const DEFAULT_GAP = 12;

/** Mounted buffer above and below the viewport, in unzoomed CSS pixels. */
export const OVERSCAN_PX = 1200;

/** Distance from the top of the viewport that triggers automatic older-page prefetch, in viewport pixels. */
export const PREFETCH_PX = 800;

/** Minimum number of items kept mounted when virtualizing. */
export const MIN_MOUNTED = 24;

export interface WindowRange {
  readonly start: number;
  readonly end: number;
  readonly topSpacer: number;
  readonly bottomSpacer: number;
}

export interface OffsetTable {
  /** Top offset of item `i` in unzoomed CSS pixels; `offsets[n]` equals `totalHeight`. */
  readonly offsets: Float64Array;
  readonly totalHeight: number;
}

/** Computes cumulative Y offsets for every item using measured heights (falling back to estimates). */
export const measureOffsets = (
  ids: ReadonlyArray<string>,
  heights: ReadonlyMap<string, number>,
  gap = DEFAULT_GAP,
  estimate = DEFAULT_ITEM_HEIGHT,
): OffsetTable => {
  const n = ids.length;
  const offsets = new Float64Array(n + 1);
  if (n === 0) return { offsets, totalHeight: 0 };
  let y = 0;
  for (let i = 0; i < n; i++) {
    offsets[i] = y;
    const height = heights.get(ids[i]!) ?? estimate;
    y += height + (i < n - 1 ? gap : 0);
  }
  offsets[n] = y;
  return { offsets, totalHeight: y };
};

/** Returns the first index `i` in `[0, n)` whose bottom edge exceeds `y`, or `n` if none does. */
const findStartIndex = (
  offsets: Float64Array,
  ids: ReadonlyArray<string>,
  heights: ReadonlyMap<string, number>,
  y: number,
  estimate: number,
): number => {
  const n = ids.length;
  if (y <= 0 || n === 0) return 0;
  let low = 0;
  let high = n;
  while (low < high) {
    const mid = (low + high) >> 1;
    const bottom = offsets[mid]! + (heights.get(ids[mid]!) ?? estimate);
    if (bottom <= y) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, n);
};

/** Returns the first index `i` in `[0, n]` whose top edge is at or past `y`. */
const findEndIndex = (offsets: Float64Array, n: number, y: number): number => {
  if (y <= 0 || n === 0) return 0;
  let low = 0;
  let high = n;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid]! < y) low = mid + 1;
    else high = mid;
  }
  return low;
};

/**
 * Computes the mounted slice `[start, end)` and exact flex-gap-compensated spacer heights so the
 * scroll container's total height stays equal to `totalHeight` as items mount and unmount.
 */
export const computeWindowRange = ({
  ids,
  heights,
  gap = DEFAULT_GAP,
  estimate = DEFAULT_ITEM_HEIGHT,
  viewportTop,
  viewportHeight,
  following,
  pinnedIndices = [],
  overscan = OVERSCAN_PX,
}: {
  readonly ids: ReadonlyArray<string>;
  readonly heights: ReadonlyMap<string, number>;
  readonly gap?: number;
  readonly estimate?: number;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly following: boolean;
  readonly pinnedIndices?: ReadonlyArray<number>;
  readonly overscan?: number;
}): WindowRange => {
  const n = ids.length;
  if (n === 0) return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  if (n <= VIRTUALIZE_THRESHOLD) return { start: 0, end: n, topSpacer: 0, bottomSpacer: 0 };

  const { offsets, totalHeight } = measureOffsets(ids, heights, gap, estimate);
  const viewH = Math.max(200, viewportHeight);
  let start: number;
  let end: number;

  if (following) {
    end = n;
    const minY = Math.max(0, totalHeight - viewH - overscan);
    start = findStartIndex(offsets, ids, heights, minY, estimate);
    start = Math.min(start, Math.max(0, n - MIN_MOUNTED));
  } else {
    const minY = Math.max(0, viewportTop - overscan);
    const maxY = viewportTop + viewH + overscan;
    start = findStartIndex(offsets, ids, heights, minY, estimate);
    end = findEndIndex(offsets, n, maxY);
    if (end - start < MIN_MOUNTED) {
      const center = Math.floor((start + end) / 2);
      const half = Math.ceil(MIN_MOUNTED / 2);
      start = Math.max(0, Math.min(center - half, n - MIN_MOUNTED));
      end = Math.min(n, start + MIN_MOUNTED);
    }
  }

  for (const idx of pinnedIndices) {
    if (idx < 0 || idx >= n) continue;
    if (idx < start) start = idx;
    if (idx >= end) end = idx + 1;
  }

  if (start >= end) {
    start = Math.max(0, n - MIN_MOUNTED);
    end = n;
  }

  // Flex gap adds one `gap` after `topSpacer` (when `start > 0`) and one before `bottomSpacer` (when `end < n`).
  const topSpacer = start > 0 ? Math.max(0, offsets[start]! - gap) : 0;
  const bottomSpacer = end < n ? Math.max(0, totalHeight - offsets[end]!) : 0;
  return { start, end, topSpacer, bottomSpacer };
};

export interface ScrollAnchor {
  readonly id: string;
  /** `element.getBoundingClientRect().top - viewport.getBoundingClientRect().top` in viewport px. */
  readonly topInViewport: number;
}

/**
 * Finds the first saved anchor whose id still exists in `mounted` and returns the scroll delta needed
 * to keep it at the exact same viewport Y coordinate.
 */
export const anchorScrollDelta = (
  anchors: ReadonlyArray<ScrollAnchor>,
  mounted: ReadonlyMap<string, number>,
): number | undefined => {
  for (const anchor of anchors) {
    const currentTop = mounted.get(anchor.id);
    if (currentTop !== undefined) return currentTop - anchor.topInViewport;
  }
  return undefined;
};
