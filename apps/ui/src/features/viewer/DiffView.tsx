import type { DiffHunk } from "@cerium/rpc";
import { Button } from "../../components/ui/Button.tsx";
import { ArrowDown, ArrowUp, Check, ChevronsUpDown, MessageSquare, Plus, WrapText } from "lucide-react";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { useCompact } from "../../app/compact.ts";
import type { DraftCommentFile } from "../composer/draft.ts";
import { lineRange } from "../composer/draft.ts";
import { useCoarsePointer } from "../composer/pointer.ts";
import { CHUNK, LINE_HEIGHT, LineNumber, Run } from "./CodeView.tsx";
import { VisibleChunk } from "./VisibleChunk.tsx";
import { useHighlightRange, useHighlightSource, type HighlightSource, type Line } from "./highlight.ts";
import {
  changedWords,
  numberHunks,
  pieces,
  replacedPairs,
  splitRows,
  type NumberedLine,
  type Range,
} from "./model.ts";

export type DiffLayout = "unified" | "split";

const marker = { context: " ", removed: "−", added: "+" } as const;
const tint = {
  context: "",
  removed: "bg-error/10",
  added: "bg-success/10",
} as const;
const markerTint = {
  context: "text-fg-disabled",
  removed: "text-error-text",
  added: "text-success-text",
} as const;
/** The words that changed within a changed line, a step stronger than the line's own tint. */
const wordMark = { context: "", removed: "rounded-[2px] bg-error/25", added: "rounded-[2px] bg-success/25" };

const number = "shrink-0 px-2 text-right text-fg-disabled tabular-nums select-none";

/** Picking a diff's changed lines, to stage, unstage or discard only those. */
export interface DiffPicking {
  /** The line at `line` of hunk `hunk` is picked. */
  readonly picked: (hunk: number, line: number) => boolean;
  /** Picks a changed line or unpicks it; `extend` picks every changed line from the last one picked. */
  readonly onPick: (hunk: number, line: number, extend: boolean) => void;
  /** What acts on a hunk as a whole, on the bar above it; nothing leaves the hunk without a bar of its own. */
  readonly hunkActions: (hunk: number) => ReactNode;
}

/**
 * The unchanged lines a diff leaves out between two hunks, with a way to show the whole file; while
 * lines are picked, the bar above each hunk, with what acts on it.
 */
function Gap({
  lines,
  onExpand,
  children,
}: {
  lines: number;
  onExpand: (() => void) | undefined;
  children?: ReactNode;
}) {
  const label = lines === 1 ? "1 unchanged line" : `${lines.toLocaleString()} unchanged lines`;
  // A hunk that folds nothing away keeps only its actions, on a bar of its own that draws no band.
  const band = lines === 0 ? "" : "border-y border-line-subtle bg-surface-hover";
  return (
    <div
      className={`flex items-center text-meta text-fg-tertiary select-none ${band} ${children === undefined ? "h-7" : "h-8 pr-1.5 pointer-coarse:h-11 pointer-coarse:pr-2 pointer-coarse:[&_button]:h-9"}`}
    >
      {lines === 0 ? null : onExpand ? (
        <button
          type="button"
          onClick={onExpand}
          className="flex h-full items-center gap-1.5 px-3 font-sans transition-colors hover:text-fg-primary"
        >
          <ChevronsUpDown size={12} strokeWidth={2} />
          {label}
        </button>
      ) : (
        <span className="px-3 font-sans">{label}</span>
      )}
      {children === undefined ? null : (
        <span className="ml-auto flex items-center gap-1 font-sans">{children}</span>
      )}
    </div>
  );
}

