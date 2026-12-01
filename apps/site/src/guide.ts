import "./styles/guide.css";

import { startChrome } from "./chrome.ts";
import { savedPalette } from "./palette.ts";

startChrome();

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
