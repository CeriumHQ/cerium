import { byteBatches, jsonBytes, type TaskEntry } from "@cerium/protocol";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Effect } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { accountAtom, accountTasksAtom, agentTaskEventsAtom } from "../../backend/atoms.ts";
import {
  Backend,
  connectionAtom,
  connectionEpochAtom,
  LocalBackend,
  localConnectionAtom,
} from "../../backend/client.ts";
import { machineAtom } from "../../backend/machine.ts";
import { WEB } from "../../backend/target.ts";
import { webAccount } from "../../web/accountStorage.ts";
import { accountSyncReady, runSyncRpc, syncWork, useSyncSnapshot } from "../composer/syncWork.ts";
import { applyTaken, reconcileTasks, tasksAtom, type TaskStore } from "./tasks.ts";

/** How long editing pauses before the latest edit goes to the account's other devices. */
const SEND_AFTER_MS = 600;

/** No agent events yet; one constant, so an idle window doesn't render for a fresh Map each time. */
const NO_AGENT_EVENTS: ReadonlyMap<string, TaskEntry> = new Map();

/**
 * Keeps the window's tasks in step with the account's other devices while signed in: what the
 * account holds newer is taken, and what's newer here is sent. Keeps the machine's agents' tools
 * (`list_tasks` and so on) reading this window's list: what it holds is mirrored out once writing
 * pauses, and what an agent added or removed (a `UserTasksChanged` event) is merged in here,
 * newest-wins. Renders nothing.
 *
 * Both directions run in workers that read the registry as each pass runs: a retried pass sends
 * the list as it stands then, never a captured copy. The mirror's readiness is the machine
 * connection alone — a signed-out desktop's agents still read its window's list.
 */