/** The box beside a changed line that picks it. */
function Pick({ picked, onPick }: { picked: boolean; onPick: (extend: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={picked ? "Unpick line" : "Pick line"}
      // Shift extends the pick; the browser would select text instead.
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
      onClick={(event) => onPick(event.shiftKey)}
      className="grid w-6 shrink-0 cursor-default place-items-center self-stretch outline-none select-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
    >
      <span
        className={`grid size-3 place-items-center rounded-[3px] border transition-[opacity,background-color,border-color] duration-100 ${picked ? "border-accent bg-accent text-accent-fg" : "border-line-strong opacity-40 group-hover/line:opacity-100"}`}
      >
        {picked ? <Check size={9} strokeWidth={3.5} /> : null}
      </span>
    </button>
  );
}

/** Where a context line's box would be, so the columns line up. */
const NoPick = () => <span className="w-6 shrink-0" aria-hidden="true" />;

/** A picked line's mark down its left edge. */
const pickedEdge = "shadow-[inset_2px_0_0_var(--color-accent)]";

/** A line marked for a comment run, by its hunk's index and its own within the hunk. */
const runId = (hunk: number, line: number) => `${hunk}:${line}`;

const runAt = (id: string): readonly [number, number] => {
  const split = id.indexOf(":");
  return [Number(id.slice(0, split)), Number(id.slice(split + 1))];
};

/** `ids`, first to last as the diff shows them. */
const orderedId = (a: string, b: string) => {
  const [hunkA, lineA] = runAt(a);
  const [hunkB, lineB] = runAt(b);
  return hunkA - hunkB || lineA - lineB;
};

/** The lines of the diff that show, from `from` to `to`, whichever comes first, both included; the stretch folded between hunks isn't. */
const linesBetween = (hunks: ReadonlyArray<DiffHunk>, from: string, to: string): ReadonlyArray<string> => {
  const shown = hunks.flatMap((hunk, at) => hunk.lines.map((_, index) => runId(at, index)));
  const start = shown.indexOf(from);
  const end = shown.indexOf(to);
  return start === -1 || end === -1 ? [to] : shown.slice(Math.min(start, end), Math.max(start, end) + 1);
};

/**
 * What a diff carries to comment on its lines: the numbers that a comment waiting in the draft
 * covers, and where the run the user picks goes when it's added.
 */
export interface DiffCommenting {
  /** Line numbers that a comment waiting in the draft covers, at the number each line anchors. */
  readonly marked: ReadonlySet<number>;
  /** What hangs under a line besides the run's box: a review's findings whose last line it is. */
  readonly under?: ((line: NumberedLine) => ReactNode) | undefined;
  /** Adds the run's comment, with the file, its lines and the remark under them. */
  readonly onAdd: (comment: {
    readonly quote: string;
    readonly file: DraftCommentFile;
    readonly text: string;
  }) => void;
  /**
   * The comments waiting in the draft and how to show them, for the phone's hunk navigator; without,
   * it counts the runs of marked lines in this diff and its button goes to the next one.
   */
  readonly tray?: { readonly count: number; readonly open: () => void } | undefined;
}

/** Hunk starts the navigator scrolls to sit this far under the top of the view. */
const HUNK_MARGIN = 12;

/**
 * The hunk to go to from `position`, the point in the diff just under the top of the view: the first
 * that starts below it, or the last that starts above it. `offsets` are where each hunk starts.
 */
export const hunkTarget = (
  offsets: ReadonlyArray<number>,
  position: number,
  direction: "previous" | "next",
): number | undefined => {
  const slack = 2;
  const found =
    direction === "next"
      ? offsets.findIndex((offset) => offset > position + slack)
      : offsets.findLastIndex((offset) => offset < position - slack);
  return found === -1 ? undefined : found;
};

/** The hunk each run of lines a waiting comment covers starts in, first to last. */
export const commentRuns = (
  hunks: ReadonlyArray<{ readonly lines: ReadonlyArray<NumberedLine> }>,
  marked: ReadonlySet<number>,
): ReadonlyArray<number> =>
  hunks.flatMap((hunk, at) =>
    hunk.lines.flatMap((line, index) => {
      const covered = (each: NumberedLine | undefined) =>
        each !== undefined && marked.has(each.new ?? each.old ?? 0);
      return covered(line) && !covered(hunk.lines[index - 1]) ? [at] : [];
    }),
  );

/** Where each hunk starts within the scrolling diff. */
const hunkOffsets = (scroller: HTMLElement): ReadonlyArray<number> => {
  const top = scroller.getBoundingClientRect().top - scroller.scrollTop;
  return [...scroller.querySelectorAll("[data-hunk-start]")].map(
    (marker) => marker.getBoundingClientRect().top - top,
  );
};

/**
 * On a phone, the capsule floating at the foot of the diff: the previous and next hunk, the waiting
 * comments, and whether long lines wrap. It drops away as the diff is scrolled down, to read, and
 * comes back as it's scrolled up.
 */
function HunkNavigator({
  scroller,
  comments,
  commentHunks,
  onComments,
  wrap,
  onWrap,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  comments: number;
  /** The hunks the comments' runs start in, to go to when there's no tray to open. */
  commentHunks: ReadonlyArray<number>;
  onComments: (() => void) | undefined;
  wrap: boolean;
  onWrap: () => void;
}) {
  const [hidden, setHidden] = useState(false);
  const [can, setCan] = useState({ previous: false, next: false });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let last = element.scrollTop;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = element.scrollTop;
      const atEnd = top + element.clientHeight >= element.scrollHeight - 1;
      if (atEnd || top < 40) setHidden(false);
      else if (Math.abs(top - last) > 4) setHidden(top > last);
      if (Math.abs(top - last) > 4) last = top;
      const offsets = hunkOffsets(element);
      const previous = hunkTarget(offsets, top + HUNK_MARGIN, "previous") !== undefined;
      const next = !atEnd && hunkTarget(offsets, top + HUNK_MARGIN, "next") !== undefined;
      setCan((was) => (was.previous === previous && was.next === next ? was : { previous, next }));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    update();
    element.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    return () => {
      element.removeEventListener("scroll", schedule);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller]);

  const goTo = (target: (offsets: ReadonlyArray<number>, position: number) => number | undefined) => {
    const element = scroller.current;
    if (element === null) return;
    const offsets = hunkOffsets(element);
    const index = target(offsets, element.scrollTop + HUNK_MARGIN);
    const offset = index === undefined ? undefined : offsets[index];
    if (offset === undefined) return;
    element.scrollTo({
      top: offset - HUNK_MARGIN,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };
  const nextComment = (offsets: ReadonlyArray<number>, position: number) =>
    commentHunks.find((hunk) => (offsets[hunk] ?? 0) > position + 2) ?? commentHunks[0];

  const buttonClass =
    "flex size-10 shrink-0 items-center justify-center rounded-full text-fg-secondary outline-none transition-colors select-none active:bg-surface-active focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-40";
  return (
    <div
      data-hunk-navigator=""
      className={`absolute bottom-[max(env(safe-area-inset-bottom),0.75rem)] left-1/2 z-10 flex h-11 -translate-x-1/2 items-center rounded-full bg-surface-overlay px-0.5 font-sans text-[13px] shadow-overlay backdrop-blur-2xl transition-[translate,opacity] duration-200 ease-out-soft ${
        hidden
          ? "pointer-events-none translate-y-[calc(100%+1rem)] opacity-0 motion-reduce:translate-y-0"
          : ""
      }`}
    >
      <button
        type="button"
        aria-label="Previous change"
        disabled={!can.previous}
        onClick={() => goTo((offsets, position) => hunkTarget(offsets, position, "previous"))}
        className={buttonClass}
      >
        <ArrowUp size={16} strokeWidth={2} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Next change"
        disabled={!can.next}
        onClick={() => goTo((offsets, position) => hunkTarget(offsets, position, "next"))}
        className={buttonClass}
      >
        <ArrowDown size={16} strokeWidth={2} aria-hidden />
      </button>
      <span aria-hidden="true" className="mx-1 h-5 w-px bg-line-subtle" />
      {comments > 0 ? (
        <>
          <button
            type="button"
            aria-label="Comments"
            onClick={onComments ?? (() => goTo(nextComment))}
            className={`${buttonClass} w-auto gap-1.5 px-3 tabular-nums`}
          >
            <MessageSquare size={15} strokeWidth={1.75} aria-hidden />
            {comments}
          </button>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-line-subtle" />
        </>
      ) : null}
      <button
        type="button"
        aria-label="Wrap lines"
        aria-pressed={wrap}
        onClick={onWrap}
        className={`${buttonClass} ${wrap ? "text-accent-text" : ""}`}
      >
        <WrapText size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  );
}

/** Dragging a finger down the comment boxes: the line it started on, and the one it's over. */
interface GutterDrag {
  readonly onDown: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onEnd: () => void;
  /** Whether the click that ends a drag is the drag's, not a tap of its own. */
  readonly swallowClick: () => boolean;
}

/** The box beside a line that comments on it, or marks a run already picked. */
function CommentPlus({
  id,
  picked,
  onPick,
  drag,
}: {
  id: string;
  picked: boolean;
  onPick: (extend: boolean) => void;
  drag: GutterDrag;
}) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={picked ? "Commenting on this line" : "Comment on line"}
      // Shift extends the run; the browser would select text instead.
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
      onPointerDown={(event) => drag.onDown(id, event)}
      onPointerMove={drag.onMove}
      onPointerUp={drag.onEnd}
      onPointerCancel={drag.onEnd}
      onClick={(event) => {
        if (!drag.swallowClick()) onPick(event.shiftKey);
      }}
      // A finger can't hover for it, so on a touch screen it rests in sight, a little wider to hit,
      // and dragging down the boxes takes the lines it passes rather than scrolling.
      className={`grid w-5 shrink-0 cursor-default place-items-center self-stretch text-fg-tertiary outline-none select-none transition-opacity duration-100 focus-visible:opacity-100 pointer-coarse:w-8 pointer-coarse:touch-none ${
        picked ? "opacity-100" : "opacity-0 group-hover/line:opacity-100 pointer-coarse:opacity-60"
      }`}
    >
      <span className={`grid size-3.5 place-items-center rounded-[3px] ${picked ? "text-accent-text" : ""}`}>
        <Plus size={12} strokeWidth={2.25} />
      </span>
    </button>
  );
}

