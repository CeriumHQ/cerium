import type { Pair } from "./pictures";
import { useSyncExternalStore } from "react";
import { useMode } from "../shell/theme";

const query = "(prefers-color-scheme: dark)";
const listen = (tell: () => void) => {
  const media = matchMedia(query);
  media.addEventListener("change", tell);
  return () => media.removeEventListener("change", tell);
};

/** Whether the page is dark now. `undefined` until it is known, which is after the page has woken up. */
export function useDark(): boolean | undefined {
  const mode = useMode();
  const system = useSyncExternalStore<boolean | undefined>(
    listen,
    () => matchMedia(query).matches,
    () => undefined,
  );
  return system === undefined ? undefined : mode === "system" ? system : mode === "dark";
}

/** Both, and `now` the one of them that shows, once that is known. */
export function useWorn(pair: Pair) {
  const dark = useDark();
  return { ...pair, now: dark === undefined ? undefined : dark ? pair.dark : pair.light };
}
