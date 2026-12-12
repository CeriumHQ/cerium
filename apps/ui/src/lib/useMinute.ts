import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;
const listeners = new Set<() => void>();
let currentMinute = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

const subscribe = (listener: () => void) => {
  if (listeners.size === 0) currentMinute = Date.now();
  listeners.add(listener);
  if (timer === undefined) {
    timer = setInterval(() => {
      currentMinute = Date.now();
      for (const notify of listeners) notify();
    }, MINUTE_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
};

const getSnapshot = () => currentMinute;

/** The time now, read again every minute via a single shared timer across all subscribers. */
export function useMinute() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
