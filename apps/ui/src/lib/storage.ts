import { storageKey } from "../web/accountStorage.ts";

// Remembered window preferences are a convenience only: storage failing must never break the app.

export const stored = (key: string): string | undefined => {
  try {
    const owned = storageKey(key);
    return owned === undefined ? undefined : (localStorage.getItem(owned) ?? undefined);
  } catch {
    return undefined;
  }
};

export const remember = (key: string, value: string): void => {
  try {
    const owned = storageKey(key);
    if (owned !== undefined) localStorage.setItem(owned, value);
  } catch {
    // Not remembered this time.
  }
};

/** Per-tab state survives a reload, and the desktop's main tab also keeps it through hibernation. */
export const storedForTab = (key: string): string | undefined => {
  try {
    const owned = storageKey(key);
    return owned === undefined
      ? undefined
      : (sessionStorage.getItem(owned) ?? window.cerium?.tabState?.(owned));
  } catch {
    return undefined;
  }
};

export const rememberForTab = (key: string, value: string): void => {
  try {
    const owned = storageKey(key);
    if (owned === undefined) return;
    sessionStorage.setItem(owned, value);
    window.cerium?.rememberTabState?.(owned, value);
  } catch {
    // Not remembered this time.
  }
};

export { storageKey };