/** The box under a comment's run, where the remark is written; Enter adds, like the passage's does. */
function CommentBox({
  onAdd,
  onClose,
  range,
  lines,
  touch,
}: {
  onAdd: (text: string) => void;
  onClose: () => void;
  /** The lines the comment covers, as the tray will name them. */
  range: string;
  /** How many of them there are. */
  lines: number;
  /** On a touch screen, where another line's tap adds it, which the box says. */
  touch: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  useEffect(() => field.current?.focus(), []);
  return (
    <div className="flex flex-col gap-1.5 border-y border-line-subtle bg-surface-window px-2.5 py-2">
      <div className="flex items-baseline gap-2 font-mono text-meta text-fg-tertiary tabular-nums">
        <span className="min-w-0 truncate">{range}</span>
        <span className="shrink-0 font-sans">{lines === 1 ? "1 line" : `${lines} lines`}</span>
      </div>
      {touch ? (
        <p className="font-sans text-meta text-fg-tertiary">
          Tap another line to take the lines up to it. Tap the first again to start over.
        </p>
      ) : null}
      <textarea
        ref={field}
        aria-label="Comment"
        value={text}
        rows={2}
        placeholder="What about these lines?"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onAdd(text);
          }
        }}
        className="block max-h-40 min-h-12 w-full resize-none rounded-lg border border-line-subtle bg-surface-raised px-2.5 py-2 text-body outline-none [field-sizing:content] placeholder:text-fg-tertiary focus:border-line-strong"
      />
      <div className="flex items-center justify-end gap-1">
        <Button tone="quiet" size="sm" onClick={onClose} className="pointer-coarse:h-10">
          Cancel
        </Button>
        <Button
          tone="primary"
          size="sm"
          onClick={() => onAdd(text)}
          disabled={text.trim() === ""}
          className="pointer-coarse:h-10"
        >
          Add comment
        </Button>
      </div>
    </div>
  );
}