export function TaskSync({ signedIn }: { signedIn: boolean }) {
  const registry = useContext(RegistryContext);
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), () => undefined);
  const localConnection = useAtomValue(localConnectionAtom);
  const heardCloud = AsyncResult.getOrElse(useAtomValue(accountTasksAtom), () => undefined);
  const tasks = useAtomValue(tasksAtom);
  const fromAgents = AsyncResult.getOrElse(useAtomValue(agentTaskEventsAtom), () => NO_AGENT_EVENTS);
  const connection = useAtomValue(connectionAtom);
  const epoch = useAtomValue(connectionEpochAtom);
  const machine = useAtomValue(machineAtom);
  const owner = signedIn && account?._tag === "SignedIn" ? account.account.id : undefined;
  const machineId = machine?.id;
  const cloud = useSyncSnapshot(owner, heardCloud);
  const ready =
    owner !== undefined &&
    account?._tag === "SignedIn" &&
    account.connection === "online" &&
    localConnection === "connected" &&
    cloud?.ready === true;

  const syncRef = useRef<{ wake(): void; stop(): void } | undefined>(undefined);
  const mirrorRef = useRef<{ wake(): void; stop(): void } | undefined>(undefined);
  /** The last mirror that landed, keyed to its scope: another epoch, machine or owner re-mirrors. */
  const mirroredRef = useRef<
    { epoch: number; machine: string | undefined; owner: string | undefined; snapshot: TaskStore } | undefined
  >(undefined);

  /** One account-sync pass; see `useDraftSync`'s, whose shape this shares. */
  const pass = useEffectEvent(async (owner: string, signal: AbortSignal, attempted: Set<string>) => {
    const live = () => {
      const heard = AsyncResult.getOrElse(registry.get(accountTasksAtom), () => undefined);
      return accountSyncReady(registry, owner) && cloud?.ready === true && heard?.ready === true;
    };
    if (!live()) return;
    const current = AsyncResult.getOrElse(registry.get(accountTasksAtom), () => undefined);
    if (current === undefined) return;
    const inCloud = new Set(current.tasks.map((entry) => entry.id));
    for (const id of [...attempted]) if (inCloud.has(id)) attempted.delete(id);
    const { send } = reconcileTasks(registry.get(tasksAtom), current.tasks, attempted);
    for (const batch of byteBatches(send, jsonBytes, 768_000)) {
      if (!live() || signal.aborted) return;
      let sent: typeof batch = [];
      const done = await runSyncRpc(
        registry,
        LocalBackend.runtime,
        live,
        LocalBackend.use((client) =>
          Effect.suspend(() => {
            // Weighed as the call executes, not when the pass began; see `useDraftSync`'s pass.
            if (!live()) return Effect.void;
            const now = AsyncResult.getOrElse(registry.get(accountTasksAtom), () => undefined);
            if (now?.ready !== true) return Effect.void;
            const fresh = reconcileTasks(registry.get(tasksAtom), now.tasks, attempted).send;
            const stamps = new Map(fresh.map((entry) => [entry.id, entry.updatedAt]));
            const entries = batch.filter((entry) => stamps.get(entry.id) === entry.updatedAt);
            if (entries.length === 0) return Effect.void;
            for (const entry of entries) if (entry.task !== undefined) attempted.add(entry.id);
            sent = entries;
            return client("SaveTasks", { tasks: entries });
          }),
        ),
        signal,
      );
      if (!done || !live()) return;
      for (const entry of sent) if (entry.task === undefined) attempted.delete(entry.id);
    }
  });

  /**
   * One mirror pass onto the machine the window drives. The store is read and the dedup weighed as
   * the send itself runs, never when the pass began, and what landed is remembered under its
   * epoch, machine and owner so the first debounce of the same scope doesn't send it again while
   * another scope's success can never count for this one. `owner` is the account owner captured
   * when the worker was made — possibly none on a signed-out desktop — and the pass dies the
   * moment the live account is anyone else's.
   */
  const mirrorPass = useEffectEvent(
    async (owner: string | undefined, machine: string | undefined, epoch: number, signal: AbortSignal) => {
      const live = () => {
        if (registry.get(connectionAtom) !== "connected") return false;
        if (registry.get(connectionEpochAtom) !== epoch) return false;
        if (registry.get(machineAtom)?.id !== machine) return false;
        const state = AsyncResult.getOrElse(registry.get(accountAtom), () => undefined);
        const liveOwner = state?._tag === "SignedIn" ? state.account.id : undefined;
        if (liveOwner !== owner) return false;
        if (WEB && (owner === undefined || webAccount?.owns(owner) !== true)) return false;
        return true;
      };
      if (!live()) return;
      let sent: TaskStore | undefined;
      const done = await runSyncRpc(
        registry,
        Backend.runtime,
        live,
        Backend.use((client) =>
          Effect.suspend(() => {
            if (!live()) return Effect.void;
            const snapshot = registry.get(tasksAtom);
            const mirrored = mirroredRef.current;
            if (
              mirrored !== undefined &&
              mirrored.epoch === epoch &&
              mirrored.machine === machine &&
              mirrored.owner === owner &&
              mirrored.snapshot === snapshot
            ) {
              return Effect.void;
            }
            sent = snapshot;
            return client("SyncUserTasks", { tasks: Object.values(snapshot) });
          }),
        ),
        signal,
      );
      if (!done || signal.aborted || !live() || sent === undefined) return;
      mirroredRef.current = { epoch, machine, owner, snapshot: sent };
    },
  );

  /** Takes the account's newer entries at once, newest winning. */
  const takeFromCloud = useEffectEvent((owner: string) => {
    if (!accountSyncReady(registry, owner) || cloud?.ready !== true) return;
    const current = AsyncResult.getOrElse(registry.get(accountTasksAtom), () => undefined);
    if (current?.ready !== true) return;
    const { take } = reconcileTasks(registry.get(tasksAtom), current.tasks);
    if (take.length > 0) registry.set(tasksAtom, applyTaken(registry.get(tasksAtom), take));
  });

  /** Takes an agent's entries that are newer than what the window holds; the rest is old news. */
  const takeFromAgents = useEffectEvent((entries: ReadonlyMap<string, TaskEntry>) => {
    const local = registry.get(tasksAtom);
    const take = [...entries.values()].filter((entry) => entry.updatedAt > (local[entry.id]?.updatedAt ?? 0));
    if (take.length > 0) registry.set(tasksAtom, applyTaken(local, take));
  });

  // The account worker belongs to one owner and never outlives it.
  useLayoutEffect(() => {
    if (owner === undefined) return;
    const attempted = new Set<string>();
    const worker = syncWork((signal) => pass(owner, signal, attempted), "Task sync failed");
    syncRef.current = worker;
    return () => {
      worker.stop();
      if (syncRef.current === worker) syncRef.current = undefined;
    };
  }, [owner, registry]);

  // The mirror worker belongs to one connected epoch on one machine under one account owner: a
  // reconnect, a machine switch or a sign-in change starts it afresh, and the first pass of an
  // epoch mirrors the list whole at once. Neither mounting nor a connecting or unreachable epoch
  // mirrors anything.
  useLayoutEffect(() => {
    if (connection !== "connected") return;
    const worker = syncWork((signal) => mirrorPass(owner, machineId, epoch, signal), "Task mirror failed");
    mirrorRef.current = worker;
    worker.wake();
    return () => {
      worker.stop();
      if (mirrorRef.current === worker) mirrorRef.current = undefined;
    };
  }, [connection, epoch, machineId, owner, registry]);

  // What the account says is taken at once, then what agents say — both before the mirror reads.
  useEffect(() => {
    if (owner !== undefined && ready) takeFromCloud(owner);
  }, [owner, ready, cloud]);
  useEffect(() => {
    takeFromAgents(fromAgents);
  }, [fromAgents]);

  // Becoming ready asks for a pass now. The worker is captured when the effect runs: waking one
  // that since stopped is a no-op, and its replacement under a new owner is never woken by it.
  useEffect(() => {
    if (owner === undefined) return;
    const worker = syncRef.current;
    if (ready) worker?.wake();
  }, [owner, ready, registry]);

  // The network coming back asks both workers for a pass, signed in or not: the mirror's
  // readiness is the machine connection, which a browser `online` event can restore.
  useEffect(() => {
    const wake = () => {
      syncRef.current?.wake();
      mirrorRef.current?.wake();
    };
    window.addEventListener("online", wake);
    return () => window.removeEventListener("online", wake);
  }, [registry]);

  // What's written here goes once writing pauses.
  useEffect(() => {
    const sync = syncRef.current;
    const mirror = mirrorRef.current;
    const timer = setTimeout(() => {
      sync?.wake();
      mirror?.wake();
    }, SEND_AFTER_MS);
    return () => clearTimeout(timer);
  }, [owner, tasks, registry]);
  return null;
}
