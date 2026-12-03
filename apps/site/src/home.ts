import "./styles/home.css";
import "./styles/sections.css";
import "./styles/ui.css";

import { startArtifact } from "./artifact.ts";
import { startChrome } from "./chrome.ts";
import { bindCopyButtons } from "./copy.ts";
import { handheld, windows } from "./platform.ts";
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
bindCopyButtons();

// The hero's window: one view of the app at a time, crossfading. Two views have no phone capture, so
// a phone's tablist leaves them out and falls back to the thread when the window narrows onto one.
const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-views] [role='tab']")];
const views = [...document.querySelectorAll<HTMLElement>("[data-view]")];
const narrow = matchMedia("(max-width: 700px)");
const shown = () => tabs.filter((tab) => !(narrow.matches && tab.hasAttribute("data-wide-only")));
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
    // The first view loads first; the rest follow lazily, and one asked for loads at once.
    if (on) for (const img of view.querySelectorAll("img")) img.loading = "eager";
  }
  tab.scrollIntoView({ block: "nearest", inline: "nearest" });
};
for (const tab of tabs) tab.addEventListener("click", () => show(tab));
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

// The headless install: one command per system, the visitor's first.
const hostBox = document.querySelector<HTMLElement>("[data-host-install]");
if (hostBox) {
  const hostTabs = [...hostBox.querySelectorAll<HTMLButtonElement>("[data-host-tab]")];
  const promptOut = hostBox.querySelector<HTMLElement>("[data-host-prompt-out]");
  const cmdOut = hostBox.querySelector<HTMLElement>("[data-host-cmd-out]");
  const copyBtn = hostBox.querySelector<HTMLButtonElement>("[data-host-copy]");
  const selectHostTab = (id: string) => {
    const active = hostTabs.find((tab) => tab.dataset["hostTab"] === id) ?? hostTabs[0];
    if (!active) return;
    for (const tab of hostTabs) {
      const selected = tab === active;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    const command = active.dataset["hostCommand"] ?? "";
    if (promptOut) promptOut.textContent = active.dataset["hostPrompt"] ?? "$";
    if (cmdOut) cmdOut.textContent = command;
    if (copyBtn) {
      copyBtn.dataset["copy"] = command;
      copyBtn.textContent = "Copy";
      delete copyBtn.dataset["copied"];
    }
  };
  for (const tab of hostTabs)
    tab.addEventListener("click", () => selectHostTab(tab.dataset["hostTab"] ?? ""));
  hostBox.querySelector('[role="tablist"]')?.addEventListener("keydown", (event) => {
    const at = hostTabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    const to = stepFor((event as KeyboardEvent).key, Math.max(at, 0), hostTabs.length);
    if (to === undefined) return;
    event.preventDefault();
    const next = hostTabs[to]!;
    selectHostTab(next.dataset["hostTab"] ?? "");
    next.focus();
  });
  selectHostTab(!handheld && windows ? "windows" : "unix");
}

// The closing word is sized to span the page's column.
const word = document.querySelector<HTMLElement>("[data-fit]")!;
const fit = () => {
  word.style.setProperty("--fit", "100px");
  const inner = word.firstElementChild as HTMLElement;
  word.style.setProperty("--fit", `${(100 * word.clientWidth) / inner.offsetWidth}px`);
};
void document.fonts.load('300 1em "Anybody Variable"').then(fit, fit);
addEventListener("resize", fit);

// Picking a theme dresses the whole page in it, and each picture of the app, which was taken in every
// theme (scripts/shoot.ts).
const pictures = import.meta.glob<string>("./media/app/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const shots = [...document.querySelectorAll<HTMLImageElement | HTMLSourceElement>("[data-shot]")];
const picks = [...document.querySelectorAll<HTMLButtonElement>("[data-pick]")];
const pickName = document.querySelector<HTMLElement>("[data-pick-name]");
const pick = (id: string) => {
  setPalette(id);
  for (const button of picks) {
    button.setAttribute("aria-checked", String(button.dataset.pick === id));
    button.tabIndex = button.dataset.pick === id ? 0 : -1;
  }
  const name = picks.find((button) => button.dataset.pick === id)?.getAttribute("aria-label") ?? id;
  if (pickName) pickName.textContent = name;
  for (const shot of shots) {
    const phone = shot.hasAttribute("data-phone") ? "-phone" : "";
    const url = pictures[`./media/app/${shot.dataset.shot}-${id}${phone}.webp`];
    if (url === undefined) continue;
    if (shot instanceof HTMLSourceElement) {
      shot.srcset = url;
      continue;
    }
    shot.src = url;
    // The one picture whose description names the theme it is in.
    if (shot.hasAttribute("data-shot-alt"))
      shot.alt = shot.alt.replace(/in the .+ theme/, `in the ${name} theme`);
  }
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
pick(savedPalette());