/**
 * A hunk's rows in chunks the browser lays out and paints only near the view, each with where it
 * starts. Unwrapped, as one column scrolling sideways draws them, a row is one line high, so a chunk
 * out of view takes the height it will have; a side by side diff's rows can wrap and grow once drawn.
 */
function chunksOf<Row>(rows: ReadonlyArray<Row>) {
  return Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, index) => ({
    first: index * CHUNK,
    rows: rows.slice(index * CHUNK, (index + 1) * CHUNK),
  }));
}

/** The words each changed line lost or gained against the line it replaced, by index in the hunk. */
const rangesOf = (lines: ReadonlyArray<NumberedLine>, budget: { left: number }) => {
  const pairs = replacedPairs(lines);
  const ranges = new Map<number, ReadonlyArray<Range>>();
  for (const [index, other] of pairs) {
    const line = lines[index]!;
    if (line.kind !== "removed") continue;
    // Bound the whole diff's work, not just one line. Characters upper-bound token count.
    const cost = line.text.length * lines[other]!.text.length;
    if (cost > budget.left) continue;
    budget.left -= cost;
    const words = changedWords(line.text, lines[other]!.text);
    if (words === undefined) continue;
    ranges.set(index, words.removed);
    ranges.set(other, words.added);
  }
  return ranges;
};

/**
 * The hunks numbered, the words that changed in each hunk's lines, and the two highlighting sources.
 * A hook of its own so the React Compiler keeps them from one render to the next: worked out in the
 * component, which reads them after the highlighting hooks, they were worked out again on every
 * render, word-by-word comparisons and all.
 */
function useNumbered(hunks: ReadonlyArray<DiffHunk>, path: string) {
  const numbered = numberHunks(hunks);
  const budget = { left: 2_000_000 };
  const ranges = numbered.hunks.map((hunk) => rangesOf(hunk.lines, budget));
  const oldSource = useHighlightSource(numbered.oldText, path);
  const newSource = useHighlightSource(numbered.newText, path);
  return { hunks: numbered.hunks, ranges, oldSource, newSource };
}

