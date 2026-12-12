import { Button } from "@base-ui/react/button";
import { Input } from "@base-ui/react/input";
import { artifactBlocks, artifactId } from "@cerium/artifacts";
import type { ArtifactRevealTarget } from "../artifacts/model.ts";
import type { AgentEvent, AgentId } from "@cerium/protocol";
import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { readCloudSearchHistory, readSearchHistory } from "../../backend/atoms.ts";
import type { ThreadHistory } from "../../backend/threadLog.ts";
import { useKeptHidden } from "../../components/KeptViews.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { usePresence, useRetained } from "../../lib/motion.ts";
import {
  findJumpAtom,
  findRanges,
  FIND_EVENT,
  jumpCandidates,
  markFor,
  matchedWords,
  rangeOf,
  ringMessage,
  showRange,
  wordRanges,
} from "./find.ts";
import { HISTORY_EVENT, type HistoryTarget } from "./HistoryWindow.tsx";
import type { LiveTextStore } from "./liveText.ts";
import type { TranscriptBlock } from "./model.ts";
import {
  messagesFromHistory,
  modelMatches,
  searchMessages,
  type ModelMatch,
  type SearchMessage,
} from "./searchModel.ts";
import { useLatestCallback } from "../../lib/useLatestCallback.ts";

const RESCAN_MS = 200;
const INDEX_KEEP_MS = 60_000;
const iconButton =
  "grid size-7 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:pointer-events-none disabled:opacity-40";
interface Pending {
  readonly message: SearchMessage;
  readonly ordinal: number;
  readonly query: string;
  readonly words?: ReadonlyArray<string>;
  readonly jump?: boolean;
  /** An artifact reveal's signal: find only mounts its message; the reveal itself centres and rings it. */
  readonly artifactSignal?: AbortSignal | undefined;
}

interface TranscriptFindProps {
  readonly scope: RefObject<HTMLDivElement | null>;
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly threadId: string | undefined;
  readonly agentId?: AgentId | undefined;
  readonly cloudKey?: string | undefined;
  readonly focused: boolean;
  readonly blocks: ReadonlyArray<TranscriptBlock>;
  readonly live?: ReadonlyMap<string, AgentEvent> | undefined;
  readonly liveStore?: LiveTextStore | undefined;
  readonly history?: ThreadHistory | undefined;
}

/** Lightweight shell that mounts the active search controller only when find, a jump, or an artifact reveal activates. */
export function TranscriptFind(props: TranscriptFindProps) {
  const { scope, threadId, focused } = props;
  const [activated, setActivated] = useState(false);
  const [initialOpen, setInitialOpen] = useState(0);
  const [initialArtifact, setInitialArtifact] = useState<{
    readonly id: string;
    readonly signal: AbortSignal;
  }>();
  const jump = useAtomValue(findJumpAtom);
  const hasJump = jump !== undefined && jump.threadId === threadId;
  if (hasJump && !activated) setActivated(true);

  useEffect(() => {
    if (!focused || activated) return;
    const listener = () => {
      setInitialOpen((value) => value + 1);
      setActivated(true);
    };
    window.addEventListener(FIND_EVENT, listener);
    return () => window.removeEventListener(FIND_EVENT, listener);
  }, [focused, activated]);

  useLayoutEffect(() => {
    if (activated) return;
    const requested = (event: Event) => {
      const detail = (event as CustomEvent<ArtifactRevealTarget>).detail;
      if (detail?.scope !== scope.current || detail.signal.aborted) return;
      if (detail.scope.closest("[inert]") !== null || !detail.scope.checkVisibility()) return;
      setInitialArtifact({ id: detail.artifact, signal: detail.signal });
      setActivated(true);
    };
    window.addEventListener(HISTORY_EVENT, requested);
    return () => window.removeEventListener(HISTORY_EVENT, requested);
  }, [scope, activated]);

  if (!activated) return null;
  return <TranscriptFindActive {...props} initialOpen={initialOpen > 0} initialArtifact={initialArtifact} />;
}

