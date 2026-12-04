import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Effect } from "effect";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { accountAtom, accountDraftsAtom } from "../../backend/atoms.ts";
import { LocalBackend, localConnectionAtom } from "../../backend/client.ts";
import { draftsAtom, readStamps, revokeLostPreviews, writeStamps } from "./drafts.ts";
import { applyTaken, draftBatches, reconcileDrafts } from "./draftSync.ts";
import { accountSyncReady, runSyncRpc, syncWork, useSyncSnapshot } from "./syncWork.ts";

/** How long writing pauses before the latest edit goes to the account's other devices. */
const SEND_AFTER_MS = 600;

/**
 * Keeps the window's drafts in step with the account's other devices while signed in. `here` names
 * this computer in drafts of new threads it starts; none in the web client.
 *
 * Sending runs in a worker per account owner: a pass reads the latest local drafts, stamps and
 * cloud snapshot as they stand when it runs, so a retried pass never sends what a newer edit or a
 * take already settled, and a write the account may have heard is never lost to a captured batch.
 */
export function useDraftSync(signedIn: boolean, here: string | undefined) {
  const registry = useContext(RegistryContext);
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), () => undefined);
  const localConnection = useAtomValue(localConnectionAtom);
  const heardCloud = AsyncResult.getOrElse(useAtomValue(accountDraftsAtom), () => undefined);
  const drafts = useAtomValue(draftsAtom);
  const owner = signedIn && account?._tag === "SignedIn" ? account.account.id : undefined;
  const cloud = useSyncSnapshot(owner, heardCloud);
  const ready =
    owner !== undefined &&
    account?._tag === "SignedIn" &&
    account.connection === "online" &&
    localConnection === "connected" &&
    cloud?.ready === true;

  const workerRef = useRef<{ wake(): void; stop(): void } | undefined>(undefined);

  /**
   * One sending pass. Everything is re-read from the registry as it runs: a retry sees the drafts
   * and the cloud as they are then, not as the first attempt saw them. `attempted` holds keys a
   * live write went out for, so a later deletion still reaches the cloud when the write's answer
   * never came back; it empties as the cloud is heard knowing them, and as tombstones land.
   */
  const pass = useEffectEvent(async (owner: string, signal: AbortSignal, attempted: Set<string>) => {
    const live = () => {
      const heard = AsyncResult.getOrElse(registry.get(accountDraftsAtom), () => undefined);
      return accountSyncReady(registry, owner) && cloud?.ready === true && heard?.ready === true;
    };
    if (!live()) return;
    const current = AsyncResult.getOrElse(registry.get(accountDraftsAtom), () => undefined);
    if (current === undefined) return;
    const inCloud = new Set(current.drafts.map((entry) => entry.key));
    for (const key of [...attempted]) if (inCloud.has(key)) attempted.delete(key);
    const { send } = reconcileDrafts(registry.get(draftsAtom), readStamps(), current.drafts, here, attempted);
    for (const batch of draftBatches(send)) {
      if (!live() || signal.aborted) return;
      let sent: typeof batch = [];
      const done = await runSyncRpc(
        registry,
        LocalBackend.runtime,
        live,
        LocalBackend.use((client) =>
          Effect.suspend(() => {
            // Weighed as the call executes, not when the pass began: entries a newer edit or a
            // take since settled drop out rather than overwriting with a stale payload, and the
            // debounced pass that follows carries their newer version. A write is only claimed as
            // attempted once it really goes out.
            if (!live()) return Effect.void;
            const now = AsyncResult.getOrElse(registry.get(accountDraftsAtom), () => undefined);
            if (now?.ready !== true) return Effect.void;
            const fresh = reconcileDrafts(
              registry.get(draftsAtom),
              readStamps(),
              now.drafts,
              here,
              attempted,
            ).send;
            const stamps = new Map(fresh.map((entry) => [entry.key, entry.updatedAt]));
            const entries = batch.filter((entry) => stamps.get(entry.key) === entry.updatedAt);
            if (entries.length === 0) return Effect.void;
            for (const entry of entries) if (entry.draft !== undefined) attempted.add(entry.key);
            sent = entries;
            return client("SaveDrafts", { drafts: entries });
          }),
        ),
        signal,
      );
      if (!done || !live()) return;
      for (const entry of sent) if (entry.draft === undefined) attempted.delete(entry.key);
    }
  });

  /** Takes the cloud's newer edits at once, newest winning, stamps written before the store moves. */
  const takeFromCloud = useEffectEvent((owner: string) => {
    if (!accountSyncReady(registry, owner) || cloud?.ready !== true) return;
    const current = AsyncResult.getOrElse(registry.get(accountDraftsAtom), () => undefined);
    if (current?.ready !== true) return;
    const { take } = reconcileDrafts(registry.get(draftsAtom), readStamps(), current.drafts, here);
    if (take.length === 0) return;
    // Stamped first, so the drafts' own writer sees nothing of its own to stamp.
    writeStamps({ ...readStamps(), ...Object.fromEntries(take.map(({ key, stamp }) => [key, stamp])) });
    const draftsNow = registry.get(draftsAtom);
    const taken = applyTaken(draftsNow, take);
    revokeLostPreviews(draftsNow, taken);
    registry.set(draftsAtom, taken);
  });

  // The worker belongs to one account owner: signing out or switching accounts stops it, its queue
  // and its write tracking with it, and nothing carries over to the next.
  useLayoutEffect(() => {
    if (owner === undefined) return;
    const attempted = new Set<string>();
    const worker = syncWork((signal) => pass(owner, signal, attempted), "Draft sync failed");
    workerRef.current = worker;
    return () => {
      worker.stop();
      if (workerRef.current === worker) workerRef.current = undefined;
    };
  }, [owner, registry, here]);

  // What the cloud says is taken at once — its own updates never wake the worker, so a save's ack
  // doesn't restart the retry budget.
  useEffect(() => {
    if (owner !== undefined && ready) takeFromCloud(owner);
  }, [owner, ready, cloud]);

  // Becoming ready, and the network coming back, each ask for a pass now. The worker is captured
  // when the effect runs: a timer or event outliving it wakes a worker that stopped, which ignores
  // it — never its replacement under a new owner.
  useEffect(() => {
    if (owner === undefined) return;
    const worker = workerRef.current;
    if (ready) worker?.wake();
    const wake = () => worker?.wake();
    window.addEventListener("online", wake);
    return () => window.removeEventListener("online", wake);
  }, [owner, ready, registry, here]);

  // What's written here goes once writing pauses.
  useEffect(() => {
    if (owner === undefined) return;
    const worker = workerRef.current;
    const timer = setTimeout(() => worker?.wake(), SEND_AFTER_MS);
    return () => clearTimeout(timer);
  }, [owner, drafts, registry, here]);
}

/**
 * `useDraftSync` in a component of its own, which renders nothing: the drafts change with every key
 * typed, and a component that reads them renders again for each.
 */
export function DraftSync({ signedIn, here }: { signedIn: boolean; here: string | undefined }) {
  useDraftSync(signedIn, here);
  return null;
}