function useSide(
  source: HighlightSource | undefined,
  rows: ReadonlyArray<NumberedLine | undefined>,
  side: "oldIndex" | "newIndex",
  visible: boolean,
) {
  let first: number | undefined;
  let end = 0;
  for (const row of rows) {
    const index = row?.[side];
    if (index === undefined) continue;
    if (first === undefined) first = index;
    end = index + 1;
  }
  const start = first ?? 0;
  const highlighted = useHighlightRange(source, start, end, visible);
  return (line: NumberedLine | undefined) => {
    const index = line?.[side];
    return index === undefined ? undefined : highlighted?.[index - start];
  };
}

function DiffChunk({
  oldSource,
  newSource,
  oldRows,
  newRows,
  visible,
  children,
}: {
  oldSource: HighlightSource | undefined;
  newSource: HighlightSource | undefined;
  oldRows: ReadonlyArray<NumberedLine | undefined>;
  newRows: ReadonlyArray<NumberedLine | undefined>;
  visible: boolean;
  children: (
    tokensOf: (line: NumberedLine | undefined, side: "old" | "new") => Line | undefined,
  ) => ReactNode;
}) {
  const oldTokens = useSide(oldSource, oldRows, "oldIndex", visible);
  const newTokens = useSide(newSource, newRows, "newIndex", visible);
  return children((line, side) => (side === "old" ? oldTokens(line) : newTokens(line)));
}

/** One side's line: its number, its marker, and its text with the changed words picked out. */
function Cell({
  line,
  number: lineNumber,
  ranges,
  tokens,
  gutter,
  numberClass = number,
  wrap = false,
  mark,
  pick,
}: {
  line: NumberedLine | undefined;
  number: number | undefined;
  ranges: ReadonlyArray<Range>;
  tokens: Parameters<typeof pieces>[1];
  gutter: string;
  /** How the line's number is set: smaller in a phone's single gutter. */
  numberClass?: string;
  /** Long lines wrap rather than run past the side's edge, as each side of a split diff does. */
  wrap?: boolean;
  /** The box that comments on the line, before its pick on a side of a split diff. */
  mark?: ReactNode;
  /** The box that picks the line, on a side of a split diff. */
  pick?: ReactNode;
}) {
  if (line === undefined) {
    return <div className="min-w-0 flex-1 bg-surface-hover/60" aria-hidden="true" />;
  }
  return (
    <div className={`group/line flex min-w-0 flex-1 ${tint[line.kind]}`}>
      {mark}
      {pick}
      {lineNumber === undefined || line.kind === "removed" ? (
        <span style={{ width: gutter }} className={numberClass} aria-hidden="true">
          {lineNumber}
        </span>
      ) : (
        <LineNumber line={lineNumber} style={{ width: gutter }} className={numberClass} />
      )}
      <span className={`w-4 shrink-0 select-none ${markerTint[line.kind]}`} aria-hidden="true">
        {marker[line.kind]}
      </span>
      {line.kind === "context" ? null : (
        <span className="sr-only">{line.kind === "removed" ? "Removed: " : "Added: "}</span>
      )}
      <span className={`min-w-0 pr-4 ${wrap ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre"}`}>
        {line.text === ""
          ? " "
          : pieces(line.text, tokens, ranges).map((piece, index) => (
              <Run key={index} piece={piece} mark={wordMark[line.kind]} />
            ))}
      </span>
    </div>
  );
}

/**
 * A file's changes against the last commit: unified (one column, as git prints it) or split (the
 * old file beside the new), highlighted for the file's language, the words that changed within a
 * line picked out, and the unchanged stretches between changes folded to a line that shows the whole
 * file when pressed.
 */
