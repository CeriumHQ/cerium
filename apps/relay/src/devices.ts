import {
  byteBatches,
  jsonBytes,
  MAX_RELAY_FRAME_BYTES,
  type AccountProfile,
  type ConnectionId,
  type DeviceId,
  type DeviceInfo,
  type NotificationKind,
  type RelayMessage,
} from "@cerium/protocol";

import { send, sendJson, type RelayWriter } from "./socket.ts";
import type { devices } from "./schema.ts";

// The account's devices as each of them sees them. Plain functions over the Account object's rows,
// so they're tested without the Workers runtime.

/** A row of the Account object's `devices` table. */
export type DeviceRow = Readonly<Omit<typeof devices.$inferSelect, "approvedAt">>;

export const toDeviceInfo = (
  row: DeviceRow,
  online: boolean,
  notifications?: ReadonlyArray<NotificationKind>,
): DeviceInfo => ({
  id: row.id as DeviceId,
  kind: row.kind,
  ...(row.headless === null ? {} : { headless: row.headless }),
  name: row.name,
  platform: row.platform,
  channel: row.channel,
  version: row.version,
  ...(row.rpcVersion === null ? {} : { rpcVersion: row.rpcVersion }),
  approved: true,
  online,
  createdAt: row.createdAt,
  ...(row.lastSeenAt === null ? {} : { lastSeenAt: row.lastSeenAt }),
  ...(notifications === undefined ? {} : { notifications }),
});

/**
 * Devices an earlier sign-in of the same install left behind, from before installs were told apart:
 * of the devices alike in kind, system, channel and name, every one but the one seen last, unless it
 * is connected now.
 */
export const leftBehind = (
  rows: ReadonlyArray<DeviceRow>,
  online: ReadonlySet<string>,
): ReadonlyArray<DeviceRow> => {
  const seen = (row: DeviceRow) => Math.max(row.lastSeenAt ?? 0, row.createdAt);
  const alike = Map.groupBy(
    rows.filter((row) => row.installation === null),
    (row) => JSON.stringify([row.kind, row.platform, row.channel, row.name]),
  );
  return [...alike.values()].flatMap((group) =>
    group
      .toSorted((a, b) => seen(b) - seen(a))
      .slice(1)
      .filter((row) => !online.has(row.id)),
  );
};

/**
 * The state a device's socket is sent: every device of the account. `notifications` holds the kinds
 * each browser with push on gets.
 */
export const stateFor = (
  self: DeviceRow,
  rows: ReadonlyArray<DeviceRow>,
  online: ReadonlySet<string>,
  account: AccountProfile,
  connection?: string,
  notifications?: ReadonlyMap<string, ReadonlyArray<NotificationKind>>,
): Extract<RelayMessage, { readonly _tag: "State" }> => ({
  _tag: "State",
  account,
  self: self.id as DeviceId,
  ...(connection === undefined ? {} : { connection: connection as ConnectionId }),
  devices: rows.map((row) => toDeviceInfo(row, online.has(row.id), notifications?.get(row.id))),
});

/** Old account profiles and device build strings predate wire limits. Keep a valid welcome even
 * when a historical display field or the entire roster can no longer fit a single message. */
export const sendState = (socket: RelayWriter, state: Extract<RelayMessage, { _tag: "State" }>): void => {
  if (sendJson(socket, JSON.stringify(state))) return;
  const { devices, ...header } = state;
  if (jsonBytes(header) > MAX_RELAY_FRAME_BYTES / 2) header.account = { id: header.account.id };
  const limit = MAX_RELAY_FRAME_BYTES - jsonBytes({ ...header, devices: [], more: true }) + 2;
  function* rows() {
    for (const device of devices) {
      yield jsonBytes(device) + 2 <= limit
        ? device
        : { ...device, platform: device.platform.slice(0, 256), version: device.version.slice(0, 256) };
    }
  }
  let last: DeviceInfo[] = [];
  for (const batch of byteBatches(rows(), jsonBytes, limit)) {
    if (last.length > 0) send(socket, { ...header, devices: last, more: true });
    last = batch;
  }
  send(socket, { ...header, devices: last });
};

/**
 * Sends each connected socket the account's state, mapping and serializing the roster once for all
 * of them: only `self` and `connection` differ between sockets. The text is what `JSON.stringify`
 * makes of `stateFor`'s message; a roster too large for one frame takes `sendState`'s split.
 */
export const stateSender = (
  rows: ReadonlyArray<DeviceRow>,
  online: ReadonlySet<string>,
  account: AccountProfile,
  notifications?: ReadonlyMap<string, ReadonlyArray<NotificationKind>>,
) => {
  const devices = rows.map((row) => toDeviceInfo(row, online.has(row.id), notifications?.get(row.id)));
  const head = `{"_tag":"State","account":${JSON.stringify(account)},"self":`;
  const tail = `,"devices":${JSON.stringify(devices)}}`;
  return (socket: RelayWriter, self: DeviceRow, connection?: string): void => {
    const json = `${head}${JSON.stringify(self.id)}${
      connection === undefined ? "" : `,"connection":${JSON.stringify(connection)}`
    }${tail}`;
    if (sendJson(socket, json)) return;
    sendState(socket, {
      _tag: "State",
      account,
      self: self.id as DeviceId,
      ...(connection === undefined ? {} : { connection: connection as ConnectionId }),
      devices,
    });
  };
};
