// What every page shares: smooth scrolling, the top bar hardening once the page moves under it, and
// download buttons that name the visitor's system and fetch its build.

import "./styles/base.css";

import { armGuess, askProcessor, download, handheld, system } from "./platform.ts";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = matchMedia("(pointer: fine)").matches;

/** The primary download buttons fetch this machine's build directly; the bar's goes to the list. */
const pointDownloads = () => {
  const point = (arm: boolean) => {
    for (const text of document.querySelectorAll("[data-download-label]")) {
      const path = download(arm);
      text.textContent =
        path === "/downloads/" ? "View downloads" : `Download for ${system?.name ?? "Windows"}`;
      text.closest("a")!.href = path;
    }
  };
  if (system !== undefined) {
    for (const use of document.querySelectorAll("[data-system-mark] use"))
      use.setAttribute("href", `/icons.svg${system.mark}`);
  }
  point(armGuess);
  askProcessor(point);
};

/** On handhelds, route the primary CTA to the remote access landing page instead of a desktop installer. */
const pointApp = () => {
  for (const text of document.querySelectorAll("[data-download-label]")) {
    text.textContent = "Remote access";
    text.closest("a")!.href = "/remote/";
  }
  for (const use of document.querySelectorAll("[data-system-mark] use"))
    use.setAttribute("href", "/icons.svg#mark-cerium");
};

const smoothScroll = async () => {
  const { default: Lenis } = await import("lenis");
  let frame = 0;
  const lenis = new Lenis({ lerp: 0.11, anchors: { onStart: wake } });
  function advance(time: number) {
    lenis.raf(time);
    frame = lenis.isScrolling === "smooth" ? requestAnimationFrame(advance) : 0;
  }
  function wake() {
    if (frame) return;
    // Start this gesture's clock at the current frame, excluding the time spent idle.
    lenis.time = Number(document.timeline.currentTime ?? performance.now());
    frame = requestAnimationFrame(advance);
  }
  lenis.on("virtual-scroll", wake);
  return lenis;
};

/** `appOnHandheld`: on a phone or tablet, which runs no build, the download buttons open the web app. */
export const startChrome = ({ appOnHandheld = false } = {}): void => {
  // Touch devices use native inertial scrolling; only load Lenis on desktop fine-pointer devices.
  if (!reduced && finePointer) void smoothScroll();
  const bar = document.querySelector<HTMLElement>("[data-bar]");
  let scrolled: boolean | undefined;
  const onScroll = () => {
    const next = scrollY > 24;
    if (next === scrolled) return;
    scrolled = next;
    bar?.toggleAttribute("data-scrolled", next);
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  if (appOnHandheld && handheld) pointApp();
  else pointDownloads();
};
