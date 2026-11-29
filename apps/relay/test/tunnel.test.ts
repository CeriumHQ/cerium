import {
  MAX_RELAY_FRAME_BYTES,
  randomToken,
  utf8Bytes,
  type AccountId,
  type ConnectionId,
  type DeviceId,
} from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";

import { sendState, stateFor, stateSender, type DeviceRow } from "../src/devices.ts";
import { sendJson } from "../src/socket.ts";
import { connectionTag, forwardFrame, routeFrame, type Live } from "../src/tunnel.ts";

const row = (id: string, extra: Partial<DeviceRow> = {}): DeviceRow => ({
  id,
  kind: "desktop",
  headless: null,
  name: id,
  platform: "win32",
  channel: "stable",
  version: "0.4.0",
  rpcVersion: 1,
  secretHash: "0".repeat(64),
  createdAt: 0,
  lastSeenAt: null,
  installation: null,
  ...extra,
});

// "stranger" is connected but no longer a device of the account.
const rows = [row("laptop"), row("desk"), row("phone", { kind: "browser" })];
const live: ReadonlyArray<Live> = [
  { deviceId: "laptop", connection: "conn-laptop", connectedAt: 1 },
  { deviceId: "desk", connection: "conn-desk-old", connectedAt: 1 },
  { deviceId: "desk", connection: "conn-desk-new", connectedAt: 2 },
  { deviceId: "phone", connection: "conn-phone", connectedAt: 1 },
  { deviceId: "stranger", connection: "conn-stranger", connectedAt: 1 },
];
const device = (id: string) => ({ device: id as DeviceId });
const connection = (id: string) => ({ connection: id as ConnectionId });
const sender = (id: string) => rows.find((each) => each.id === id);

describe("routing a frame", () => {
  it("finds a connection's socket by a tag no device id can carry", () => {
    const tag = connectionTag(randomToken(12));
    expect(tag).toMatch(/^connection:[\w-]{16}$/);
    expect(randomToken(16)).not.toContain(":");
  });

  it("reaches a desktop on its newest connection", () => {
    expect(routeFrame(sender("laptop"), device("desk"), rows, live)).toEqual({
      to: { deviceId: "desk", connection: "conn-desk-new", connectedAt: 2 },
    });
  });

  it("answers the connection that wrote first, browsers included", () => {
    expect(routeFrame(sender("desk"), connection("conn-phone"), rows, live)).toEqual({
      to: { deviceId: "phone", connection: "conn-phone", connectedAt: 1 },
    });
  });

  it("says a desktop that isn't connected is offline", () => {
    expect(routeFrame(sender("laptop"), device("desk"), rows, live.slice(0, 1))).toEqual({
      undeliverable: "offline",
    });
    expect(routeFrame(sender("desk"), connection("conn-gone"), rows, live)).toEqual({
      undeliverable: "offline",
    });
  });

  it("refuses senders and targets that aren't devices of the account, and browsers as hosts", () => {
    expect(routeFrame(sender("stranger"), device("desk"), rows, live)).toEqual({
      undeliverable: "forbidden",
    });
    expect(routeFrame(sender("laptop"), device("stranger"), rows, live)).toEqual({
      undeliverable: "forbidden",
    });
    expect(routeFrame(sender("laptop"), connection("conn-stranger"), rows, live)).toEqual({
      undeliverable: "forbidden",
    });
    expect(routeFrame(sender("laptop"), device("phone"), rows, live)).toEqual({ undeliverable: "forbidden" });
    expect(routeFrame(undefined, device("desk"), rows, live)).toEqual({ undeliverable: "forbidden" });
  });
});

