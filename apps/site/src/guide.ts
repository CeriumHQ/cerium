import "./styles/guide.css";

import { startChrome } from "./chrome.ts";
import { bindCopyButtons } from "./copy.ts";
import { savedPalette } from "./palette.ts";

startChrome();
bindCopyButtons();

// The pictures of the app wear the theme picked on the home page; each was taken in every theme
// (scripts/shoot.ts).
const pictures = import.meta.glob<string>("./media/app/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const palette = savedPalette();
for (const shot of document.querySelectorAll<HTMLImageElement>("img[data-shot]")) {
  const url = pictures[`./media/app/${shot.dataset["shot"]}-${palette}.webp`];
  if (url !== undefined && !shot.src.endsWith(url)) shot.src = url;
}

// The map beside a guide marks the last section whose top has passed the upper third of the window.
const toc = [...document.querySelectorAll<HTMLAnchorElement>("[data-toc] a")];
const sections = toc.flatMap((link) => {
  const section = document.getElementById(decodeURIComponent(link.hash.slice(1)));
  return section ? [{ link, section }] : [];
});
if (sections.length > 0) {
  let frame = 0;
  const mark = () => {
    frame = 0;
    const line = innerHeight / 3;
    const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    let current = atEnd ? sections.at(-1) : undefined;
    if (!current) {
      for (const each of sections) if (each.section.getBoundingClientRect().top <= line) current = each;
    }
    for (const { link } of sections) {
      if (link === current?.link) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(mark);
  };
  addEventListener("scroll", schedule, { passive: true });
  addEventListener("resize", schedule);
  mark();
}