/** Search the message model; only the bounded window containing a chosen match is mounted. */
function TranscriptFindActive({
  scope,
  viewport,
  threadId,
  agentId,
  cloudKey,
  focused,
  blocks,
  live,
  liveStore,
  history,
  initialOpen,
  initialArtifact,
}: TranscriptFindProps & {
  readonly initialOpen: boolean;
  readonly initialArtifact: { readonly id: string; readonly signal: AbortSignal } | undefined;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const [asked, setAsked] = useState(initialOpen ? 1 : 0);
  const [index, setIndex] = useState<ReadonlyArray<SearchMessage>>([]);
  const [readState, setReadState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [pending, setPending] = useState<Pending>();
  const [artifact, setArtifact] = useState<
    | {
        readonly id: string;
        readonly signal: AbortSignal;
      }
    | undefined
  >(initialArtifact);
  const [revision, setRevision] = useState(0);
  const [overlay, setOverlay] = useState<ReadonlyMap<string, string>>(new Map());
  const bar = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const phase = usePresence(open, bar);
  const returnTo = useRef<HTMLElement | null>(
    initialOpen && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const reading = useRef(false);
  const hidden = useKeptHidden();
  const jump = useAtomValue(findJumpAtom);
  const takeJump = useAtomSet(findJumpAtom);
  const registry = useContext(RegistryContext);
  const historyAtom = cloudKey
    ? readCloudSearchHistory(cloudKey)
    : readSearchHistory(JSON.stringify([threadId, agentId, null]));
  const read = useAtomSet(historyAtom, { mode: "promise" });

  const active =
    open ||
    pending !== undefined ||
    (jump !== undefined && jump.threadId === threadId) ||
    artifact !== undefined;
  // Rebuilt only when the thread's messages, the index or a streamed reply change, never per keystroke.
  const { messages, all } = useMemo(() => {
    const merged = new Map((active ? index : []).map((message) => [message.id, message]));
    for (const message of active ? searchMessages(blocks) : []) {
      const previous = merged.get(message.id);
      merged.set(
        message.id,
        previous?.text === message.text
          ? previous
          : { ...message, ...(previous?.cursor ? { cursor: previous.cursor } : {}) },
      );
    }
    for (const [id, text] of overlay) {
      const previous = merged.get(id);
      if (previous) merged.set(id, { ...previous, text });
    }
    return { messages: merged, all: [...merged.values()] };
  }, [active, index, blocks, overlay]);
  const matches = useMemo(() => modelMatches(all, query), [all, query]);
  const at = Math.max(0, Math.min(current, matches.length - 1));

  const ensureIndex = useEffectEvent((retry = false) => {
    if (
      reading.current ||
      readState === "ready" ||
      (readState === "error" && !retry) ||
      (agentId === undefined && cloudKey === undefined)
    )
      return;
    reading.current = true;
    setReadState("loading");
    void read(undefined)
      .then(
        (events) => {
          setIndex(
            messagesFromHistory(
              agentId === undefined ? events : events.filter((event) => event.agentId === agentId),
            ),
          );
          setReadState("ready");
        },
        () => setReadState("error"),
      )
      .finally(() => {
        reading.current = false;
        // The atom keeps every event it read; the index above is all find needs.
        registry.set(historyAtom, Atom.Reset);
      });
  });
  // The index is every message of the thread: once find is closed and nothing waits on a jump, drop it
  // after a while (a reopening soon after keeps it) and read it again on the next find.
  useEffect(() => {
    if (active || readState === "idle") return;
    const timer = window.setTimeout(() => {
      setIndex([]);
      setReadState("idle");
    }, INDEX_KEEP_MS);
    return () => window.clearTimeout(timer);
  }, [active, readState]);
  const navigate = useLatestCallback((target: Pending) =>
    setPending((current) =>
      current?.message.id === target.message.id &&
      current.message.cursor === target.message.cursor &&
      current.query === target.query &&
      current.ordinal === target.ordinal &&
      current.jump === target.jump &&
      current.artifactSignal === target.artifactSignal &&
      (current.words?.join("\u0000") ?? "") === (target.words?.join("\u0000") ?? "")
        ? current
        : target,
    ),
  );
  // The window hears a navigation once the readers have committed, and again when a page it paged
  // in may have brought the target into the model — never from locate itself, and never twice for
  // the same target at the same page.
  const lastReveal = useRef<{
    readonly id: string;
    readonly query: string;
    readonly ordinal: number;
    readonly jump: boolean | undefined;
    readonly signal: AbortSignal | undefined;
    readonly revision: number | undefined;
    readonly view: HTMLDivElement;
  }>(undefined);
  useEffect(() => {
    if (!pending || hidden) {
      // Once nothing waits, a future navigation to the same place is intentional again.
      if (pending === undefined) lastReveal.current = undefined;
      return;
    }
    const view = viewport.current;
    if (!view) return;
    const revision = history?.pageRevision;
    const last = lastReveal.current;
    if (
      last !== undefined &&
      last.id === pending.message.id &&
      last.query === pending.query &&
      last.ordinal === pending.ordinal &&
      last.jump === pending.jump &&
      last.signal === pending.artifactSignal &&
      last.revision === revision &&
      last.view === view
    )
      return;
    lastReveal.current = {
      id: pending.message.id,
      query: pending.query,
      ordinal: pending.ordinal,
      jump: pending.jump,
      signal: pending.artifactSignal,
      revision,
      view,
    };
    window.dispatchEvent(
      new CustomEvent<HistoryTarget>(HISTORY_EVENT, {
        detail: { id: pending.message.id, viewport: view, signal: pending.artifactSignal },
      }),
    );
  }, [pending, history?.pageRevision, hidden, viewport]);
  // A jump can precede the first page, or survive a restarted runtime. Use the current reader's
  // callback once it arrives instead of leaving the request attached to a disposed subscription.
  const loadThrough = history?.loadThrough;
  useEffect(() => {
    if (pending?.message.cursor) loadThrough?.(pending.message.cursor);
  }, [pending, loadThrough]);
  const go = (match: ModelMatch | undefined) => {
    if (match) navigate({ ...match, query });
  };

  useEffect(() => {
    if (initialOpen) ensureIndex(true);
  }, [initialOpen]);

  const askFind = useEffectEvent(() => {
    if (!open) {
      const active = document.activeElement;
      returnTo.current = active instanceof HTMLElement ? active : null;
      setOpen(true);
    }
    ensureIndex(true);
    setAsked((value) => value + 1);
    go(matches[at]);
  });
  useEffect(() => {
    if (!focused) return;
    const listener = () => askFind();
    window.addEventListener(FIND_EVENT, listener);
    return () => window.removeEventListener(FIND_EVENT, listener);
  }, [focused]);
  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
  }, [open, asked]);

  // Locate only after model / DOM changes. A deep jump pages through a contiguous suffix; it never
  // forces all of those messages into the DOM or polls the entire thread every animation frame.
  // Returning early leaves the target waiting; the driver below re-asks on the mutations and
  // transitions that could change that, never on a frame loop.
  const locate = useEffectEvent(() => {
    if (!pending || hidden) return;
    const column = scope.current;
    if (!column) return;
    if (pending.artifactSignal?.aborted) {
      setPending(undefined);
      return;
    }
    const message = column.querySelector<HTMLElement>('[data-find="' + CSS.escape(pending.message.id) + '"]');
    if (!message) return;
    // An artifact's own reveal centres and rings it; find's part ends once its message has mounted.
    if (pending.artifactSignal !== undefined) {
      setPending(undefined);
      setRevision((value) => value + 1);
      return;
    }
    const ranges = wordRanges(message, pending.words ?? [pending.query]);
    let range = ranges[pending.ordinal] ?? ranges[0] ?? rangeOf(message);
    if (range.getBoundingClientRect().height === 0) range = rangeOf(message);
    const rect = range.getBoundingClientRect();
    const view = viewport.current;
    if (!view) return;
    const fits = (bounds: DOMRect) =>
      rect.height > bounds.height
        ? rect.bottom > bounds.top && rect.top < bounds.bottom
        : rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    let visible = fits(view.getBoundingClientRect());
    let clip: HTMLElement | undefined;
    for (let parent = message.parentElement; parent && parent !== view; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowY;
      if ((overflow === "hidden" || overflow === "clip") && !fits(parent.getBoundingClientRect())) {
        visible = false;
        clip = parent;
        break;
      }
    }
    if (!visible) {
      // A disclosure can contain the node while its clip is still opening: wait for its transition
      // or its attributes, which the driver hears. Anything else is one scroll away.
      if (clip !== undefined) return;
      showRange(range, false);
    }
    if (pending.jump) {
      ringMessage(message);
      if (ranges.length) markFor("find-jump", ranges);
      takeJump(undefined);
    }
    setPending(undefined);
    setRevision((value) => value + 1);
  });
  useEffect(() => {
    if (!pending || hidden) return;
    const column = scope.current;
    if (!column) return;
    // An artifact reveal that stopped waiting takes its navigation down with it.
    const signal = pending.artifactSignal;
    const drop = () =>
      setPending((current) =>
        current?.artifactSignal !== undefined && current.artifactSignal === signal ? undefined : current,
      );
    if (signal?.aborted) {
      drop();
      return;
    }
    signal?.addEventListener("abort", drop);
    let frame = 0;
    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        locate();
      });
    };
    schedule();
    // Mounting the windowed rows, opening a disclosure, streaming text in: each re-asks once.
    const observer = new MutationObserver(schedule);
    observer.observe(column, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "hidden",
        "open",
        "data-open",
        "data-panel-open",
        "data-starting-style",
        "data-ending-style",
        "class",
        "style",
      ],
    });
    // A clip opening over the target measures wrong until its transition settles.
    const settled = (event: TransitionEvent) => {
      const node = event.target;
      if (!(node instanceof Element)) return;
      const message = column.querySelector('[data-find="' + CSS.escape(pending.message.id) + '"]');
      if (message !== null && node.contains(message)) schedule();
    };
    column.addEventListener("transitionend", settled);
    column.addEventListener("transitioncancel", settled);
    return () => {
      signal?.removeEventListener("abort", drop);
      observer.disconnect();
      cancelAnimationFrame(frame);
      column.removeEventListener("transitionend", settled);
      column.removeEventListener("transitioncancel", settled);
    };
  }, [pending, blocks, history?.pageRevision, hidden, viewport, scope]);

  const rescan = useEffectEvent(() => {
    const text = new Map<string, string>();
    for (const [id, event] of liveStore?.current() ?? live ?? []) {
      const payload = event.payload;
      if (payload._tag === "MessageDelta") text.set(id, payload.text);
    }
    setOverlay(text);
    setRevision((value) => value + 1);
  });
  useEffect(() => {
    const column = scope.current;
    if (!column || (!open && !pending)) return;
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => rescan(), RESCAN_MS);
    });
    observer.observe(column, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [open, pending, scope]);

  const followMatch = useEffectEvent(() => go(matches[at]));
  useEffect(() => {
    if (!open || query === "") return;
    const frame = requestAnimationFrame(() => followMatch());
    return () => cancelAnimationFrame(frame);
  }, [query, readState, open]);
  useEffect(() => {
    if (!open || !scope.current) return;
    const ranges = findRanges(scope.current, query);
    CSS.highlights.set("find", new Highlight(...ranges));
    const match = matches[at];
    const message =
      match && scope.current.querySelector('[data-find="' + CSS.escape(match.message.id) + '"]');
    const active = message && wordRanges(message, [query])[match.ordinal];
    if (active) CSS.highlights.set("find-current", new Highlight(active));
    else CSS.highlights.delete("find-current");
    return () => {
      CSS.highlights.delete("find");
      CSS.highlights.delete("find-current");
    };
  }, [open, query, current, revision, blocks, index, scope, at, matches]);

  const paletteJump = useEffectEvent(() => {
    if (hidden || !jump || jump.threadId !== threadId) return;
    ensureIndex();
    const id = jumpCandidates(all, jump.passage)[0];
    const message = id === undefined ? undefined : messages.get(id);
    if (message) navigate({ message, ordinal: 0, query: "", words: matchedWords(jump.passage), jump: true });
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => paletteJump());
    return () => cancelAnimationFrame(frame);
  }, [jump, threadId, hidden, readState]);

  const artifactJump = useEffectEvent(() => {
    if (!artifact || hidden) return;
    if (artifact.signal.aborted) {
      setArtifact(undefined);
      return;
    }
    ensureIndex();
    const message = all.findLast((message) =>
      artifactBlocks(message.text).some((code) => artifactId(code) === artifact.id),
    );
    if (message) {
      navigate({ message, ordinal: 0, query: "", artifactSignal: artifact.signal });
      setArtifact(undefined);
    }
  });
  // Listening in a layout effect: the caller's mutation observer fires after this commit, so the
  // request it dispatches always finds this listener in place.
  useLayoutEffect(() => {
    const requested = (event: Event) => {
      const detail = (event as CustomEvent<ArtifactRevealTarget>).detail;
      // Only the column the reveal named answers it: a split showing another thread must not
      // mount or scroll for it.
      if (detail?.scope !== scope.current || detail.signal.aborted) return;
      if (detail.scope.closest("[inert]") !== null || !detail.scope.checkVisibility()) return;
      setArtifact({ id: detail.artifact, signal: detail.signal });
    };
    window.addEventListener(HISTORY_EVENT, requested);
    return () => window.removeEventListener(HISTORY_EVENT, requested);
  }, [scope]);
  useEffect(() => {
    if (!artifact || hidden) return;
    const signal = artifact.signal;
    // The pending a navigation already made is the locating effect's own concern, not this one's.
    const drop = () => setArtifact(undefined);
    if (signal.aborted) {
      drop();
      return;
    }
    signal.addEventListener("abort", drop);
    const frame = requestAnimationFrame(() => artifactJump());
    return () => {
      signal.removeEventListener("abort", drop);
      cancelAnimationFrame(frame);
    };
  }, [artifact, readState, hidden, blocks, history?.pageRevision]);

  const close = () => {
    setOpen(false);
    setPending(undefined);
    const back = returnTo.current;
    returnTo.current = null;
    if (back?.isConnected) back.focus();
  };
  const step = (by: number) => {
    if (!matches.length) return;
    const next = (at + by + matches.length) % matches.length;
    setCurrent(next);
    go(matches[next]);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      step(event.shiftKey || event.key === "ArrowUp" ? -1 : 1);
    }
  };
  const count =
    query === ""
      ? ""
      : readState === "loading"
        ? "Searching…"
        : matches.length === 0
          ? "No matches"
          : at + 1 + " / " + matches.length;
  // Keep the match controls steady while the closed bar fades out.
  const status = useRetained(count + (pending ? " · Loading match…" : ""), open);
  const hasMatches = useRetained(matches.length > 0, open);
  if (phase === "gone") return null;
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <search
      ref={bar}
      data-phase={phase}
      inert={!open}
      aria-label="Find in thread"
      onKeyDown={onKeyDown}
      className="input-popup absolute top-3 right-3 z-20 flex h-9 items-center gap-0.5 rounded-xl border border-line-subtle bg-surface-overlay pr-1 pl-2.5 text-body text-fg-primary shadow-overlay backdrop-blur-lg [--input-popup-shift:-3px]"
    >
      <Input
        ref={input}
        value={query}
        onChange={(event) => {
          // A navigation the new text didn't ask for is stale — a jump's or an artifact's keeps
          // its own course; deleting back to empty cancels an ordinary one too.
          setPending((target) => (target?.jump || target?.artifactSignal !== undefined ? target : undefined));
          setQuery(event.target.value);
          setCurrent(0);
        }}
        placeholder="Find in thread"
        aria-label="Find in thread"
        className="w-40 min-w-0 bg-transparent outline-none placeholder:text-fg-tertiary max-md:text-[16px]"
      />
      <output
        aria-live="polite"
        title={
          readState === "error" ? "Older messages couldn't be searched. Close find and try again." : undefined
        }
        className="shrink-0 px-1.5 text-meta text-fg-tertiary tabular-nums"
      >
        {status}
      </output>
      <Tooltip label="Previous match" shortcut="Shift Enter">
        <Button
          aria-label="Previous match"
          disabled={!hasMatches}
          onClick={() => step(-1)}
          className={iconButton}
        >
          <ChevronUp size={15} strokeWidth={1.75} />
        </Button>
      </Tooltip>
      <Tooltip label="Next match" shortcut="Enter">
        <Button aria-label="Next match" disabled={!hasMatches} onClick={() => step(1)} className={iconButton}>
          <ChevronDown size={15} strokeWidth={1.75} />
        </Button>
      </Tooltip>
      <Tooltip label="Close" shortcut="Esc">
        <Button aria-label="Close find" onClick={close} className={iconButton}>
          <X size={14} strokeWidth={1.75} />
        </Button>
      </Tooltip>
    </search>
  );
}
