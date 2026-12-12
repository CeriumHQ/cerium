import { startChrome } from "./chrome.ts";
import "./styles/home.css";
import "./styles/sections.css";
import "./styles/ui.css";

import { startArtifact } from "./artifact.ts";
import { savedPalette, setPalette } from "./palette.ts";

/** Splits a headline's lines into letters the width animation can stretch one by one. */
const split = (root: HTMLElement) => {
  let i = 0;
  for (const line of root.children) {
    const words = (line.textContent ?? "").split(" ");
    line.textContent = "";
    line.setAttribute("aria-hidden", "true");
    words.forEach((word, w) => {
      const span = document.createElement("span");
      span.style.whiteSpace = "nowrap";
      for (const char of word) {
        const letter = document.createElement("span");
        letter.dataset.letter = "";
        letter.style.setProperty("--i", String(i++));
        letter.textContent = char;
        span.append(letter);
      }
      line.append(span);
      if (w < words.length - 1) line.append(" ");
    });
  }
  root.setAttribute("aria-label", [...root.children].map((line) => line.textContent).join(" "));
};

/** The arrow, Home, and End keys a tablist or radio group moves its choice with. */
const stepFor = (key: string, at: number, count: number): number | undefined => {
  if (key === "ArrowRight" || key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return undefined;
};

startChrome({ appOnHandheld: true });

for (const root of document.querySelectorAll<HTMLElement>("[data-split]")) split(root);
// Start the entrance as soon as its display face is ready, independently of below-fold fonts.
const enter = () => document.documentElement.classList.add("ready");
void document.fonts.load('1em "Anybody Variable"').then(enter, enter);

startArtifact(document.querySelector<HTMLElement>("[data-artifact]")!);

// Palette-keyed URLs are split into a lazy chunk so the default Cerium view fetches zero extra JS.
let shotsPromise: Promise<typeof import("./shots.ts")> | undefined;
const loadShots = () => (shotsPromise ??= import("./shots.ts"));

let activePalette = savedPalette();
let paletteApplied = "cerium";
const hydratedViews = new Set<string>(["thread"]);

const applyShot = (
  shot: HTMLImageElement | HTMLSourceElement,
  url: string | undefined,
  paletteName?: string,
) => {
  if (url === undefined) return;
  if (shot instanceof HTMLSourceElement) {
    if (shot.srcset !== url) shot.srcset = url;
    return;
  }
  if (!shot.getAttribute("src") || !shot.src.endsWith(url)) shot.src = url;
  // The one picture whose description names the theme it is in.
  if (paletteName !== undefined && shot.hasAttribute("data-shot-alt"))
    shot.alt = shot.alt.replace(/in the .+ theme/, `in the ${paletteName} theme`);
};

const hydrateView = async (view: HTMLElement, palette: string, eager: boolean) => {
  const id = view.dataset.view;
  if (id !== undefined) hydratedViews.add(id);
  const { shotUrl } = await loadShots();
  // Re-read the active palette in case the user switched themes while the chunk loaded.
  const target = activePalette === palette ? palette : activePalette;
  for (const shot of view.querySelectorAll<HTMLImageElement | HTMLSourceElement>("[data-shot]")) {
    const key = shot.dataset.shot;
    if (key === undefined) continue;
    const url = shotUrl(key, target, shot.hasAttribute("data-phone"));
    if (shot instanceof HTMLImageElement && eager) shot.loading = "eager";
    applyShot(shot, url);
  }
};

// The hero's window: one view of the app at a time, crossfading. CI auto-fix has no phone capture, so
// a phone's tablist leaves it out and falls back to the team thread when the window narrows onto it.
const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-views] [role='tab']")];
const views = [...document.querySelectorAll<HTMLElement>("[data-view]")];
const narrow = matchMedia("(max-width: 700px)");
const shown = () => tabs.filter((tab) => !(narrow.matches && tab.hasAttribute("data-wide-only")));
const warmTab = (tab: HTMLButtonElement) => {
  const id = tab.dataset.tab;
  if (id === undefined || hydratedViews.has(id)) return;
  const view = views.find((each) => each.dataset.view === id);
  if (view !== undefined) void hydrateView(view, activePalette, false);
};
const show = (tab: HTMLButtonElement) => {
  for (const each of tabs) {
    const selected = each === tab;
    each.setAttribute("aria-selected", String(selected));
    each.tabIndex = selected ? 0 : -1;
  }
  for (const view of views) {
    const on = view.dataset.view === tab.dataset.tab;
    view.toggleAttribute("data-on", on);
    view.toggleAttribute("inert", !on);
    if (on) view.removeAttribute("aria-hidden");
    else view.setAttribute("aria-hidden", "true");
    // The first view loads first; inactive tabs hydrate on hover/focus or immediately when selected.
    if (on) {
      if (view.dataset.view !== undefined && !hydratedViews.has(view.dataset.view)) {
        void hydrateView(view, activePalette, true);
      } else {
        for (const img of view.querySelectorAll("img")) img.loading = "eager";
      }
    }
  }
  tab.scrollIntoView({ block: "nearest", inline: "nearest" });
};
for (const tab of tabs) {
  tab.addEventListener("click", () => show(tab));
  tab.addEventListener("pointerenter", () => warmTab(tab), { once: true, passive: true });
  tab.addEventListener("focus", () => warmTab(tab), { once: true });
}
document.querySelector("[data-views]")?.addEventListener("keydown", (event) => {
  const list = shown();
  const at = list.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const to = stepFor((event as KeyboardEvent).key, Math.max(at, 0), list.length);
  if (to === undefined) return;
  event.preventDefault();
  const next = list[to]!;
  show(next);
  next.focus();
});
narrow.addEventListener("change", () => {
  const current = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
  if (current && !shown().includes(current)) show(tabs[0]!);
});

