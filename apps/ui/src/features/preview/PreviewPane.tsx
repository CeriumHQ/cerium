import { Button } from "@base-ui/react/button";
import { ArrowLeft, ArrowRight, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { PreviewBounds, PreviewBridge } from "../../backend/shell.ts";
import { IconButton } from "../../components/ui/IconButton.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { viewportWidths, type PreviewViewport as Viewport } from "@cerium/browser/inspector";
import { PreviewNotice, PreviewTools } from "./PreviewTools.tsx";
import { previewBridge, previewStates, shortUrl, subscribePreviews } from "./model.ts";

/** How far in from the pane's edges the page sits. */
const INSET = 6;
/** How long a still stays under the page once it is placed again, for the page to draw over it. */
const STILL_KEPT_MS = 400;

const sameBox = (a: PreviewBounds | undefined, b: PreviewBounds | undefined) =>
  a !== undefined &&
  b !== undefined &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height;

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.width > 0 && a.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Whether something the window draws over its own page covers `area`: a menu, a dialog or the
 * palette, which Base UI portals to the body beside the app's root, or a panel floating over the
 * panes, which says so with `data-floats`. The page sits over the window in a view of its own, so it
 * steps aside for them. `nodes` is the running collection the watcher keeps.
 */
const covered = (area: DOMRect, nodes: ReadonlySet<Element>) => {
  for (const node of nodes) {
    if (overlaps(node.getBoundingClientRect(), area)) return true;
  }
  return false;
};

/**
 * Whether the window hides `element` where it stands: a view another took the place of (settings over
 * the threads) turns inert at once and fades out of sight, keeping its size all the while.
 */
const tucked = (element: HTMLElement) =>
  element.closest("[inert]") !== null ||
  !element.checkVisibility({ visibilityProperty: true, opacityProperty: true });

function placement(element: HTMLElement, rect: DOMRect, away: boolean, overlays: ReadonlySet<Element>) {
  if (away || rect.width < 2 || rect.height < 2) return "away";
  // Native views cannot fade or clip with the dock. Paint a still inside it while it moves.
  if (element.closest("[data-preview-moving]")) return "moving";
  if (tucked(element)) return "away";
  return covered(rect, overlays) ? "covered" : "shown";
}

/** The attributes that move, hide or show the page or what covers it, watched where they matter. */
const PLACEMENT_ATTRS = [
  "class",
  "style",
  "hidden",
  "inert",
  "data-preview-moving",
  "data-phase",
  "data-open",
  "data-closed",
  "data-starting-style",
  "data-ending-style",
];

/** Transition properties that can change where the page or an overlay sits, or whether it shows. */
const PLACEMENT_PROPS = new Set([
  "width",
  "height",
  "left",
  "right",
  "top",
  "bottom",
  "inset",
  "transform",
  "translate",
  "scale",
  "rotate",
  "opacity",
  "visibility",
  "display",
  "position",
  "margin",
  "padding",
  "content-visibility",
]);

/**
 * Lays the thread's page over `area` while it shows and nothing covers it, following it as the
 * panes move; a still of the page stands in while something does. Each thing that may move it — a
 * resize, a pane's transition, a popup — asks for one coalesced frame's check, plus one per frame
 * only while a geometry transition is actually running: the chain of the area's ancestors, the
 * body's direct children (portal layers) and the floating panels are the only places that can.
 */
function useLaidOver(
  bridge: PreviewBridge,
  threadId: string,
  area: React.RefObject<HTMLDivElement | null>,
  away: boolean,
) {
  const [still, setStill] = useState<string>();
  useEffect(() => {
    const element = area.current;
    if (element === null) return;
    let placed: PreviewBounds | undefined;
    let position: ReturnType<typeof placement> = "away";
    let revision = 0;
    let frame = 0;
    let release = 0;

    // The chain from the area up to the body: moving or hiding any link moves or hides the page.
    const ancestors: Array<HTMLElement> = [];
    for (
      let node = element.parentElement;
      node !== null && node !== document.body;
      node = node.parentElement
    ) {
      ancestors.push(node);
    }
    const chain = new Set<Element>([element, ...ancestors]);

    /**
     * What can cover the page: each portal layer beside the app's root and its direct popups, and
     * every panel marked `data-floats`. Resynced only when the bounded watched topology (the body's
     * or an ancestor's direct children, or a portal layer's) itself changes — never on scroll or resize.
     */
    const overlays = new Set<Element>();
    const resized = new ResizeObserver(() => watch());
    const structure = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) syncOverlays();
      watch();
    });

    const syncOverlays = () => {
      overlays.clear();
      for (const layer of document.body.children) {
        if (layer.id === "root" || layer.tagName === "SCRIPT") continue;
        overlays.add(layer);
        for (const popup of layer.children) overlays.add(popup);
      }
      for (const panel of document.querySelectorAll("[data-floats]")) overlays.add(panel);
      structure.disconnect();
      resized.disconnect();
      resized.observe(element);
      for (const ancestor of ancestors) {
        resized.observe(ancestor);
        structure.observe(ancestor, { childList: true, attributes: true, attributeFilter: PLACEMENT_ATTRS });
      }
      // The body's direct child list and its own visibility state (inert, hidden, class, style):
      // a portal layer coming or going, never the app's own churn inside it.
      structure.observe(document.body, {
        childList: true,
        attributes: true,
        attributeFilter: PLACEMENT_ATTRS,
      });
      for (const node of overlays) {
        resized.observe(node);
        // A layer's popups mount and unmount beneath it; their topology is worth tracking, their
        // contents' streams are not. One call per node: a second observe() would replace the first.
        structure.observe(node, {
          childList: node.parentElement === document.body,
          attributes: true,
          attributeFilter: PLACEMENT_ATTRS,
        });
      }
    };

    /**
     * Nodes mid-transition on a geometry property. While one runs, each frame checks again: a
     * float or popup sliding over the page must cover it from the first step, not when it arrives.
     * Opacity and visibility don't move anything, so they can't keep a node in here.
     */
    const moving = new Set<Element>();
    const movingProps = new Set(
      [...PLACEMENT_PROPS].filter((prop) => prop !== "opacity" && prop !== "visibility"),
    );
    const unplace = () => {
      if (placed === undefined) return;
      bridge.place(threadId, null);
      placed = undefined;
    };
    const check = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const next = placement(element, rect, away, overlays);
      if (next !== position) {
        position = next;
        revision += 1;
        window.clearTimeout(release);
        if (next === "covered" || next === "moving") {
          const captured = revision;
          const finish = (image?: string) => {
            if (revision !== captured) return;
            if (image) setStill(image);
            if (next === "covered") unplace();
          };
          void bridge.still(threadId).then(finish, () => finish());
        }
        // A popup waits for its still. A leaving dock must give up the native view immediately.
        if (next === "moving" || next === "away") unplace();
        if (next === "shown") {
          release = window.setTimeout(() => setStill(undefined), STILL_KEPT_MS);
        }
      }
      if (next === "shown") {
        const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        if (!sameBox(placed, box)) {
          placed = box;
          bridge.place(threadId, box);
        }
      }
      for (const node of moving) {
        const running = node
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSTransition &&
              movingProps.has(animation.transitionProperty) &&
              (animation.pending || animation.playState === "running"),
          );
        if (!node.isConnected || !running) moving.delete(node);
      }
      // Geometry in motion needs the next frame too; everything else waits for its own cause.
      if (moving.size > 0) watch();
    };
    const watch = () => {
      if (frame === 0) frame = requestAnimationFrame(check);
    };
    // A transition moving or hiding the page's chain or an overlay keeps the page checked while it
    // runs, and asks once more as it ends or is cancelled; everything else (colour, text, the inner
    // churn of a popup's content) is none of the page's business.
    const transitioned = (event: TransitionEvent) => {
      if (!PLACEMENT_PROPS.has(event.propertyName)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!chain.has(target) && !overlays.has(target)) return;
      if (event.type === "transitionrun" && movingProps.has(event.propertyName)) moving.add(target);
      watch();
    };
    watch();
    syncOverlays();
    window.addEventListener("resize", watch);
    document.addEventListener("scroll", watch, true);
    document.addEventListener("transitionrun", transitioned, true);
    document.addEventListener("transitionend", transitioned, true);
    document.addEventListener("transitioncancel", transitioned, true);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(release);
      resized.disconnect();
      structure.disconnect();
      window.removeEventListener("resize", watch);
      document.removeEventListener("scroll", watch, true);
      document.removeEventListener("transitionrun", transitioned, true);
      document.removeEventListener("transitionend", transitioned, true);
      document.removeEventListener("transitioncancel", transitioned, true);
      revision += 1;
      unplace();
    };
  }, [bridge, threadId, area, away]);
  return still;
}

