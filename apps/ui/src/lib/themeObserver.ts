/**
 * Shared MutationObserver for theme-related attributes on `document.documentElement`.
 * Keeps one observer active regardless of how many diagrams, artifacts, or terminals mount.
 */
const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;

export const subscribeThemeAttributes = (onChange: () => void): (() => void) => {
  listeners.add(onChange);
  if (observer === undefined && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    observer = new MutationObserver(() => {
      for (const listener of listeners) listener();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-palette", "data-desktop"],
    });
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && observer !== undefined) {
      observer.disconnect();
      observer = undefined;
    }
  };
};
