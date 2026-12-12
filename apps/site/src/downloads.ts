import { startChrome } from "./chrome.ts";
import "./styles/downloads.css";

import { bindCopyButtons } from "./copy.ts";
import { armGuess, askProcessor, download, handheld, linux, windows } from "./platform.ts";

startChrome();

// Every build, with the one the browser says fits this machine marked, and its system's slab first
// where the slabs stack.
const mark = (arm: boolean) => {
  const path = download(arm);
  for (const system of document.querySelectorAll("[data-system]")) system.removeAttribute("data-yours");
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-build]")) {
    const yours = link.getAttribute("href") === path;
    link.toggleAttribute("data-yours", yours);
    if (yours) link.closest("[data-system]")?.toggleAttribute("data-yours", true);
  }
  if (linux && !arm) {
    document.querySelector('[data-system="linux"]')?.toggleAttribute("data-yours", true);
  }
};

mark(armGuess);
askProcessor(mark);

// The CLI's install: one command per method, the visitor's system's first.
const hostBox = document.querySelector<HTMLElement>("[data-host-install]");
if (hostBox) {
  const tabs = [...hostBox.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panel = hostBox.querySelector<HTMLElement>('[role="tabpanel"]');
  const labelOut = hostBox.querySelector<HTMLElement>("[data-host-label-out]");
  const promptOut = hostBox.querySelector<HTMLElement>("[data-host-prompt-out]");
  const cmdOut = hostBox.querySelector<HTMLElement>("[data-host-cmd-out]");
  const runtimeOut = hostBox.querySelector<HTMLElement>("[data-host-runtime-out]");
  const copy = hostBox.querySelector<HTMLButtonElement>("[data-host-copy]");
  const choose = (tab: HTMLButtonElement) => {
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
    }
    const command = tab.dataset["hostCommand"] ?? "";
    panel?.setAttribute("aria-labelledby", tab.id);
    if (labelOut) labelOut.textContent = tab.dataset["hostLabel"] ?? "Install";
    if (promptOut) promptOut.textContent = tab.dataset["hostPrompt"] ?? "$";
    if (cmdOut) cmdOut.textContent = command;
    if (runtimeOut) runtimeOut.textContent = tab.dataset["hostRuntime"] ?? "";
    if (copy) {
      copy.dataset["copy"] = command;
      copy.textContent = "Copy";
      delete copy.dataset["copied"];
    }
  };
  for (const tab of tabs) tab.addEventListener("click", () => choose(tab));
  hostBox.querySelector('[role="tablist"]')?.addEventListener("keydown", (event) => {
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
  const yours = !handheld && windows ? tabs.find((tab) => tab.dataset["hostTab"] === "windows") : undefined;
  if (yours) choose(yours);
}

// The first-launch notes float over the page, so a click elsewhere or Escape folds them away.
const notes = document.querySelector<HTMLDetailsElement>("[data-first-launch]");
if (notes) {
  document.addEventListener("click", (event) => {
    if (notes.open && !notes.contains(event.target as Node)) notes.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !notes.open) return;
    notes.open = false;
    notes.querySelector("summary")?.focus();
  });
}

bindCopyButtons();