describe("the relay socket writer", () => {
  it("sends a complete account roster in bounded pages so the socket can become online", () => {
    const rows = Array.from({ length: 12 }, (_, n) =>
      row(String(n), { version: "文".repeat(n === 1 ? 500_000 : 70_000) }),
    );
    const state = stateFor(rows[0]!, rows, new Set(), { id: "fixture" as AccountId });
    const sent: string[] = [];
    sendState({ send: (json) => sent.push(json) }, state);
    expect(sent.length).toBeGreaterThan(1);
    const ids: string[] = [];
    for (const [index, json] of sent.entries()) {
      expect(utf8Bytes(json)).toBeLessThanOrEqual(MAX_RELAY_FRAME_BYTES);
      const page = JSON.parse(json) as typeof state;
      expect(page.more === true).toBe(index < sent.length - 1);
      ids.push(...page.devices.map((device) => device.id));
    }
    expect(ids).toEqual(rows.map((row) => row.id));
  });

  it("serializes the roster once yet sends each socket exactly what its own state was", () => {
    const account = { id: "fixture" as AccountId, name: 'Ada \u2028 "Q"', email: "a@example.com" };
    const online = new Set(["laptop", "phone"]);
    const notifications = new Map([["phone", ["needsYou"] as const]]);
    let mapped = 0;
    const counted = rows.map((each) => ({
      ...each,
      get name() {
        mapped++;
        return each.name;
      },
    }));
    const sendTo = stateSender(counted, online, account, notifications);
    const sockets = [
      { self: rows[0]!, connection: "conn-laptop" },
      { self: rows[2]!, connection: "conn-phone" },
      { self: rows[1]!, connection: undefined },
    ];
    for (const { self, connection } of sockets) {
      const sent: string[] = [];
      sendTo({ send: (json) => sent.push(json) }, self, connection);
      expect(sent).toEqual([
        JSON.stringify(stateFor(self, rows, online, account, connection, notifications)),
      ]);
    }
    expect(mapped).toBe(rows.length);
  });

  it("splits a shared roster too large for one frame into the same bounded pages", () => {
    const rows = Array.from({ length: 12 }, (_, n) =>
      row(String(n), { version: "文".repeat(n === 1 ? 500_000 : 70_000) }),
    );
    const account = { id: "fixture" as AccountId };
    const legacy: string[] = [];
    sendState({ send: (json) => legacy.push(json) }, stateFor(rows[3]!, rows, new Set(), account, "c"));
    const shared: string[] = [];
    stateSender(rows, new Set(), account)({ send: (json) => shared.push(json) }, rows[3]!, "c");
    expect(shared.length).toBeGreaterThan(1);
    expect(shared).toEqual(legacy);
  });

  it("accepts the exact wire budget and skips an oversized raw welcome frame", () => {
    const written: string[] = [];
    const socket = { send: (value: unknown) => written.push(String(value)) };
    const prefix = '{"title":"界🦉';
    const frame = prefix + "x".repeat(MAX_RELAY_FRAME_BYTES - utf8Bytes(prefix) - 2) + '"}';
    expect(sendJson(socket, frame)).toBe(true);
    expect(sendJson(socket, frame + " ")).toBe(false);
    expect(sendJson(socket, "{}")).toBe(true);
    expect(written.map(utf8Bytes)).toEqual([MAX_RELAY_FRAME_BYTES, 2]);
  });

  it("checks the rewritten Receive envelope and settles only the oversized channel at both ends", () => {
    const from = { device: "laptop" as DeviceId, connection: "conn-laptop" as ConnectionId };
    const to = { device: "phone" as DeviceId, connection: "conn-phone" as ConnectionId };
    const source: string[] = [];
    const destination: string[] = [];
    const sender = { send: (json: unknown) => source.push(String(json)) };
    const target = { send: (json: unknown) => destination.push(String(json)) };
    const frame = {
      _tag: "Send",
      channel: "test-channel",
      to: { connection: to.connection },
      data: '界\n"',
    } as const;
    const head = JSON.stringify({ _tag: "Receive", channel: frame.channel, from, data: frame.data });
    const data = frame.data + "x".repeat(MAX_RELAY_FRAME_BYTES - utf8Bytes(head));
    forwardFrame({ ...frame, data }, from, to, sender, target);
    expect(utf8Bytes(destination.shift()!)).toBe(MAX_RELAY_FRAME_BYTES);
    expect(utf8Bytes(JSON.stringify({ ...frame, data: data + "!" }))).toBeLessThan(MAX_RELAY_FRAME_BYTES);
    forwardFrame({ ...frame, data: data + "!" }, from, to, sender, target);
    expect(source.map((json) => JSON.parse(json))).toEqual([
      { _tag: "Closed", from: to, channel: frame.channel, reason: "tooLarge" },
    ]);
    expect(destination.map((json) => JSON.parse(json))).toEqual([
      { _tag: "Closed", from, channel: frame.channel, reason: "tooLarge" },
    ]);
    forwardFrame({ ...frame, data: "ok", channel: "healthy-channel" }, from, to, sender, target);
    expect(JSON.parse(destination.at(-1)!)).toMatchObject({
      _tag: "Receive",
      channel: "healthy-channel",
      data: "ok",
    });
  });
});
