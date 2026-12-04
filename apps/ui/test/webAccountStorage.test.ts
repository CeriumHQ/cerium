// @vitest-environment happy-dom
import { VaultError } from "@cerium/account";
import { beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { locks } from "node:worker_threads";
import { AtomRegistry } from "effect/reactivity";

import { draftsAtom } from "../src/features/composer/drafts.ts";
import { enqueue, flushOutbox, outboxAtom, queueMessage } from "../src/features/composer/outbox.ts";
import { addTask, tasksAtom } from "../src/features/tasks/tasks.ts";
import * as storage from "../src/web/accountStorage.ts";
import { historyKey, saveThreadHistory } from "../src/web/threadHistory.ts";

import { pageAccount, vaultFailure } from "../src/web/accountStorage.ts";

const origin = "https://relay.example";
const linked = (id: string) =>
  JSON.stringify({
    relayUrl: origin,
    credential: `cer1.${id}.phone.secret`,
    deviceId: "phone",
    account: { id },
  });
const open = (reload = vi.fn<() => void>()) => pageAccount(localStorage, sessionStorage, origin, reload);
const keys = [
  "drafts",
  "draft-stamps",
  "tasks",
  "outbox",
  "machine",
  "lastFolder:desk",
  "seen",
  "pinnedThreads",
  "githubTitles",
].map((name) => `cerium:${name}`);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("cerium:theme", "dark");
  localStorage.setItem("cerium:installation", "installed");
  localStorage.setItem("cerium:device", linked("Alice"));
});

