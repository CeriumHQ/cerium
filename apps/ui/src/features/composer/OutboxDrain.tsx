import type { AccountState, AgentId, DeviceId, ThreadOverview } from "@cerium/protocol";
import { MachineRpcs } from "@cerium/rpc";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { RpcClient } from "effect/rpc";
import { useContext, useEffect } from "react";

import { accountAtom } from "../../backend/atoms.ts";
import { BackendUnreachable, localConnectionAtom, outboxProtocol } from "../../backend/client.ts";
import { WEB } from "../../backend/target.ts";
import { leadOf } from "../../backend/view.ts";
import { webAccount } from "../../web/accountStorage.ts";
import { reachOf } from "../account/model.ts";
import type { OutgoingMessage } from "./composerTypes.ts";
import { flushOutbox, INTERRUPTED, LOCAL_MACHINE, outboxAtom, inOwnersQueue, type Outbox } from "./outbox.ts";

export const outboxOwnerAtom = Atom.make((get) => {
  const account = AsyncResult.getOrElse(get(accountAtom), () => undefined);
  return account?._tag === "SignedIn" ? account.account.id : account?._tag === "SignedOut" ? null : undefined;
});

/** A desktop's own backend, or the exact live desktop of this account. */
export function destination(
  machine: string,
  owner: string | null,
  account: AccountState | undefined,
  local: boolean,
  web = WEB,
): { id?: DeviceId } | undefined {
  if (!account || account._tag === "SigningIn") return;
  if ((account._tag === "SignedIn" ? account.account.id : null) !== owner) return;
  if (!web && (machine === LOCAL_MACHINE || (account._tag === "SignedIn" && machine === account.deviceId)))
    return local ? {} : undefined;
  if (account._tag !== "SignedIn" || account.connection !== "online" || (!web && !local)) return;
  const device = account.devices.find(
    (each) => each.id === machine && each.kind === "desktop" && reachOf(each).kind === "reachable",
  );
  return device && { id: device.id };
}

/** Each thread's first message decides whether work on it can proceed. */
const pendingThreads = (outbox: Outbox, owner: string | null) => {
  const seen = new Set<string>();
  const pending = new Map<string, Set<string>>();
  for (const entry of outbox) {
    if (!inOwnersQueue(entry, owner)) continue;
    const key = `${entry.machine}/${entry.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (entry.status === "failed") continue;
    const threads = pending.get(entry.machine) ?? new Set<string>();
    pending.set(entry.machine, threads.add(entry.threadId));
  }
  return pending;
};

export async function drainMachine(
  registry: AtomRegistry.AtomRegistry,
  machine: string,
  owner: string | null,
  threads: ReadonlyArray<ThreadOverview>,
  ready: () => boolean,
  send: (id: AgentId, message: OutgoingMessage) => Promise<void>,
) {
  const pending = pendingThreads(registry.get(outboxAtom), owner).get(machine);
  if (!pending) return;
  for (const { thread, agents } of threads) {
    if (!pending.has(thread.id)) continue;
    if (!ready()) break;
    const lead = leadOf(agents);
    if (lead)
      await flushOutbox(registry, {
        machine,
        owner,
        threadId: thread.id,
        ready,
        send: (message) => send(lead.id, message),
      });
  }
}

/** One connection to `machine` that sends what its threads have waiting, while `ready` holds. */
const drainPass = (
  registry: AtomRegistry.AtomRegistry,
  machine: string,
  owner: string | null,
  device: DeviceId | undefined,
  ready: () => boolean,
) =>
  Effect.gen(function* () {
    let connected = false;
    const protocol = outboxProtocol(device).pipe(
      Layer.provide(
        Layer.succeed(RpcClient.ConnectionHooks, {
          onConnect: Effect.sync(() => {
            connected = true;
          }),
          onDisconnect: Effect.sync(() => {
            connected = false;
          }),
        }),
      ),
    );
    // Share the page's signed-in relay service while keeping this socket and client scoped to one pass.
    const context = yield* Layer.buildWithMemoMap(
      protocol,
      registry.get(Atom.runtime.memoMap),
      yield* Effect.scope,
    );
    const client = yield* RpcClient.make(MachineRpcs).pipe(Effect.provide(context));
    const threads = yield* client.ListThreads().pipe(Effect.timeout("20 seconds"));
    yield* Effect.promise(() =>
      drainMachine(
        registry,
        machine,
        owner,
        threads,
        () => connected && ready(),
        (agentId, message) =>
          Effect.runPromiseWith(context)(
            client.SendMessage({ agentId, ...message }).pipe(
              Effect.timeout("30 seconds"),
              Effect.mapError((error) =>
                error._tag === "CeriumError" ? error : new BackendUnreachable({ message: INTERRUPTED }),
              ),
            ),
          ),
      ),
    );
  }).pipe(Effect.scoped);

function Worker({
  machine,
  owner,
  device,
}: {
  machine: string;
  owner: string | null;
  device: DeviceId | undefined;
}) {
  const registry = useContext(RegistryContext);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ready = () => {
      const account = AsyncResult.getOrElse(registry.get(accountAtom), () => undefined);
      const route = destination(machine, owner, account, registry.get(localConnectionAtom) === "connected");
      return (
        active &&
        route !== undefined &&
        route.id === device &&
        (!WEB || (owner !== null && webAccount?.owns(owner) === true))
      );
    };
    const pass = drainPass(registry, machine, owner, device, ready);
    // A reachable computer may still be starting up, or its thread may not have a lead yet.
    const run = async () => {
      if (ready()) await Effect.runPromiseExit(pass);
      if (active) timer = setTimeout(run, 5000);
    };
    void run();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [registry, machine, owner, device]);
  return null;
}

/** Lives at the workspace, including its inbox. Only machines with work get a connection. */
export function OutboxDrain() {
  const outbox = useAtomValue(outboxAtom);
  const owner = useAtomValue(outboxOwnerAtom);
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), () => undefined);
  const local = useAtomValue(localConnectionAtom) === "connected";
  if (owner === undefined) return null;
  return [...pendingThreads(outbox, owner).keys()].map((machine) => {
    const route = destination(machine, owner, account, local);
    return route && <Worker key={machine} machine={machine} owner={owner} device={route.id} />;
  });
}
