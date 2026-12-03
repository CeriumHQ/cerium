import type { AccountState, DeviceId, DeviceInfo } from "@cerium/protocol";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { reachOf } from "../features/account/model.ts";
import { remember, stored } from "../lib/storage.ts";
import { WEB } from "./target.ts";

// The machine the active thread or draft runs on: this computer, or another desktop of the
// account, reached through this computer's backend and the relay. Every RPC but the account's goes
// there; opening a thread drives its home machine, and creating a new thread defaults to the
// device the user picked last.

/** The desktop the web client drove last (kept for older sessions). */
const LAST_MACHINE_KEY = "cerium:machine";
/** The device the user last picked when creating a new thread (`"local"` for this computer). */
const NEW_THREAD_MACHINE_KEY = "cerium:newThreadMachine";
const LOCAL_MACHINE_CHOICE = "local";

export interface DrivenMachine {
  readonly id: DeviceId;
  readonly name: string;
}

/** The other machine the window drives, or none for this computer. */
export const machineAtom = Atom.make<DrivenMachine | undefined>(undefined).pipe(Atom.keepAlive);

let driving: DrivenMachine | undefined;
const listeners = new Set<() => void>();

/** For code outside React: the machine driven right now. */
export const drivenMachine = () => driving;

/** Switches the window to another machine, or back to this computer with none. */
export const driveMachine = (registry: AtomRegistry.AtomRegistry, machine: DrivenMachine | undefined) => {
  if (machine?.id === driving?.id) return;
  driving = machine;
  if (WEB && machine !== undefined) remember(LAST_MACHINE_KEY, machine.id);
  registry.set(machineAtom, machine);
  for (const listener of listeners) listener();
};

/** Calls back whenever the driven machine changes; returns how to stop. */
export const onMachineChange = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** A per-machine name for something the window remembers, such as the last folder. */
export const machineKey = (key: string, machine: DrivenMachine | undefined) =>
  machine === undefined ? key : `${key}:${machine.id}`;

/** Remembers the device the user picked for a new thread (`undefined` for this computer). */
export const rememberNewThreadMachine = (id: DeviceId | undefined) => {
  remember(NEW_THREAD_MACHINE_KEY, id ?? LOCAL_MACHINE_CHOICE);
  if (WEB && id !== undefined) remember(LAST_MACHINE_KEY, id);
};

/**
 * The default machine for a new thread, from the user's latest choice:
 * - On desktop: the chosen desktop when it's reachable, else this computer (`undefined`).
 * - On web: the chosen desktop when it's reachable, else the last driven or first reachable desktop.
 */
export const preferredNewThreadMachine = (
  account: AccountState,
  web: boolean = WEB,
): DrivenMachine | undefined => {
  if (account._tag !== "SignedIn") return undefined;
  const saved = stored(NEW_THREAD_MACHINE_KEY) ?? (web ? stored(LAST_MACHINE_KEY) : undefined);
  const reachable = account.devices.filter(
    (device) =>
      device.kind === "desktop" &&
      (web || device.id !== account.deviceId) &&
      reachOf(device).kind === "reachable",
  );
  if (!web) {
    if (saved === undefined || saved === LOCAL_MACHINE_CHOICE || saved === account.deviceId) {
      return undefined;
    }
    const pick = reachable.find((device) => device.id === saved);
    return pick === undefined ? undefined : { id: pick.id, name: pick.name };
  }
  const pick = reachable.find((device) => device.id === saved) ?? reachable[0];
  return pick === undefined ? undefined : { id: pick.id, name: pick.name };
};

/**
 * The desktop the web client should drive among the account's `reachable` ones: the one picked
 * for new threads last, else the one it drove last, else the first. None while none can be reached.
 */
export const machineToDrive = (reachable: ReadonlyArray<DeviceInfo>): DrivenMachine | undefined => {
  const last = stored(NEW_THREAD_MACHINE_KEY) ?? stored(LAST_MACHINE_KEY);
  const pick = reachable.find((device) => device.id === last) ?? reachable[0];
  return pick === undefined ? undefined : { id: pick.id, name: pick.name };
};
