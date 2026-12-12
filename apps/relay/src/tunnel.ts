import type { DeviceMessage, TunnelAddress, TunnelPeer } from "@cerium/protocol";

import type { DeviceRow } from "./devices.ts";
import { send, sendJson, type RelayWriter } from "./socket.ts";

// Where a tunnelled frame goes. The relay passes frames between an
// account's devices without reading them; these rules decide which connection gets one.

/** A connected socket, as the Account object knows it. */
export interface Live {
  readonly deviceId: string;
  readonly connection: string;
  readonly connectedAt: number;
}

/** The hibernation tag a connection's socket carries next to its device id, which has no colon. */
export const connectionTag = (connection: string) => `connection:${connection}`;

export type Route = { readonly to: Live } | { readonly undeliverable: "offline" | "forbidden" };

const forbidden: Route = { undeliverable: "forbidden" };
const offline: Route = { undeliverable: "offline" };

/**
 * The connection a frame from `sender` to `address` goes to. Only the account's devices send or
 * receive, and only desktops are addressed by device, since only they run a backend to drive; a
 * desktop with more than one connection (an old one not yet closed) gets the frame on its newest.
 */
export const routeFrame = (
  sender: DeviceRow | undefined,
  address: TunnelAddress,
  rows: ReadonlyArray<DeviceRow>,
  live: ReadonlyArray<Live>,
  rowsById?: ReadonlyMap<string, DeviceRow>,
): Route => {
  if (sender === undefined) return forbidden;
  const findRow = (id: string) =>
    rowsById !== undefined ? rowsById.get(id) : rows.find((row) => row.id === id);
  if ("device" in address) {
    const target = findRow(address.device);
    if (target === undefined || target.kind !== "desktop") return forbidden;
    let newest: Live | undefined;
    for (let i = 0; i < live.length; i++) {
      const each = live[i]!;
      if (each.deviceId !== target.id) continue;
      if (newest === undefined || each.connectedAt > newest.connectedAt) newest = each;
    }
    return newest === undefined ? offline : { to: newest };
  }
  let to: Live | undefined;
  for (let i = 0; i < live.length; i++) {
    const each = live[i]!;
    if (each.connection === address.connection) {
      to = each;
      break;
    }
  }
  if (to === undefined) return offline;
  const target = findRow(to.deviceId);
  return target === undefined ? forbidden : { to };
};

/** A forwarded Receive has a different envelope than the Send the sender budgeted. */
export const forwardFrame = (
  frame: Extract<DeviceMessage, { _tag: "Close" | "Send" }>,
  from: TunnelPeer,
  to: TunnelPeer,
  sender: RelayWriter,
  target: RelayWriter,
): void => {
  const { channel } = frame;
  if (frame._tag === "Close") {
    send(target, {
      _tag: "Closed",
      from,
      channel,
      ...(frame.reason === undefined ? {} : { reason: frame.reason }),
    });
    return;
  }
  if (
    sendJson(target, JSON.stringify({ _tag: "Receive", from, channel, data: frame.data, more: frame.more }))
  )
    return;
  // A peer that did not negotiate pieces may send an unsplittable frame. Settle both ends of
  // this channel, leaving every other channel on both account sockets usable.
  send(target, { _tag: "Closed", from, channel, reason: "tooLarge" });
  send(sender, { _tag: "Closed", from: to, channel, reason: "tooLarge" });
};
