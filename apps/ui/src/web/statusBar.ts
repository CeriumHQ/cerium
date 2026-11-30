// Installed on an iPhone's Home Screen, the page starts below an opaque status bar, which iOS paints in
// the page's theme colour. That colour follows the theme and palette chosen in Cerium, so the bar reads
// as the top of the window: its glass over the backdrop, as one solid colour.

/** The window's glass over its backdrop, which is what the top bar under the status bar shows. */
const WINDOW = "color-mix(in srgb, var(--window) calc(var(--window-alpha) * 100%), var(--backdrop))";

const channel = (value: number) =>
  Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");

/**
 * A computed colour as `#rrggbb`, the form every browser takes for a theme colour. Computed colours
 * come as `rgb(r, g, b)` or, from `color-mix(in srgb, …)`, `color(srgb r g b)` with 0-1 channels.
 */
export const hexOf = (computed: string): string | undefined => {
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(computed);
  if (rgb)
    return `#${rgb
      .slice(1, 4)
      .map((part) => channel(Number(part)))
      .join("")}`;
  const srgb = /^color\(\s*srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)/i.exec(computed);
  if (srgb)
    return `#${srgb
      .slice(1, 4)
      .map((part) => channel(Number(part) * 255))
      .join("")}`;
  return undefined;
};

/**
 * Keeps the page's theme colour the window's own, through changes to the mode and the palette.
 * Returns what stops it following.
 */
export const followThemeColor = (): (() => void) => {
  // Reads the tokens the page is styled with now.
  const probe = document.createElement("div");
  probe.hidden = true;
  probe.style.backgroundColor = WINDOW;
  document.body.append(probe);

  let current: string | undefined;
  const update = () => {
    const colour = hexOf(getComputedStyle(probe).backgroundColor);
    if (colour === undefined || colour === current) return;
    current = colour;
    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    if (metas.length === 0) {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = colour;
      document.head.append(meta);
    }
    // Both of the page's light and dark ones, since the mode is Cerium's choice, not the phone's.
    for (const meta of metas) meta.content = colour;
  };
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme", "data-palette"] });
  update();
  return () => {
    observer.disconnect();
    probe.remove();
  };
};