// The closing word is sized to span the page's column.
const word = document.querySelector<HTMLElement>("[data-fit]")!;
let lastWordWidth = 0;
let fitFrame = 0;
const fit = (force = false) => {
  fitFrame = 0;
  const width = word.clientWidth;
  if (!force && width === lastWordWidth) return;
  lastWordWidth = width;
  word.style.setProperty("--fit", "100px");
  const inner = word.firstElementChild as HTMLElement;
  word.style.setProperty("--fit", `${(100 * width) / inner.offsetWidth}px`);
};
void document.fonts.load('300 1em "Anybody Variable"').then(
  () => fit(true),
  () => fit(true),
);
addEventListener("resize", () => {
  if (!fitFrame) fitFrame = requestAnimationFrame(() => fit(false));
});

// Pause the footer facet spin whenever it is scrolled off-screen to avoid idle compositor work.
const facet = document.querySelector<HTMLElement>(".facet");
if (facet && typeof IntersectionObserver !== "undefined") {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) facet.toggleAttribute("data-paused", !entry.isIntersecting);
    },
    { rootMargin: "100px" },
  );
  observer.observe(facet);
}

// Picking a theme dresses the whole page in it, and each picture of the app, which was taken in every
// theme (scripts/shoot.ts).
const shots = [...document.querySelectorAll<HTMLImageElement | HTMLSourceElement>("[data-shot]")];
const picks = [...document.querySelectorAll<HTMLButtonElement>("[data-pick]")];
const pickName = document.querySelector<HTMLElement>("[data-pick-name]");
const pick = (id: string) => {
  activePalette = id;
  setPalette(id);
  for (const button of picks) {
    button.setAttribute("aria-checked", String(button.dataset.pick === id));
    button.tabIndex = button.dataset.pick === id ? 0 : -1;
  }
  const name = picks.find((button) => button.dataset.pick === id)?.getAttribute("aria-label") ?? id;
  if (pickName) pickName.textContent = name;
  // The HTML already ships the Cerium theme; skip loading the palette map and rewriting attributes when unchanged.
  if (id === paletteApplied) return;
  paletteApplied = id;
  void loadShots().then(({ shotUrl }) => {
    if (activePalette !== id) return;
    for (const shot of shots) {
      const heroView = shot.closest<HTMLElement>("[data-view]");
      if (heroView && heroView.dataset.view !== undefined && !hydratedViews.has(heroView.dataset.view)) {
        continue;
      }
      const key = shot.dataset.shot;
      if (key === undefined) continue;
      applyShot(shot, shotUrl(key, id, shot.hasAttribute("data-phone")), name);
    }
  });
};
for (const button of picks) button.addEventListener("click", () => pick(button.dataset.pick!));
// Arrow keys move the choice, as a radio group's do.
document.querySelector("[data-picker]")?.addEventListener("keydown", (event) => {
  const at = picks.findIndex((button) => button.getAttribute("aria-checked") === "true");
  const to = stepFor((event as KeyboardEvent).key, Math.max(at, 0), picks.length);
  if (to === undefined) return;
  event.preventDefault();
  const next = picks[to]!;
  pick(next.dataset.pick!);
  next.focus();
});
pick(activePalette);