export function DiffView({
  hunks,
  path,
  layout: chosen,
  onExpand,
  scroll = true,
  after,
  picking,
  commenting,
}: {
  hunks: ReadonlyArray<DiffHunk>;
  path: string;
  layout: DiffLayout;
  /** Shows every unchanged line; absent once they all show. */
  onExpand: (() => void) | undefined;
  /**
   * The diff scrolls itself, filling its parent. Without, its lines wrap and the page it's on
   * scrolls, as a pull request's files do one after another.
   */
  scroll?: boolean;
  /** What shows across the diff under a line: the review threads on it. */
  after?: ((line: NumberedLine) => ReactNode) | undefined;
  /** Its changed lines can be picked, and its hunks acted on. */
  picking?: DiffPicking | undefined;
  /** A run of its lines is being commented on, from the + that hovers over each one. */
  commenting?: DiffCommenting | undefined;
}) {
  // Two columns won't fit a phone, and the switch for them is hidden there, so a layout saved on a
  // wider window stays that window's: the phone shows the one column.
  const compact = useCompact();
  const layout: DiffLayout = compact ? "unified" : chosen;
  // A finger has no Shift to extend a run with, so while one is open its next tap extends it.
  const touch = useCoarsePointer();
  // A phone's screen is too narrow to scroll a line sideways for: there long lines wrap unless the
  // user turns that off.
  const [wrapChosen, setWrapChosen] = useState<boolean>();
  const wrap = !scroll || (compact && (wrapChosen ?? true));
  /** The phone's diff: one gutter, its own scrolling, and the hunk navigator over it. */
  const navigable = compact && scroll;
  const scroller = useRef<HTMLDivElement>(null);
  /** The box for a hunk's line, a spacer for an unchanged one; nothing while lines can't be picked. */
  const pickOf = (hunk: number, index: number, line: NumberedLine) =>
    picking === undefined ? undefined : line.kind === "context" ? (
      <NoPick />
    ) : (
      <Pick picked={picking.picked(hunk, index)} onPick={(extend) => picking.onPick(hunk, index, extend)} />
    );
  const edgeOf = (hunk: number, index: number, line: NumberedLine) =>
    picking !== undefined && line.kind !== "context" && picking.picked(hunk, index) ? pickedEdge : "";
  // The run of lines a comment is being written on, held to the diff it was picked on: one that
  // reads differently again isn't it any more.
  const [heldHunks, setHeldHunks] = useState(hunks);
  const [run, setRun] = useState<{ readonly ids: ReadonlySet<string>; readonly anchor: string }>();
  if (heldHunks !== hunks || (commenting === undefined && run !== undefined)) {
    setHeldHunks(hunks);
    setRun(undefined);
  }
  const numbered = useNumbered(hunks, path);
  const { ranges, oldSource, newSource } = numbered;

  /** The run's lines, in the order the diff shows them, as the comment will carry them. */
  const markedLines = (ids: ReadonlySet<string>) =>
    [...ids].toSorted(orderedId).flatMap((id) => {
      const [hunk, index] = runAt(id);
      const line = numbered.hunks[hunk]?.lines[index];
      if (line === undefined) return [];
      return [
        {
          marker:
            line.kind === "added"
              ? ("+" as const)
              : line.kind === "removed"
                ? ("-" as const)
                : (" " as const),
          text: line.text,
          number: line.new ?? line.old ?? 0,
        },
      ];
    });
  const pickedLines = run === undefined ? [] : markedLines(run.ids);
  const runFirst = pickedLines[0]?.number ?? 0;
  const runEnd = pickedLines.at(-1)?.number ?? 0;
  const runRange =
    pickedLines.length === 0
      ? ""
      : `${path}:${lineRange(Math.min(runFirst, runEnd), Math.max(runFirst, runEnd))}`;

  const pickRun = (hunk: number, index: number, extend: boolean) => {
    if (commenting === undefined) return;
    const id = runId(hunk, index);
    if ((extend || touch) && run !== undefined) {
      // The line the run started on takes it back to that line alone.
      const ids = id === run.anchor ? new Set([id]) : new Set(run.ids);
      for (const each of linesBetween(hunks, run.anchor, id)) ids.add(each);
      setRun({ ids, anchor: run.anchor });
    } else {
      setRun({ ids: new Set([id]), anchor: id });
    }
  };
  // A finger dragged down the comment boxes takes every line from the one it started on to the one
  // it's over, with a tick on a phone that can give one at each new line.
  const dragging = useRef<{ readonly start: string; last: string; moved: boolean }>(undefined);
  const dragged = useRef(false);
  const drag: GutterDrag = {
    onDown: (id, event) => {
      dragged.current = false;
      if (commenting === undefined || event.pointerType === "mouse") return;
      dragging.current = { start: id, last: id, moved: false };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onMove: (event) => {
      const current = dragging.current;
      if (current === undefined) return;
      const over = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-run-id]")?.dataset["runId"];
      if (over === undefined || over === current.last) return;
      current.last = over;
      current.moved = true;
      setRun({ ids: new Set(linesBetween(hunks, current.start, over)), anchor: current.start });
      navigator.vibrate?.(5);
    },
    onEnd: () => {
      if (dragging.current?.moved) dragged.current = true;
      dragging.current = undefined;
    },
    swallowClick: () => {
      const swallow = dragged.current;
      dragged.current = false;
      return swallow;
    },
  };
  const plusOf = (hunk: number, index: number) =>
    commenting === undefined ? undefined : (
      <CommentPlus
        id={runId(hunk, index)}
        picked={run !== undefined && run.ids.has(runId(hunk, index))}
        onPick={(extend) => pickRun(hunk, index, extend)}
        drag={drag}
      />
    );
  /** A line a waiting comment covers, marked down its edge at half the pick's strength. */
  const markedEdge = "shadow-[inset_2px_0_0_color-mix(in_srgb,var(--color-accent)_45%,transparent)]";
  const markOf = (line: NumberedLine) =>
    commenting !== undefined && commenting.marked.has(line.new ?? line.old ?? 0) ? markedEdge : "";
  /** The comment box under the run's last line; nothing while there's no run. */
  const boxOf = (hunk: number, index: number) =>
    run === undefined || runAfter === undefined || runAfter !== runId(hunk, index) ? null : (
      /** As wide as the visible view and pinned left, so sideways-scrolling never carries it away. */
      <div className="sticky left-0" style={{ width: "100cqw" }}>
        <CommentBox
          range={runRange}
          lines={pickedLines.length}
          touch={touch}
          onAdd={(text) => {
            if (commenting === undefined || text.trim() === "" || pickedLines.length === 0) return;
            commenting.onAdd({
              quote: pickedLines.map((line) => `${line.marker} ${line.text}`).join("\n"),
              file: {
                path,
                start: Math.min(runFirst, runEnd),
                end: Math.max(runFirst, runEnd),
                lines: pickedLines,
              },
              text: text.trim(),
            });
            setRun(undefined);
          }}
          onClose={() => setRun(undefined)}
        />
      </div>
    );
  /** The run's last line, where the comment box hangs under. */
  const runAfter = run === undefined ? undefined : [...run.ids].toSorted(orderedId).at(-1);
  // Commenting elsewhere puts the run away, as picking a passage then clicking apart does.
  useEffect(() => {
    if (run === undefined) return;
    const away = (event: PointerEvent) => {
      if (root.current === null || root.current.contains(event.target instanceof Node ? event.target : null))
        return;
      setRun(undefined);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [run]);
  const root = useRef<HTMLDivElement>(null);

  const last = hunks.at(-1);
  const widest = last === undefined ? 1 : Math.max(last.oldStart, last.newStart) + last.lines.length;
  const gutter = navigable
    ? `max(2.25rem, calc(${String(widest).length}ch + 0.5rem))`
    : `calc(${String(widest).length}ch + 1rem)`;
  const numberClass = navigable
    ? "shrink-0 px-1 text-right text-[11px] text-fg-tertiary tabular-nums select-none"
    : number;
  const runs = navigable && commenting !== undefined ? commentRuns(numbered.hunks, commenting.marked) : [];

  const diff = (
    <div
      ref={scroller}
      className={`font-mono select-text [container-type:inline-size] ${navigable ? "text-[12px] leading-[1.55]" : "text-meta leading-[1.6]"} ${scroll ? `scroll-thin h-full overflow-auto ${navigable ? "pb-16" : "pb-3"}` : ""}`}
    >
      <div className={layout === "split" || wrap ? "min-w-full" : "w-max min-w-full"}>
        {numbered.hunks.map((hunk, hunkIndex) => {
          const changed = ranges[hunkIndex]!;
          const indexOf = new Map(hunk.lines.map((line, index) => [line, index]));
          const actions = picking?.hunkActions(hunkIndex);
          return (
            <Fragment key={hunkIndex}>
              <div data-hunk-start="" aria-hidden="true" />
              {actions !== undefined && actions !== null ? (
                <Gap lines={hunk.gapBefore} onExpand={onExpand}>
                  {actions}
                </Gap>
              ) : hunk.gapBefore > 0 ? (
                <Gap lines={hunk.gapBefore} onExpand={onExpand} />
              ) : hunkIndex === 0 && scroll ? (
                <div className="h-3" />
              ) : null}
              {layout === "unified"
                ? chunksOf(hunk.lines).map(({ first, rows }) => (
                    <VisibleChunk key={first} height={rows.length * LINE_HEIGHT}>
                      {(visible) => (
                        <DiffChunk
                          oldSource={oldSource}
                          newSource={newSource}
                          oldRows={rows.filter((line) => line.kind === "removed")}
                          newRows={rows}
                          visible={visible}
                        >
                          {(tokensOf) =>
                            rows.map((line, offset) => {
                              const index = first + offset;
                              return (
                                <Fragment key={index}>
                                  <div
                                    data-run-id={runId(hunkIndex, index)}
                                    className={`group/line flex ${tint[line.kind]} ${edgeOf(hunkIndex, index, line)} ${markOf(line)}`}
                                  >
                                    {plusOf(hunkIndex, index)}
                                    {pickOf(hunkIndex, index, line)}
                                    {/* The phone's one gutter shows the new number, and the old one only on a removed line. */}
                                    {navigable ? null : (
                                      <span style={{ width: gutter }} className={number} aria-hidden="true">
                                        {line.old}
                                      </span>
                                    )}
                                    <Cell
                                      line={line}
                                      number={navigable && line.kind === "removed" ? line.old : line.new}
                                      ranges={changed.get(index) ?? []}
                                      tokens={tokensOf(line, line.kind === "removed" ? "old" : "new")}
                                      gutter={gutter}
                                      numberClass={numberClass}
                                      wrap={wrap}
                                    />
                                  </div>
                                  {after?.(line)}
                                  {commenting?.under?.(line)}
                                  {boxOf(hunkIndex, index)}
                                </Fragment>
                              );
                            })
                          }
                        </DiffChunk>
                      )}
                    </VisibleChunk>
                  ))
                : chunksOf(splitRows(hunk.lines)).map(({ first, rows }) => (
                    <VisibleChunk key={first} height={rows.length * LINE_HEIGHT}>
                      {(visible) => (
                        <DiffChunk
                          oldSource={oldSource}
                          newSource={newSource}
                          oldRows={rows.map((row) => row.left)}
                          newRows={rows.map((row) => row.right)}
                          visible={visible}
                        >
                          {(tokensOf) =>
                            rows.map((row, offset) => (
                              <Fragment key={first + offset}>
                                <div className="grid grid-cols-2 divide-x divide-line-subtle">
                                  <div
                                    data-run-id={
                                      row.left ? runId(hunkIndex, indexOf.get(row.left)!) : undefined
                                    }
                                    className={`flex min-w-0 ${row.left ? `${edgeOf(hunkIndex, indexOf.get(row.left)!, row.left)} ${markOf(row.left)}` : ""}`}
                                  >
                                    <Cell
                                      line={row.left}
                                      number={row.left?.old}
                                      ranges={row.left ? (changed.get(indexOf.get(row.left)!) ?? []) : []}
                                      tokens={tokensOf(row.left, "old")}
                                      gutter={gutter}
                                      wrap
                                      mark={row.left ? plusOf(hunkIndex, indexOf.get(row.left)!) : undefined}
                                      pick={
                                        row.left
                                          ? pickOf(hunkIndex, indexOf.get(row.left)!, row.left)
                                          : undefined
                                      }
                                    />
                                  </div>
                                  <div
                                    data-run-id={
                                      row.right && row.right.kind !== "context"
                                        ? runId(hunkIndex, indexOf.get(row.right)!)
                                        : undefined
                                    }
                                    className={`flex min-w-0 ${row.right && row.right.kind !== "context" ? `${edgeOf(hunkIndex, indexOf.get(row.right)!, row.right)} ${markOf(row.right)}` : ""}`}
                                  >
                                    <Cell
                                      wrap
                                      line={row.right}
                                      number={row.right?.new}
                                      ranges={
                                        row.right && row.right.kind !== "context"
                                          ? (changed.get(indexOf.get(row.right)!) ?? [])
                                          : []
                                      }
                                      tokens={tokensOf(row.right, "new")}
                                      gutter={gutter}
                                      mark={
                                        row.right && row.right.kind !== "context"
                                          ? plusOf(hunkIndex, indexOf.get(row.right)!)
                                          : undefined
                                      }
                                      pick={
                                        row.right
                                          ? pickOf(hunkIndex, indexOf.get(row.right)!, row.right)
                                          : undefined
                                      }
                                    />
                                  </div>
                                </div>
                                {row.left ? after?.(row.left) : null}
                                {row.right && row.right !== row.left ? after?.(row.right) : null}
                                {row.left ? commenting?.under?.(row.left) : null}
                                {row.right && row.right !== row.left ? commenting?.under?.(row.right) : null}
                                {row.left ? boxOf(hunkIndex, indexOf.get(row.left)!) : null}
                                {row.right && row.right !== row.left
                                  ? boxOf(hunkIndex, indexOf.get(row.right)!)
                                  : null}
                              </Fragment>
                            ))
                          }
                        </DiffChunk>
                      )}
                    </VisibleChunk>
                  ))}
            </Fragment>
          );
        })}
      </div>
    </div>
  );

  return (
    <div ref={root} className={navigable ? "relative h-full min-h-0" : scroll ? "h-full" : undefined}>
      {diff}
      {navigable ? (
        <HunkNavigator
          scroller={scroller}
          comments={commenting?.tray?.count ?? runs.length}
          commentHunks={runs}
          onComments={commenting?.tray?.open}
          wrap={wrap}
          onWrap={() => setWrapChosen(!wrap)}
        />
      ) : null}
    </div>
  );
}