describe("the web account owning a document", () => {
  it("discards ownerless upgrade data and restores edits from the same account after reload", () => {
    for (const key of keys) localStorage.setItem(key, "unknown owner");
    sessionStorage.setItem("cerium:session", "unknown owner");
    const page = open();
    for (const key of keys) {
      expect(localStorage.getItem(key)).toBeNull();
      localStorage.setItem(page.key(key)!, "Alice");
    }
    const refreshed = open();
    for (const key of keys) expect(localStorage.getItem(refreshed.key(key)!)).toBe("Alice");
    expect(sessionStorage.getItem("cerium:session")).toBeNull();
    expect(localStorage.getItem("cerium:theme")).toBe("dark");
    expect(localStorage.getItem("cerium:installation")).toBe("installed");
  });

  it("clears the outgoing workspace on sign-out and blocks a late save and stale credential rejection", () => {
    const reload = vi.fn<() => void>();
    const alice = open(reload);
    const otherTab = open(reload);
    for (const key of keys) localStorage.setItem(alice.key(key)!, "Alice");
    sessionStorage.setItem(alice.key("cerium:session")!, "Alice thread");
    localStorage.setItem("cerium:account-threads", "Alice inbox");
    localStorage.setItem("cerium:thread-history", "Alice history");
    expect(alice.write(undefined)).toBe(true);
    expect(localStorage.length).toBe(2);
    expect(localStorage.getItem("cerium:thread-history")).toBeNull();
    expect(localStorage.getItem("cerium:account-threads")).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(alice.owns("Alice")).toBe(false);
    expect(alice.key("cerium:drafts")).toBeUndefined();
    expect(alice.write(linked("Bev"))).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    // Even before the browser delivers the storage event, neither old document can read Bev's
    // credential or undo her sign-in when its own in-flight work finishes.
    for (const stale of [alice, otherTab]) {
      for (const act of [() => stale.read(), () => stale.write(undefined)]) {
        expect(act).toThrow(VaultError);
        expect(act).toThrow("This browser's sign-in changed in another tab. Reload this page and try again.");
      }
      expect(stale.key("cerium:outbox")).toBeUndefined();
    }
    const bev = open();
    expect(bev.read()).toBe(linked("Bev"));
    for (const key of keys) expect(localStorage.getItem(bev.key(key)!)).toBeNull();
  });

  it("keeps real draft, task and outbox atoms owned across reloads and cross-tab edits", () => {
    const alice = open();
    const key = vi.spyOn(storage, "storageKey").mockImplementation((name) => alice.key(name));
    const first = AtomRegistry.make();
    const segments = [{ kind: "text" as const, text: "Alice draft" }];
    first.set(draftsAtom, { sameThread: { segments, attachments: [] } });
    first.set(tasksAtom, addTask({}, "Alice task", 1));
    first.set(
      outboxAtom,
      enqueue(
        [],
        { machine: "desk", threadId: "sameThread" },
        { text: "Alice queue", attachments: [], mentions: [] },
        segments,
      )[0],
    );
    first.dispose();

    const reload = AtomRegistry.make();
    expect(reload.get(draftsAtom)["sameThread"]?.segments).toEqual(segments);
    expect(Object.values(reload.get(tasksAtom))).toHaveLength(1);
    expect(reload.get(outboxAtom)[0]?.text).toBe("Alice queue");
    const oldDraft = alice.key("cerium:drafts")!;
    const oldEntries = localStorage.getItem(oldDraft);
    localStorage.setItem("cerium:device", linked("Bev"));
    saveThreadHistory(historyKey("Alice", "desk", "sameThread"), []);
    expect(localStorage.getItem("cerium:thread-history")).toBeNull();
    // The old registry still lives until the browser's storage event arrives.
    reload.set(tasksAtom, addTask({}, "Alice's late edit", 2));
    reload.dispose();
    const bev = open();
    key.mockImplementation((name) => bev.key(name));
    const next = AtomRegistry.make();
    expect(next.get(draftsAtom)).toEqual({});
    expect(next.get(tasksAtom)).toEqual({});
    expect(next.get(outboxAtom)).toEqual([]);
    window.dispatchEvent(new StorageEvent("storage", { key: oldDraft, newValue: oldEntries }));
    expect(next.get(draftsAtom)).toEqual({});
    next.dispose();
  });

  it("stops a live drain when another tab switches sign-ins before the first acknowledgement", async () => {
    const alice = open();
    vi.spyOn(storage, "storageKey").mockImplementation((name) => alice.key(name));
    const registry = AtomRegistry.make();
    vi.spyOn(navigator, "locks", "get").mockReturnValue(locks as LockManager);
    const target = { owner: "Alice", machine: "desk", threadId: "sameThread" };
    for (const text of ["first", "second"])
      await queueMessage(registry, target, { text, mentions: [], attachments: [] }, []);
    const send = vi.fn<() => Promise<void>>(async () => {
      localStorage.setItem("cerium:device", linked("Bev"));
    });
    await flushOutbox(registry, { ...target, send });
    expect(send).toHaveBeenCalledOnce();
    const bev = open();
    expect(localStorage.getItem(bev.key("cerium:outbox")!)).toBeNull();
    registry.dispose();
  });

  it("isolates a direct account switch and reloads a suspended tab only once", () => {
    const reload = vi.fn<() => void>();
    const alice = open(reload);
    for (const key of keys) localStorage.setItem(alice.key(key)!, "private");
    sessionStorage.setItem(alice.key("cerium:session")!, "private");
    localStorage.setItem("cerium:device", linked("Bev"));
    const bev = open();
    for (const key of keys) {
      expect(localStorage.getItem(bev.key(key)!)).toBeNull();
      expect(alice.key(key)).toBeUndefined();
    }
    expect(sessionStorage.getItem(bev.key("cerium:session")!)).toBeNull();
    alice.refresh();
    alice.refresh();
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing", null],
    ["pending", '{"_tag":"Pending"}'],
    ["malformed", "{"],
    ["different relay", linked("Alice").replace(origin, "https://other.example")],
    ["mismatched profile", linked("Alice").replace("cer1.Alice.", "cer1.Bev.")],
    ["mismatched device", linked("Alice").replace(".phone.", ".other.")],
  ])("gives a %s sign-in no workspace", (_, saved) => {
    if (saved === null) localStorage.removeItem("cerium:device");
    else localStorage.setItem("cerium:device", saved!);
    const page = open();
    expect(page.owns("Alice")).toBe(false);
    for (const key of keys) expect(page.key(key)).toBeUndefined();
  });
});

describe("vaultFailure", () => {
  it("passes an already typed error through", () => {
    const typed = new VaultError({ message: "typed" });
    expect(vaultFailure(typed)).toBe(typed);
  });

  it("maps a full browser storage apart from a blocked one", () => {
    for (const name of ["QuotaExceededError", "NS_ERROR_DOM_QUOTA_REACHED"]) {
      const error = new DOMException("full", name);
      const failure = vaultFailure(error);
      expect(failure).toBeInstanceOf(VaultError);
      expect(failure.message).toBe(
        "This browser's site storage is full. Free some space and try signing in again.",
      );
    }
  });

  it("maps a blocked or throwing storage to the site data message", () => {
    for (const cause of [new DOMException("denied", "SecurityError"), new Error("anything"), undefined]) {
      const failure = vaultFailure(cause);
      expect(failure).toBeInstanceOf(VaultError);
      expect(failure.message).toBe(
        "This browser keeps no data for Cerium's site, so it can't stay signed in. Allow site data.",
      );
    }
  });
});
