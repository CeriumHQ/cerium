import { formatCredential, type AccountId, type DeviceId } from "@cerium/protocol";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";

import { Account, checkWithin, Vault } from "../src/index.ts";

describe("checking the relay connection on waking", () => {
  it("waits patiently for the answer after a glance away", () => {
    expect(checkWithin(0)).toBe(5_000);
    expect(checkWithin(29_999)).toBe(5_000);
  });

  it("gives up quickly after a long absence, so a dead line is replaced at once", () => {
    expect(checkWithin(30_000)).toBe(2_000);
    expect(checkWithin(10 * 60_000)).toBe(2_000);
  });

  it("is quick when it can't say how long the device was away, as with the network back", () => {
    expect(checkWithin()).toBe(2_000);
  });
});

type Listener = (event: Socket.WebSocketEvent) => void;

/** A relay socket the test answers by hand. */
class FakeSocket {
  readyState = 0;
  readonly sent: Array<string> = [];
  closed = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor() {
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit("open", { type: "open" } as never);
    });
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (set === undefined) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit("close", { type: "close", code, reason: "" } as never);
  }

  receive(data: string) {
    this.emit("message", { type: "message", data } as never);
  }

  private emit(type: string, event: Socket.WebSocketEvent) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

const relay = "https://relay.example";
const accountId = "account_1" as AccountId;
const deviceId = "phone_1" as DeviceId;

/** A signed-in phone's account on a relay of fake sockets, and its wake check. */
const phone = () => {
  const sockets: Array<FakeSocket> = [];
  let wake: ((away?: number) => void) | undefined;
  const saved = JSON.stringify({
    relayUrl: relay,
    credential: formatCredential({ accountId, deviceId, secret: "secret" }),
    account: { id: accountId },
    deviceId,
  });
  const layer = Account.layer({
    relayUrl: relay,
    device: { kind: "browser", name: "iPhone", platform: "ios", channel: "stable", version: "1" },
    wakes: (check) => {
      wake = check;
      return () => undefined;
    },
  }).pipe(
    Layer.provide(
      Layer.succeed(Vault, { read: Effect.succeed(saved), write: () => Effect.void } as Vault["Service"]),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("no HTTP")),
      ),
    ),
    Layer.provide(
      Layer.succeed(Socket.WebSocketConstructor, () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as globalThis.WebSocket;
      }),
    ),
  );
  return { layer, sockets, wake: (away?: number) => wake?.(away) };
};

/** Lets the account's fibers and the sockets' microtasks run until `done` holds. */
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 200 && !done(); turn++) {
      yield* Effect.promise(() => new Promise<void>((resolve) => queueMicrotask(resolve)));
      yield* Effect.yieldNow;
    }
    assert.isTrue(done());
  });

const pings = (socket: FakeSocket | undefined) =>
  socket?.sent.filter((frame) => frame === "ping").length ?? 0;

const presenceFrames = (socket: FakeSocket | undefined) =>
  socket?.sent.filter((frame) => frame.includes(`"_tag":"Presence"`)).length ?? 0;

describe("presence", () => {
  it.effect("keeps telling the relay while its window shows", () =>
    Effect.gen(function* () {
      const { layer, sockets } = phone();
      yield* Effect.gen(function* () {
        const account = yield* Account;
        yield* until(() => sockets[0]?.readyState === 1);
        yield* account.reportPresence({ visible: true });
        yield* until(() => presenceFrames(sockets[0]) === 1);
        yield* TestClock.adjust("29 seconds");
        assert.strictEqual(presenceFrames(sockets[0]), 1);
        yield* TestClock.adjust("1 second");
        yield* until(() => presenceFrames(sockets[0]) === 2);

        yield* account.reportPresence({ visible: false });
        yield* until(() => presenceFrames(sockets[0]) === 3);
        yield* TestClock.adjust("30 seconds");
        assert.strictEqual(presenceFrames(sockets[0]), 3);
      }).pipe(Effect.provide(layer));
    }),
  );
});

describe("a wake check", () => {
  it.effect("keeps a line that answers late after a glance away", () =>
    Effect.gen(function* () {
      const { layer, sockets, wake } = phone();
      yield* Effect.gen(function* () {
        yield* Account;
        yield* until(() => sockets[0]?.readyState === 1);
        wake(3_000);
        yield* until(() => pings(sockets[0]) === 1);
        // A phone's radio waking slowly: the answer takes longer than the old one-second check.
        yield* TestClock.adjust("3 seconds");
        sockets[0]!.receive("pong");
        yield* TestClock.adjust("10 seconds");
        assert.isFalse(sockets[0]!.closed);
        assert.strictEqual(sockets.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("replaces a dead line soon after a long absence", () =>
    Effect.gen(function* () {
      const { layer, sockets, wake } = phone();
      yield* Effect.gen(function* () {
        yield* Account;
        yield* until(() => sockets[0]?.readyState === 1);
        wake(10 * 60_000);
        yield* until(() => pings(sockets[0]) === 1);
        yield* TestClock.adjust("1999 millis");
        assert.isFalse(sockets[0]!.closed);
        yield* TestClock.adjust("1 millis");
        yield* until(() => sockets[0]!.closed);
        // Never told it was online here, it waits a moment's backoff before the next line.
        yield* TestClock.adjust("2 seconds");
        yield* until(() => sockets[0]!.closed);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("replaces a line that never answers after a glance away", () =>
    Effect.gen(function* () {
      const { layer, sockets, wake } = phone();
      yield* Effect.gen(function* () {
        yield* Account;
        yield* until(() => sockets[0]?.readyState === 1);
        wake(3_000);
        yield* until(() => pings(sockets[0]) === 1);
        yield* TestClock.adjust("4999 millis");
        assert.isFalse(sockets[0]!.closed);
        yield* TestClock.adjust("1 millis");
        yield* until(() => sockets[0]!.closed);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("checks as quickly as the most urgent of the wakes waiting", () =>
    Effect.gen(function* () {
      const { layer, sockets, wake } = phone();
      yield* Effect.gen(function* () {
        yield* Account;
        yield* until(() => sockets[0]?.readyState === 1);
        // The back-forward cache's two notices of one return, the second as no time away.
        wake(10 * 60_000);
        wake(0);
        yield* until(() => pings(sockets[0]) === 1);
        yield* TestClock.adjust("2 seconds");
        yield* until(() => sockets[0]!.closed);
      }).pipe(Effect.provide(layer));
    }),
  );
});
