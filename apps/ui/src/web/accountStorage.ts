import { savedAccountId, VaultError } from "@cerium/account";

import { WEB } from "../backend/target.ts";

const DEVICE = "cerium:device";
const PREFIX = "cerium:account:";
const INBOX = "cerium:account-threads";
const HISTORY = "cerium:thread-history";

// The old keys carry no owner. A signed-in upgrade can have another account's edits in them.
const workspaceKeys = new Set([
  "drafts",
  "draft-stamps",
  "tasks",
  "outbox",
  "machine",
  "session",
  "lastFolder",
  "seen",
  "pinnedThreads",
  "inboxScope",
  "githubTitles",
  "instruction-source",
  "terminalsOpen",
  "previewsOpen",
  "models",
]);

const workspaceKey = (key: string) =>
  (key.startsWith("cerium:") && workspaceKeys.has(key.split(":", 2)[1]!)) ||
  key.startsWith("cerium.setupGuess.");

const removeKeys = (storage: Storage, matches: (key: string) => boolean) => {
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key !== null && matches(key)) storage.removeItem(key);
  }
};

/**
 * What a vault failure tells the user, in the normal typed error channel: a full browser storage
 * apart from one that keeps nothing at all, and anything else as storage blocked. An error already
 * typed passes through.
 */
export const vaultFailure = (cause: unknown): VaultError => {
  if (cause instanceof VaultError) return cause;
  if (
    cause instanceof DOMException &&
    (cause.name === "QuotaExceededError" || cause.name === "NS_ERROR_DOM_QUOTA_REACHED")
  )
    return new VaultError({
      message: "This browser's site storage is full. Free some space and try signing in again.",
    });
  return new VaultError({
    message: "This browser keeps no data for Cerium's site, so it can't stay signed in. Allow site data.",
  });
};

/**
 * A document and its RPC clients belong to one sign-in. Completing a new sign-in opens a fresh
 * document, disposing keep-alive atoms, waiting RPCs, timers and any pending workspace effects.
 * Until navigation finishes, a stale document can neither acquire the next credential nor persist
 * its data under that account. Other tabs check the vault again when notified or resumed.
 */
export function pageAccount(local: Storage, tab: Storage, origin: string, reload: () => void) {
  let expected = local.getItem(DEVICE);
  const owner = savedAccountId(expected, origin);
  const prefix = owner === undefined ? undefined : `${PREFIX}${owner}:`;
  let active = owner !== undefined;
  let navigating = false;
  const current = () => !navigating && local.getItem(DEVICE) === expected;
  const refresh = () => {
    if (navigating || current()) return;
    navigating = true;
    reload();
  };

  removeKeys(local, workspaceKey);
  removeKeys(tab, workspaceKey);
  if (owner === undefined) {
    local.removeItem(INBOX);
    local.removeItem(HISTORY);
  }

  return {
    refresh,
    key(key: string) {
      if (key === HISTORY) return active && current() ? key : undefined;
      if (!workspaceKey(key)) return key;
      return active && prefix && current() ? prefix + key : undefined;
    },
    owns(account: string) {
      return active && owner === account && current();
    },
    read() {
      if (!current())
        throw new VaultError({
          message: "This browser's sign-in changed in another tab. Reload this page and try again.",
        });
      return expected ?? undefined;
    },
    write(next: string | undefined) {
      if (!current())
        throw new VaultError({
          message: "This browser's sign-in changed in another tab. Reload this page and try again.",
        });
      if (next === undefined) {
        local.removeItem(DEVICE);
        active = false;
        if (prefix !== undefined) {
          removeKeys(local, (key) => key.startsWith(prefix));
          removeKeys(tab, (key) => key.startsWith(prefix));
        }
        local.removeItem(INBOX);
        local.removeItem(HISTORY);
      } else {
        local.setItem(DEVICE, next);
        if (savedAccountId(next, origin) !== undefined && next !== expected) {
          navigating = true;
          reload();
          return false;
        }
      }
      expected = next ?? null;
      return true;
    },
  };
}

const openPage = ():
  | { readonly session: ReturnType<typeof pageAccount>; readonly error: undefined }
  | { readonly session: undefined; readonly error: VaultError } => {
  try {
    const session = pageAccount(localStorage, sessionStorage, location.origin, () => location.reload());
    window.addEventListener("storage", (event) => {
      if (event.key === null || event.key === DEVICE) session.refresh();
    });
    window.addEventListener("pageshow", session.refresh);
    document.addEventListener("visibilitychange", session.refresh);
    return { session, error: undefined };
  } catch (error) {
    // The sign-in gate reports browsers that block storage.
    return { session: undefined, error: vaultFailure(error) };
  }
};

const opened = WEB ? openPage() : undefined;
export const webAccount = opened?.session;
/** Why the page holds no sign-in session, when it doesn't: the gate shows it to the user. */
export const webAccountFailure = opened?.error;

export const storageKey = (key: string) => (WEB ? webAccount?.key(key) : key);