const navClass =
  "grid size-7 shrink-0 place-items-center rounded-md text-fg-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-fg-primary active:bg-surface-active disabled:pointer-events-none disabled:text-fg-disabled";

/**
 * A thread's browser: an address bar with back, forward and reload over the page, which the user
 * browses and the thread's agents drive. The page itself is the shell's, laid over the pane. Outside
 * the desktop app it says where the preview runs instead.
 */
export function PreviewPane({
  threadId,
  onClose,
  onSendIssues,
}: {
  threadId: string;
  onClose: () => void;
  /** Sends the issues gathered from the page to the thread's agent; the parent does the sending. */
  onSendIssues: () => Promise<void>;
}) {
  const bridge = previewBridge();
  const states = useSyncExternalStore(subscribePreviews, previewStates);
  const state = states[threadId];
  const [draft, setDraft] = useState<string>();
  const [refused, setRefused] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const picking = state?.picking ?? false;
  const viewport = state?.viewport ?? "fit";
  const theme = state?.theme ?? "system";

  const apply = (operation: Promise<void>) => {
    setFailure(undefined);
    void operation.catch((error: unknown) =>
      setFailure(error instanceof Error ? error.message : "The preview control failed."),
    );
  };

  useEffect(() => {
    if (!picking || bridge === undefined) return;
    const stop = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      apply(bridge.setPicking(threadId, false));
    };
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [picking, bridge, threadId]);

  const send = () => {
    setFailure(undefined);
    setSending(true);
    onSendIssues()
      .catch((error: unknown) =>
        setFailure(
          `Couldn't send the issues${error instanceof Error && error.message ? `: ${error.message}` : "."}`,
        ),
      )
      .finally(() => setSending(false));
  };

  const url = state?.url ?? "";
  const open = (input: string) => {
    if (bridge === undefined) return;
    void bridge.navigate(threadId, input).then((ok) => {
      setRefused(!ok);
      if (ok) {
        setDraft(undefined);
        field.current?.blur();
      }
    });
  };

  return (
    <section aria-label="Preview" className="flex h-full flex-col">
      <header className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-0.5 border-b border-line-subtle pr-1.5 pl-1.5 max-md:min-h-12">
        <Tooltip label="Back">
          <Button
            aria-label="Back"
            disabled={!state?.canGoBack}
            onClick={() => bridge?.go(threadId, "back")}
            className={navClass}
          >
            <ArrowLeft size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
        <Tooltip label="Forward">
          <Button
            aria-label="Forward"
            disabled={!state?.canGoForward}
            onClick={() => bridge?.go(threadId, "forward")}
            className={navClass}
          >
            <ArrowRight size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
        <Tooltip label={state?.loading ? "Stop" : "Reload"}>
          <Button
            aria-label={state?.loading ? "Stop" : "Reload"}
            disabled={url === ""}
            onClick={() => bridge?.go(threadId, state?.loading ? "stop" : "reload")}
            className={navClass}
          >
            {state?.loading ? <X size={15} strokeWidth={1.75} /> : <RotateCw size={14} strokeWidth={1.75} />}
          </Button>
        </Tooltip>
        <form
          className="mx-1 flex min-w-40 flex-1 basis-40"
          onSubmit={(event) => {
            event.preventDefault();
            open(draft ?? url);
          }}
        >
          <input
            ref={field}
            value={draft ?? (url === "" ? "" : shortUrl(url))}
            onFocus={(event) => {
              setDraft(draft ?? url);
              event.currentTarget.select();
            }}
            onBlur={() => {
              if (draft === url) setDraft(undefined);
            }}
            onChange={(event) => {
              setRefused(false);
              setDraft(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              setDraft(undefined);
              setRefused(false);
              event.currentTarget.blur();
            }}
            disabled={bridge === undefined}
            placeholder="localhost:5173"
            aria-label="Address"
            aria-invalid={refused || undefined}
            spellCheck={false}
            autoComplete="off"
            className={`h-7 min-w-0 flex-1 rounded-md bg-surface-sunken px-2.5 text-meta text-fg-primary outline-none transition-[box-shadow] placeholder:text-fg-tertiary focus:ring-2 focus:ring-focus-ring disabled:opacity-40 max-md:h-9 max-md:text-[14px] ${
              refused ? "ring-2 ring-error/60" : ""
            }`}
          />
        </form>
        <IconButton icon={X} label="Close preview" onClick={onClose} className="max-md:size-10" />
      </header>
      {bridge?.setPicking !== undefined ? (
        <PreviewTools
          picking={picking}
          viewport={viewport}
          theme={theme}
          issueCount={state?.issueCount ?? 0}
          sending={sending}
          disabled={url === "" || state?.error !== undefined}
          onPick={() => apply(bridge.setPicking(threadId, !picking))}
          onViewport={(value) => apply(bridge.setViewport(threadId, value))}
          onTheme={(value) => apply(bridge.setTheme(threadId, value))}
          onSend={send}
        />
      ) : null}
      {failure !== undefined ? (
        <PreviewNotice tone="error" onDismiss={() => setFailure(undefined)}>
          {failure}
        </PreviewNotice>
      ) : state?.inspectorError ? (
        <PreviewNotice tone="error">{state.inspectorError}</PreviewNotice>
      ) : picking ? (
        <PreviewNotice tone="hint">
          {state?.hover ?? "Click an element to add it to your message. Esc to stop."}
        </PreviewNotice>
      ) : null}
      {/* A hairline that runs while the page loads. */}
      <div className="relative h-px shrink-0 overflow-hidden">
        {state?.loading ? (
          <div className="absolute inset-y-0 w-1/3 animate-[preview-load_1.1s_ease-in-out_infinite] bg-accent motion-reduce:animate-none" />
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1">
        {bridge === undefined ? (
          <Away>The preview opens in Cerium's desktop app.</Away>
        ) : (
          <Page
            bridge={bridge}
            threadId={threadId}
            url={url}
            viewport={viewport}
            error={state?.loading ? undefined : state?.error}
            onRetry={() => bridge.go(threadId, "reload")}
          />
        )}
      </div>
    </section>
  );
}

/** Where the shell lays the page, and what shows before there is one or when it failed to load. */
function Page({
  bridge,
  threadId,
  url,
  viewport,
  error,
  onRetry,
}: {
  bridge: PreviewBridge;
  threadId: string;
  url: string;
  viewport: Viewport;
  error: string | undefined;
  onRetry: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const empty = url === "";
  const still = useLaidOver(bridge, threadId, area, empty || error !== undefined);
  return (
    <div className="absolute inset-0" style={{ padding: INSET }}>
      <div
        ref={area}
        style={{ maxWidth: viewportWidths[viewport] }}
        className="relative mx-auto h-full w-full overflow-hidden rounded-lg "
      >
        {empty ? (
          <Away>Type an address above, or click a localhost link in a terminal.</Away>
        ) : error !== undefined ? (
          <Away>
            <span className="block text-fg-secondary">The page didn't load.</span>
            <span className="mt-1 block max-w-md break-words text-fg-tertiary">{error}</span>
            <Button
              onClick={onRetry}
              className="mt-3 h-7 rounded-md px-3 text-meta text-fg-primary ring-1 ring-line-subtle transition-colors hover:bg-surface-hover"
            >
              Try again
            </Button>
          </Away>
        ) : still ? (
          // What the page showed, while something the window draws covers it.
          <img src={still} alt="" className="h-full w-full object-cover object-left-top" />
        ) : (
          <div className="h-full w-full bg-white" />
        )}
      </div>
    </div>
  );
}

function Away({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center text-meta text-fg-tertiary">
      <div>{children}</div>
    </div>
  );
}
