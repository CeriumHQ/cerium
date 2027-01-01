import { useSyncExternalStore } from "react";

export type Mode = "system" | "light" | "dark";

// The page's own attribute holds it, set before the first paint by layouts/Site.astro.
const heard = new Set<() => void>();
const listen = (tell: () => void) => {
  heard.add(tell);
  return () => void heard.delete(tell);
};
export function setMode(mode: Mode) {
  if (mode === "system") delete document.documentElement.dataset.mode;
  else document.documentElement.dataset.mode = mode;
  try {
    localStorage.setItem("cerium:mode", mode);
  } catch {
    // Kept for this page only.
  }
  for (const tell of heard) tell();
}
export const useMode = () =>
  useSyncExternalStore(
    listen,
    () => (document.documentElement.dataset.mode ?? "system") as Mode,
    () => "system" as Mode,
  );
