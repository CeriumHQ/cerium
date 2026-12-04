import { Effect, type Context } from "effect";
import { AsyncResult, AtomRegistry, type Atom } from "effect/reactivity";
import { useState } from "react";

import { accountAtom } from "../../backend/atoms.ts";
import { localConnectionAtom } from "../../backend/client.ts";
import { WEB } from "../../backend/target.ts";
import { webAccount } from "../../web/accountStorage.ts";

// The drafts, tasks and task-mirror syncs share one shape of worker: woken when there may be
// something to send, running one pass at a time, retrying a failed pass a few times with growing
// waits, and quiet until woken again once those run out. A wake always means one latest pass: it
// cuts short any wait, and one arriving mid-pass runs one more when it ends, so passes never
// overlap and nothing sends twice what coalesced into one.

/** The waits before a failed pass runs again, in milliseconds; it runs at most once plus these. */
export const RETRY_DELAYS: ReadonlyArray<number> = [600, 1200, 2400];

/**
 * A sync worker: `wake` asks for a pass, `stop` ends it for good. A pass that throws is retried
 * with the waits of `RETRY_DELAYS`; once they are spent the failure is reported once, under
 * `diagnostic` and without payloads, and the worker idles until the next wake.
 */
export function syncWork(
  run: (signal: AbortSignal) => Promise<void>,
  diagnostic: string,
): { wake(): void; stop(): void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let queued = false;
  let stopped = false;
  let retries = 0;

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = (ms: number) => {
    clear();
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      void execute();
    }, ms);
  };

  const execute = async () => {
    if (stopped || running) return;
    running = true;
    let failure: unknown;
    let failed = false;
    try {
      await run(controller.signal);
    } catch (error) {
      failed = true;
      failure = error;
    }
    running = false;
    if (stopped) return;
    // A wake mid-pass wins over any wait the pass left: one latest pass, on a fresh budget.
    if (queued) {
      queued = false;
      retries = 0;
      schedule(0);
      return;
    }
    if (!failed) {
      retries = 0;
      return;
    }
    if (retries < RETRY_DELAYS.length) {
      const wait = RETRY_DELAYS[retries]!;
      retries += 1;
      schedule(wait);
    } else {
      console.warn(diagnostic, failure);
    }
  };

  return {
    wake() {
      if (stopped) return;
      clear();
      retries = 0;
      if (running) {
        queued = true;
      } else {
        schedule(0);
      }
    },
    stop() {
      stopped = true;
      queued = false;
      clear();
      controller.abort();
    },
  };
}

/**
 * One cancellable RPC pass against an atom runtime: resolves the runtime's context from the
 * registry, then runs `rpc` with it only while `ready` still holds — a pass that finds the window
 * no longer ready is a no-op and answers `false`. Fails after 15 seconds, so a pass that hangs
 * counts as a failure the worker can retry, and is interrupted with `signal`.
 */
export const runSyncRpc = <R, E>(
  registry: AtomRegistry.AtomRegistry,
  runtime: Atom.Atom<AsyncResult.AsyncResult<Context.Context<R>, never>>,
  ready: () => boolean,
  rpc: Effect.Effect<void, E, R>,
  signal: AbortSignal,
): Promise<boolean> =>
  Effect.runPromise(
    AtomRegistry.getResult(registry, runtime).pipe(
      Effect.flatMap((context) =>
        Effect.suspend(() =>
          ready() ? rpc.pipe(Effect.provide(context), Effect.as(true)) : Effect.succeed(false),
        ),
      ),
      Effect.timeout("15 seconds"),
    ),
    { signal },
  );

/**
 * Whether an account-sync pass for `owner` may touch the cloud right now: the registry still shows
 * that owner signed in and online with the backend socket connected, and — in a browser — this tab
 * still owning the account's document. Read at the moment of acting, never captured.
 */
export const accountSyncReady = (registry: AtomRegistry.AtomRegistry, owner: string): boolean => {
  const state = AsyncResult.getOrElse(registry.get(accountAtom), () => undefined);
  return (
    state?._tag === "SignedIn" &&
    state.account.id === owner &&
    state.connection === "online" &&
    registry.get(localConnectionAtom) === "connected" &&
    (!WEB || webAccount?.owns(owner) === true)
  );
};

/**
 * A watched cloud snapshot fenced to the account owner it was heard under. The watch isn't
 * owner-tagged: on a direct sign-in switch from A to B it can still yield A's last object, which
 * must not be consumed as B's. This hook blocks the previous owner's last observed object by exact
 * identity across the switch — answering `undefined` while it is what the watch shows — until a
 * replacement object arrives under the new owner (an `undefined` snapshot is no replacement).
 * Signing out hands nothing downstream either. Tracked in render state rather than a ref, so a
 * mid-render switch already answers `undefined` for the shared stale object.
 */
export function useSyncSnapshot<A>(owner: string | undefined, snapshot: A | undefined): A | undefined {
  const [state, setState] = useState(() => ({
    owner,
    snapshot,
    previousOwner: owner,
    previousSnapshot: snapshot,
    blocked: undefined as A | undefined,
  }));
  let { previousOwner, previousSnapshot, blocked } = state;
  if (!Object.is(state.owner, owner) || !Object.is(state.snapshot, snapshot)) {
    if (owner !== undefined) {
      if (owner !== previousOwner) {
        blocked = previousSnapshot;
        previousOwner = owner;
      }
      previousSnapshot = snapshot;
      if (snapshot !== undefined && blocked !== undefined && !Object.is(snapshot, blocked)) {
        blocked = undefined;
      }
    }
    setState({ owner, snapshot, previousOwner, previousSnapshot, blocked });
  }
  if (owner === undefined || snapshot === undefined) return undefined;
  if (blocked !== undefined && Object.is(snapshot, blocked)) return undefined;
  return snapshot;
}
