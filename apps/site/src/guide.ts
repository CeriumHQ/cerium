import { startChrome } from "./chrome.ts";
import "./styles/guide.css";

import { savedPalette } from "./palette.ts";

startChrome();

// The pictures of the app wear the theme picked on the home page; each was taken in every theme
// (scripts/shoot.ts). The HTML already ships the Cerium theme, so only load the URL map for others.
const palette = savedPalette();
if (palette !== "cerium") {
  void import("./shots.ts").then(({ shotUrl }) => {
    for (const shot of document.querySelectorAll<HTMLImageElement>("img[data-shot]")) {
      const key = shot.dataset["shot"];
      if (key === undefined) continue;
      const url = shotUrl(key, palette);
      if (url !== undefined && !shot.src.endsWith(url)) shot.src = url;
    }
  });
}
