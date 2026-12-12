import { startChrome } from "./chrome.ts";
import "./styles/remote.css";

import { bindCopyButtons } from "./copy.ts";
import { savedPalette } from "./palette.ts";
import { handheld, windows } from "./platform.ts";

startChrome();
bindCopyButtons();

// The phone captures wear the theme picked on the home page; each was taken in every theme
// (scripts/shoot.ts). The HTML already ships the Cerium theme, so only load the URL map for others.
const palette = savedPalette();
if (palette !== "cerium") {
  void import("./shots.ts").then(({ shotUrl }) => {
    for (const shot of document.querySelectorAll<HTMLImageElement>("img[data-shot]")) {
      const key = shot.dataset["shot"];
      if (key === undefined) continue;
      const url = shotUrl(key, palette, true);
      if (url !== undefined && !shot.src.endsWith(url)) shot.src = url;
    }
  });
}

/** A tablist whose arrow, Home, and End keys move the choice, as a tablist's do. */
const bindTabs = (list: Element, select: (tab: HTMLButtonElement) => void) => {
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const choose = (tab: HTMLButtonElement) => {
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
    }
    select(tab);
  };
  for (const tab of tabs) tab.addEventListener("click", () => choose(tab));
  list.addEventListener("keydown", (event) => {
    const key = (event as KeyboardEvent).key;
    const at = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    const to =
      key === "ArrowRight"
        ? at + 1
        : key === "ArrowLeft"
          ? at - 1
          : key === "Home"
            ? 0
            : key === "End"
              ? tabs.length - 1
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length]!;
    choose(next);
    next.focus();
  });
  return (id: string) => {
    const tab = tabs.find((each) => each.dataset["tab"] === id);
    if (tab) choose(tab);
  };
};

// The hero's phone: a finished thread, or the inbox it came from.
const views = document.querySelector('[data-tabs="view"]');
if (views) {
  const panels = [...document.querySelectorAll<HTMLElement>("[data-view]")];
  bindTabs(views, (tab) => {
    for (const panel of panels) panel.hidden = panel.dataset["view"] !== tab.dataset["tab"];
  });
}

// The headless install: one command per system, the visitor's first.
const hosts = document.querySelector('[data-tabs="host"]');
const hostBox = document.querySelector<HTMLElement>("[data-host-install]");
if (hosts && hostBox) {
  const panel = hostBox.querySelector<HTMLElement>('[role="tabpanel"]');
  const promptOut = hostBox.querySelector<HTMLElement>("[data-host-prompt-out]");
  const cmdOut = hostBox.querySelector<HTMLElement>("[data-host-cmd-out]");
  const noteOut = hostBox.querySelector<HTMLElement>("[data-host-note-out]");
  const copy = hostBox.querySelector<HTMLButtonElement>("[data-host-copy]");
  const select = bindTabs(hosts, (tab) => {
    const command = tab.dataset["hostCommand"] ?? "";
    panel?.setAttribute("aria-labelledby", tab.id);
    if (promptOut) promptOut.textContent = tab.dataset["hostPrompt"] ?? "$";
    if (cmdOut) cmdOut.textContent = command;
    if (noteOut) noteOut.textContent = tab.dataset["hostNote"] ?? "";
    if (copy) {
      copy.dataset["copy"] = command;
      copy.textContent = "Copy";
      delete copy.dataset["copied"];
    }
  });
  if (!handheld && windows) select("windows");
}
