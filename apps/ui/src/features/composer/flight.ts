import { useSyncExternalStore } from "react";

// A message sent from the box flies to where the transcript shows it. Sending clears the box at once,
// but the message only reaches the transcript once the machine has it, so its text is held where it
// was written, and the box keeps its size and hides its placeholder and caret around it, until its
// bubble mounts and takes it; then a copy of the bubble flies from there to its place.

/** How long the text waits in the box for its bubble before it lifts away on its own. */
const WAIT_MS = 1_500;
const FLIGHT_MS = 520;
/** How long the text as written takes to hand over to the bubble's copy of it. */
const HANDOVER_MS = 160;

interface Launch {
  readonly text: string;
  /** Where the message's text started in the box, in the window. */
  readonly x: number;
  readonly y: number;
  /** Where the box starts, in the window: the box holds its shape until the flight clears it. */
  readonly top: number;
  /** How many lines the text took in the box. */
  readonly lines: number;
  /** The text as it was written, held over the box until the flight takes over from it. */
  readonly held: HTMLElement;
  /** Lets the box go back to its own size, placeholder and caret. */
  readonly unhold: () => void;
  readonly expire: ReturnType<typeof setTimeout>;
}

let waiting: Launch | undefined;

/** The draft whose box holds a sent message's text, so the box keeps the shape the text had. */
let holder: string | undefined;
const listeners = new Set<() => void>();
const hold = (key: string | undefined) => {
  if (holder === key) return;
  holder = key;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether the box of the draft `key` holds a message just sent, until the message leaves it. */
export const useHoldsLaunch = (key: string) => useSyncExternalStore(subscribe, () => holder) === key;

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Attributes the copies drop, so nothing that looks for the original (find, the prompt stepper) finds them. */
const MARKERS = ["id", "contenteditable", "role", "tabindex", "data-find", "data-statement", "data-prompt"];

/** An element laid over the window, at its top left, that copies `source` as it stands and takes no pointer. */
const overlay = (source: HTMLElement): HTMLElement => {
  const rect = source.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;z-index:60;pointer-events:none;margin:0`;
  // Laid at the body, the copy would lose the variables its place gave it, such as the box's padding.
  const context = getComputedStyle(source.parentElement ?? source);
  for (const name of context) {
    if (name.startsWith("--")) layer.style.setProperty(name, context.getPropertyValue(name));
  }
  const copy = source.cloneNode(true) as HTMLElement;
  for (const each of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of MARKERS) each.removeAttribute(name);
  }
  // The copy takes the exact width the source had, fractions included: a bubble is as wide as its
  // text, so even a rounded-down pixel would wrap its last word. Whatever zoom scaled it, it keeps.
  const width = parseFloat(getComputedStyle(source).width) || source.offsetWidth;
  const zoom = width > 0 ? rect.width / width : 1;
  copy.style.width = `${width}px`;
  copy.style.margin = "0";
  if (Math.abs(zoom - 1) > 0.001) copy.style.zoom = String(zoom);
  layer.append(copy);
  document.body.append(layer);
  return layer;
};

/** Lets the held text go: lifting and fading away when no bubble came for it, or at once. */
const release = (launch: Launch, lift: boolean) => {
  clearTimeout(launch.expire);
  if (waiting === launch) waiting = undefined;
  launch.unhold();
  if (!lift) {
    launch.held.remove();
    return;
  }
  const leaving = launch.held.animate([{ translate: "0 -10px", opacity: 0, filter: "blur(2px)" }], {
    duration: 220,
    easing: "cubic-bezier(0.45, 0, 0.75, 0.3)",
    fill: "forwards",
  });
  void leaving.finished.then(
    () => launch.held.remove(),
    () => launch.held.remove(),
  );
};

/**
 * Holds a message just sent where it was written: `editor` is the box's editable text, as it stands
 * before the send clears it. Its bubble, mounting in the transcript, takes it with `takeLaunch`.
 */
export function launch(editor: HTMLElement, text: string, key: string) {
  if (waiting) release(waiting, false);
  if (reduced() || text.trim() === "") return;
  const rect = editor.getBoundingClientRect();
  const style = getComputedStyle(editor);
  const held = overlay(editor);
  // The box scrolls a long draft; the copy shows the part that was in view.
  const copy = held.firstElementChild as HTMLElement;
  copy.style.height = style.height;
  copy.style.overflow = "hidden";
  copy.scrollTop = editor.scrollTop;

  // The box keeps the size the text had and shows neither its placeholder nor its caret under the
  // held text, as if the text were still in it, until the text leaves.
  const host = editor.parentElement;
  host?.setAttribute("data-launching", "");
  hold(key);
  editor.style.minHeight = style.height;
  // Writing again lets the held text go at once, so the new words never show under the old.
  const onInput = () => {
    if (waiting === sent) release(sent, false);
  };
  editor.addEventListener("beforeinput", onInput);
  let holding = true;
  const unhold = () => {
    if (!holding) return;
    holding = false;
    editor.removeEventListener("beforeinput", onInput);
    host?.removeAttribute("data-launching");
    editor.style.minHeight = "";
    if (holder === key) hold(undefined);
  };

  const sent: Launch = {
    text: text.trim(),
    x: rect.left + editor.clientLeft + parseFloat(style.paddingLeft),
    y: rect.top + editor.clientTop + parseFloat(style.paddingTop),
    top: (editor.closest<HTMLElement>("[data-composer]") ?? editor).getBoundingClientRect().top,
    lines: linesOf(editor),
    held,
    unhold,
    expire: setTimeout(() => release(sent, true), WAIT_MS),
  };
  waiting = sent;
}

/**
 * Where the bubble lands: where it stands, less the rise that lifts its message into place, and never
 * lower than the flight began. The bubble always ends above the box, but while the transcript glides
 * to its end it can stand lower for a moment, which would pull the flight down before it climbs.
 */
const landing = (bubble: HTMLElement, floor: number) => {
  const rect = bubble.getBoundingClientRect();
  const rising = bubble.closest<HTMLElement>(".arrive");
  const rise = rising ? parseFloat(getComputedStyle(rising).translate.split(" ")[1] ?? "0") : 0;
  return { left: rect.left, top: Math.min(floor, rect.top - (Number.isNaN(rise) ? 0 : rise)) };
};

/** How many lines of text `element` holds, from its height less its padding. */
const linesOf = (element: HTMLElement) => {
  const style = getComputedStyle(element);
  const inner = element.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return Math.round(inner / (parseFloat(style.lineHeight) || 20));
};

/** The nearest ancestor whose vertical scrolling moves `element` within the window. */
const scrollingParent = (element: HTMLElement): HTMLElement | undefined => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (overflow === "auto" || overflow === "scroll") return parent;
  }
  return undefined;
};

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Flies `bubble`, a message the transcript just showed, from where its text was written in the box,
 * if it's the one that was sent: a copy of it takes over from the text as written, lining up with
 * its first line, and rises to the bubble while its surface forms around it; the bubble shows once
 * it lands. It follows the bubble as the transcript scrolls under it, and stops if the bubble goes.
 */
export function takeLaunch(bubble: HTMLElement, text: string) {
  const sent = waiting;
  if (!sent || sent.text !== text.trim()) return;
  clearTimeout(sent.expire);
  waiting = undefined;

  const start = bubble.getBoundingClientRect();
  const style = getComputedStyle(bubble);
  const width = parseFloat(style.width) || bubble.offsetWidth;
  const zoom = width > 0 ? start.width / width : 1;
  // Where the bubble's text starts inside it, so the copy's text starts where the box's did.
  const inset = {
    x: (bubble.clientLeft + parseFloat(style.paddingLeft)) * zoom,
    y: (bubble.clientTop + parseFloat(style.paddingTop)) * zoom,
  };
  const flying = overlay(bubble);
  const copy = flying.firstElementChild as HTMLElement;
  // The bubble's skin is a separate layer so forming it can animate opacity, a composited property,
  // rather than repainting background, border and shadow on every frame.
  const skin = document.createElement("div");
  skin.style.cssText = `position:absolute;inset:0;box-sizing:border-box;pointer-events:none;background-color:${style.backgroundColor};background-image:${style.backgroundImage};border-width:${style.borderWidth};border-style:${style.borderStyle};border-color:${style.borderColor};border-radius:${style.borderRadius};box-shadow:${style.boxShadow}`;
  flying.prepend(skin);
  copy.style.position = "relative";
  copy.style.background = "none";
  copy.style.borderColor = "transparent";
  copy.style.boxShadow = "none";
  const from = { x: sent.x - inset.x, y: sent.y - inset.y };
  // Measure the target once, then follow it through the transcript's scroll position. Reading the
  // bubble's rectangle every frame would force whatever layout streaming just dirtied to run inside
  // the flight's frame.
  const target = landing(bubble, from.y);
  const scroller = scrollingParent(bubble);
  const scrolled = scroller?.scrollTop ?? 0;
  // The layer stays where it was laid and moves by translation, which doesn't lay the page out again.
  const place = (x: number, y: number) => {
    flying.style.translate = `${x - start.left}px ${y - start.top}px`;
  };
  place(from.x, from.y);
  bubble.style.visibility = "hidden";

  // The text as written hands over to the copy as they ride along together. Wrapped alike, they
  // cross over in step and the handover can't be seen; wrapped differently, the text as written
  // goes before the copy comes, so the two never show at once as a muddle of lines.
  const held = sent.held;
  const alike = linesOf(bubble.querySelector<HTMLElement>("p") ?? bubble) === sent.lines;
  const leaving = held.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: alike ? HANDOVER_MS : HANDOVER_MS * 0.6,
    easing: "ease-out",
    fill: "both",
  });
  const arriving = copy.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: HANDOVER_MS,
    delay: alike ? 0 : HANDOVER_MS * 0.4,
    easing: "ease-out",
    fill: "both",
  });
  // The surface forms around the text as it rises: plain text in the box becomes a message.
  const surface = skin.animate([{ opacity: 0 }, { offset: 0.25, opacity: 0 }, { opacity: 1 }], {
    duration: FLIGHT_MS,
    easing: "ease-out",
    fill: "backwards",
  });

  let frame = 0;
  // Timed from its first frame, so a slow render before it doesn't eat into the flight.
  let began: number | undefined;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    clearTimeout(safety);
    sent.unhold();
    leaving.cancel();
    arriving.cancel();
    surface.cancel();
    held.remove();
    flying.remove();
    bubble.style.visibility = "";
  };
  // A window in the background draws no frames: the bubble shows anyway rather than stay hidden.
  const safety = setTimeout(end, FLIGHT_MS * 3);
  const step = (now: number) => {
    if (!bubble.isConnected) {
      end();
      return;
    }
    began ??= now;
    const t = Math.min(1, (now - began) / FLIGHT_MS);
    const scrollDelta = (scroller?.scrollTop ?? 0) - scrolled;
    const to = { left: target.left, top: target.top - scrollDelta };
    // It rises sooner than it crosses, so it arcs up out of the box and over to its side.
    const x = from.x + (to.left - from.x) * easeInOut(t);
    const y = from.y + (to.top - from.y) * easeOut(t);
    place(x, y);
    held.style.translate = `${x - from.x}px ${y - from.y}px`;
    // Once the message has cleared the box, the box settles to its own shape and placeholder.
    if (y + start.height <= sent.top) sent.unhold();
    if (t < 1) frame = requestAnimationFrame(step);
    else end();
  };
  frame = requestAnimationFrame(step);
}
