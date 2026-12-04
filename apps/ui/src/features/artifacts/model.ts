import { artifactId, artifactTitle, newestArtifacts } from "@cerium/artifacts";
import type { AgentEvent } from "@cerium/protocol";
import type { ListedArtifact } from "@cerium/rpc";

import { HISTORY_EVENT } from "../transcript/HistoryWindow.tsx";
import { REVEAL_EVENT } from "../transcript/useStickToBottom.ts";
import { rangeOf, showRange } from "../transcript/find.ts";

// What the artifacts panel lists: the pages agents drew, apart from the conversations they're in.

/** The `RPC_VERSION` that brought `ListArtifacts`; an older machine lists only the open thread's. */
export const ARTIFACTS_VERSION = 8;

/** How many of a thread's artifacts the panel lists. */
const THREAD_LIMIT = 120;

export interface PanelArtifact {
  /** The page's id, as the conversation marks it (`data-artifact-id`). */
  readonly id: string;
  readonly code: string;
  readonly title: string | undefined;
  readonly threadId: string;
  /** When the message holding it was completed. */
  readonly at: number;
}

/** The artifacts an agent drew in its completed messages, newest first, each page once. */
export const threadArtifacts = (
  events: ReadonlyArray<AgentEvent>,
  agentId: string,
): ReadonlyArray<PanelArtifact> => {
  const messages = events
    .flatMap((event) =>
      // Most messages hold none, and are passed over without being parsed.
      event.agentId === agentId &&
      event.payload._tag === "MessageCompleted" &&
      event.payload.text.includes("artifact")
        ? [{ text: event.payload.text, at: event.at, threadId: event.threadId }]
        : [],
    )
    .toReversed();
  return newestArtifacts(messages, THREAD_LIMIT).map(({ message, code, id }) => ({
    id,
    code,
    title: artifactTitle(code),
    threadId: message.threadId,
    at: message.at,
  }));
};

/** A project's artifacts as the backend lists them, for the panel. */
export const projectArtifacts = (listed: ReadonlyArray<ListedArtifact>): ReadonlyArray<PanelArtifact> =>
  listed.map(({ code, threadId, at }) => ({
    id: artifactId(code),
    code,
    title: artifactTitle(code),
    threadId,
    at,
  }));

/** What find is told about an artifact reveal: which artifact, the exact column to look in, and a signal that aborts once the reveal settles either way. */
export interface ArtifactRevealTarget {
  readonly artifact: string;
  readonly scope: HTMLElement;
  readonly signal: AbortSignal;
}

/** How long a reveal waits for a conversation just opened to draw its artifact. */
const REVEAL_TIMEOUT_MS = 5000;
/** How long the ring stays on the artifact once shown. */
const RING_MS = 1700;

/** The ring timer each element carries, so an older one can never clear a ring newly applied. */
const ringTimers = new WeakMap<Element, number>();

const ring = (element: HTMLElement) => {
  window.clearTimeout(ringTimers.get(element));
  element.removeAttribute("data-found");
  // Restarts the ring when the same artifact is shown again.
  void element.offsetWidth;
  element.setAttribute("data-found", "");
  ringTimers.set(
    element,
    window.setTimeout(() => element.removeAttribute("data-found"), RING_MS),
  );
};

/**
 * Brings the artifact `id` into view in the conversation of `threadId`, ringed for a moment; waits a
 * few seconds for a conversation just opened to draw it, watching only as long as the request lives.
 * Only the requested thread's visible transcript columns count, and aborting settles it false at
 * once. Resolves whether it was found.
 */
export const revealArtifact = (id: string, threadId: string, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const select = `[data-transcript-thread="${CSS.escape(threadId)}"]`;
    const artifactSelector = `[data-artifact-id="${CSS.escape(id)}"]`;
    const root = document.getElementById("root") ?? document.body;
    /** The reveal's own word to find: aborted when the reveal settles, cancelling any navigation. */
    const pending = new AbortController();
    /** Columns of the thread's transcript the event has been sent to, so each hears it only once. */
    const notified = new WeakSet<Element>();
    let frame = 0;
    let timer = 0;
    let observer: MutationObserver | undefined;
    let done = false;

    const finish = (found: boolean) => {
      if (done) return;
      done = true;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionend", schedule, true);
      pending.abort();
      resolve(found);
    };
    const onAbort = () => finish(false);

    /** The thread's transcript columns in view, not ones kept out of sight or inert (KeptViews). */
    const scopes = () =>
      [...root.querySelectorAll<HTMLElement>(select)].filter(
        (column) => column.checkVisibility() && column.closest("[inert]") === null,
      );

    const look = () => {
      frame = 0;
      if (signal.aborted) return finish(false);
      const columns = scopes();
      // First every column for a copy already drawn — a hidden one (a collapsed copy above) never
      // counts, and no conversation is navigated while a visible one is right there.
      for (const scope of columns) {
        const found = [...scope.querySelectorAll<HTMLElement>(artifactSelector)].find(
          (node) => node.checkVisibility() && node.closest("[inert]") === null,
        );
        if (found !== undefined) {
          found.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
          // A short way glides there; a long one, across a long conversation, jumps at once.
          const away = Math.abs(found.getBoundingClientRect().top - window.innerHeight / 2);
          showRange(rangeOf(found), away < window.innerHeight * 1.5);
          ring(found);
          return finish(true);
        }
      }
      // Nothing drawn yet: ask find to mount the artifact's message, once per column as it appears.
      for (const scope of columns) {
        if (!notified.has(scope)) {
          notified.add(scope);
          window.dispatchEvent(
            new CustomEvent<ArtifactRevealTarget>(HISTORY_EVENT, {
              detail: { artifact: id, scope, signal: pending.signal },
            }),
          );
        }
      }
    };
    // One frame per actual change — a mutation, a resize, a settled transition — never a loop.
    const schedule = () => {
      if (!done && frame === 0) frame = requestAnimationFrame(look);
    };

    signal.addEventListener("abort", onAbort);
    observer = new MutationObserver(schedule);
    // A retained transcript can become visible without a transition when reduced motion is on.
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "hidden"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("transitionend", schedule, true);
    timer = window.setTimeout(() => finish(false), REVEAL_TIMEOUT_MS);
    look();
  });
