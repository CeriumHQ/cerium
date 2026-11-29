import {
  FRAME_TOO_LARGE,
  MAX_RELAY_FRAME_BYTES,
  jsonBytes,
  FrameJoiner,
  framePieces,
  TUNNEL_PIECE,
  type AccountState,
  type ChannelId,
  type ConnectionId,
  type DeviceId,
  type DeviceMessage,
  type TunnelMessage,
} from "@cerium/protocol";
import { MachineRpcs, RPC_TUNNEL } from "@cerium/rpc";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Exit, Fiber, Layer, PubSub, SubscriptionRef } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";

import { writeDeviceFrame, type Account, type RelayEvent } from "../src/account.ts";
import {
  CLOSE_ENDED,
  CLOSE_UNREACHABLE,
  HELLO_WITHIN,
  openTunnel,
  RELAY_WITHIN,
  tunnelFailureReason,
  unreachableReason,
} from "../src/tunnel.ts";

const desk = "desk" as DeviceId;
const channel = "channel" as ChannelId;
const host = "host" as ConnectionId;

const signedIn = (connection: "connecting" | "online"): AccountState =>
  ({ _tag: "SignedIn", account: { id: "account" }, deviceId: "phone", connection, devices: [] }) as never;

/** Just enough of a device's account for a tunnel: its state, what it sends and what the relay says. */
const fakeAccount = (connection: "connecting" | "online") =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make(signedIn(connection));
    const events = yield* PubSub.unbounded<RelayEvent>();
    const sent: Array<DeviceMessage> = [];
    const account = {
      changes: SubscriptionRef.changes(state),
      send: (message: DeviceMessage) => Effect.sync(() => void sent.push(message)),
      relayEvents: PubSub.subscribe(events),
      openChannel: Effect.succeed(channel),
    } as unknown as Account["Service"];
    const relay = (message: TunnelMessage) => PubSub.publish(events, message);
    return { account, state, sent, relay };
  });

/** Lets the tunnel's fibers run until `done` holds. */
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 100 && !done(); turn++) yield* Effect.yieldNow;
  });

const answer = (data: string) =>
  ({ _tag: "Receive", from: { device: desk, connection: host }, channel, data }) as const;

describe("a tunnel with a hello", () => {
  it.effect("opens once the machine answers, without passing the answer on", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        assert.deepStrictEqual(sent, [
          { _tag: "Send", to: { device: desk }, channel, data: "hello", more: false },
        ]);
        assert.isUndefined(opening.pollUnsafe());

        yield* relay(answer("pong"));
        const tunnel = yield* Fiber.join(opening);
        const received: Array<unknown> = [];
        tunnel.addEventListener("message", (event) => received.push(event.data));
        yield* relay(answer("frame"));
        yield* until(() => received.length > 0);
        assert.deepStrictEqual(received, ["frame"]);

        // Once it answered, frames go to that connection only.
        tunnel.send("next");
        yield* until(() => sent.length > 1);
        assert.deepStrictEqual(sent[1], {
          _tag: "Send",
          to: { connection: host },
          channel,
          data: "next",
          more: false,
        });
      }),
    ),
  );

  it.effect("fails to open when the machine can't be reached", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* relay({ _tag: "Undeliverable", channel, reason: "offline" });
        const exit = yield* Fiber.await(opening);
        assert.isTrue(Exit.isFailure(exit));
      }),
    ),
  );

  it.effect("says why it couldn't open, for the user to read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* relay({ _tag: "Undeliverable", channel, reason: "forbidden" });
        const exit = yield* Fiber.await(opening);
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          const error = exit.cause.reasons.find((each) => each._tag === "Fail")?.error;
          assert.strictEqual(error && tunnelFailureReason(error), unreachableReason.forbidden);
        }
      }),
    ),
  );

  it.effect("says when the machine stayed silent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* TestClock.adjust(HELLO_WITHIN);
        const exit = yield* Fiber.await(opening);
        if (Exit.isFailure(exit)) {
          const error = exit.cause.reasons.find((each) => each._tag === "Fail")?.error;
          assert.strictEqual(error && tunnelFailureReason(error), unreachableReason.silent);
        } else assert.fail("opened");
      }),
    ),
  );

  it.effect("fails to open when the machine stays silent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* TestClock.adjust(HELLO_WITHIN);
        const exit = yield* Fiber.await(opening);
        assert.isTrue(Exit.isFailure(exit));
      }),
    ),
  );

  it.effect("gives up on a silent machine sooner than on this device's relay connection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* TestClock.adjust(
          Duration.subtract(Duration.fromInputUnsafe(HELLO_WITHIN), Duration.millis(1)),
        );
        assert.isUndefined(opening.pollUnsafe());
        yield* TestClock.adjust("1 millis");
        assert.isTrue(Exit.isFailure(yield* Fiber.await(opening)));
        assert.isTrue(
          Duration.isLessThan(Duration.fromInputUnsafe(HELLO_WITHIN), Duration.fromInputUnsafe(RELAY_WITHIN)),
        );
      }),
    ),
  );
});

describe("a tunnel's frames in pieces", () => {
  const big = "x".repeat(TUNNEL_PIECE * 2 + 10);

  it.effect("joins the machine's pieces, and sends pieces once the machine has", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* relay({ ...answer("pong"), more: false });
        const tunnel = yield* Fiber.join(opening);
        const received: Array<unknown> = [];
        tunnel.addEventListener("message", (event) => received.push(event.data));
        for (const piece of framePieces(big, true)) yield* relay({ ...answer(piece.data), more: piece.more });
        yield* until(() => received.length > 0);
        assert.deepStrictEqual(received, [big]);

        tunnel.send(big);
        yield* until(() => sent.length > 3);
        const pieces = sent.slice(1) as Array<Extract<DeviceMessage, { _tag: "Send" }>>;
        assert.deepStrictEqual(
          pieces.map((piece) => piece.more),
          [true, true, false],
        );
        assert.strictEqual(pieces.map((piece) => piece.data).join(""), big);
      }),
    ),
  );

  it.effect("finishes an image reply whose pieces keep arriving past the RPC heartbeat timeout", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const transport = RpcClient.layerProtocolSocket({ pingTimeout: "15 seconds" }).pipe(
          Layer.provide(RpcSerialization.layerJson),
          Layer.provide(
            Layer.effect(Socket.Socket, Socket.fromWebSocket(openTunnel(account, desk, RPC_TUNNEL))),
          ),
        );
        const request = yield* RpcClient.make(MachineRpcs).pipe(
          Effect.flatMap((client) => client.ReadImage({ path: "/tmp/preview.png" })),
          Effect.provide(transport),
          Effect.forkScoped,
        );
        yield* until(() => sent.length > 0);
        yield* relay({ ...answer(JSON.stringify({ _tag: "Pong" })), more: false });
        yield* until(() =>
          sent.some((message) => message._tag === "Send" && message.data.includes("ReadImage")),
        );
        const call = sent.find((message) => message._tag === "Send" && message.data.includes("ReadImage"));
        assert(call?._tag === "Send");
        const image = { mediaType: "image/png", data: "a".repeat(6 * TUNNEL_PIECE) };
        const reply = JSON.stringify({
          _tag: "Exit",
          requestId: JSON.parse(call.data).id,
          exit: { _tag: "Success", value: image },
        });
        for (const piece of framePieces(reply, true)) {
          yield* TestClock.adjust("4 seconds");
          yield* relay({ ...answer(piece.data), more: piece.more });
        }
        assert.deepStrictEqual(yield* Fiber.join(request), image);
      }),
    ),
  );

  it.effect("sends whole frames to a machine that never sent pieces", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent, relay } = yield* fakeAccount("online");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => sent.length > 0);
        yield* relay(answer("pong"));
        const tunnel = yield* Fiber.join(opening);
        tunnel.send(big);
        yield* until(() => sent.length > 1);
        assert.lengthOf(sent, 2);
        assert.deepStrictEqual(sent[1], {
          _tag: "Send",
          to: { connection: host },
          channel,
          data: big,
          more: false,
        });
      }),
    ),
  );
});

describe("the account socket writer", () => {
  it.effect("accepts exactly 1 MiB including escaping and rejects the next byte before writing", () =>
    Effect.gen(function* () {
      const sent: string[] = [];
      const writer: Pick<Socket.Writer, "write"> = {
        write: (frame) =>
          Effect.sync(() => {
            sent.push(String(frame));
          }),
      };
      const envelope = { _tag: "Send", to: { device: desk }, channel, data: '界🦉"\\\n' } as const;
      const data = envelope.data + "x".repeat(MAX_RELAY_FRAME_BYTES - jsonBytes(envelope));
      const exact = { ...envelope, data };
      yield* writeDeviceFrame(writer, exact);
      const failure = yield* Effect.flip(writeDeviceFrame(writer, { ...exact, data: data + "!" }));
      assert.strictEqual(failure._tag, "AccountError");
      if (failure._tag === "AccountError") assert.strictEqual(failure.status, 413);
      yield* writeDeviceFrame(writer, { _tag: "OfferAssistants", enabled: true });
      assert.deepStrictEqual(
        sent.map((json) => new TextEncoder().encode(json).length),
        [MAX_RELAY_FRAME_BYTES, jsonBytes({ _tag: "OfferAssistants", enabled: true })],
      );
    }),
  );

  it.effect("ends an oversized legacy channel once and sends on another channel over the same writer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, relay } = yield* fakeAccount("online");
        const sent: DeviceMessage[] = [];
        const writer: Pick<Socket.Writer, "write"> = {
          write: (json) =>
            Effect.sync(() => {
              sent.push(JSON.parse(String(json)));
            }),
        };
        let channels = 0;
        const service = {
          ...account,
          openChannel: Effect.sync(() => (channels++ === 0 ? channel : "other-channel")),
          send: (message: DeviceMessage) =>
            writeDeviceFrame(writer, message).pipe(Effect.catchTag("SocketError", Effect.die)),
        };
        const first = yield* openTunnel(service, desk);
        const second = yield* openTunnel(service, desk);
        const closed: Array<{ code: number | undefined; reason: string | undefined }> = [];
        first.addEventListener("close", (event) => closed.push({ code: event.code, reason: event.reason }));
        yield* relay(answer("legacy"));
        first.send("界".repeat(350_000));
        yield* until(() => closed.length > 0);
        first.send("repeat");
        second.send("healthy");
        yield* until(() => sent.length >= 2);
        assert.deepStrictEqual(closed, [{ code: CLOSE_ENDED, reason: FRAME_TOO_LARGE }]);
        assert.deepStrictEqual(
          sent.map((frame) => [frame._tag, "channel" in frame && frame.channel]),
          [
            ["Close", channel],
            ["Send", "other-channel"],
          ],
        );
        assert.strictEqual(second.readyState, 1);
      }),
    ),
  );
});

describe("framePieces", () => {
  it("counts escaping, multibyte glyphs and lone surrogates inside the wire JSON", () => {
    const source = '界🦉"\\\n\u0000\ud800'.repeat(TUNNEL_PIECE / 4);
    const pieces = framePieces(source, true);
    for (const { data } of pieces)
      assert.isAtMost(new TextEncoder().encode(JSON.stringify(data)).byteLength - 2, TUNNEL_PIECE);
    assert.strictEqual(pieces.map(({ data }) => data).join(""), source);
  });

  it("never cuts a surrogate pair in two", () => {
    const text = `${"a".repeat(TUNNEL_PIECE - 1)}😀${"b".repeat(5)}`;
    const pieces = framePieces(text, true);
    assert.strictEqual(pieces[0]?.data.length, TUNNEL_PIECE - 1);
    const joiner = new FrameJoiner();
    const joined = pieces.map((piece) => joiner.add(piece.data, piece.more));
    assert.deepStrictEqual(joined, [undefined, text]);
  });
});

describe("opening a tunnel", () => {
  it.effect("waits for this device's relay connection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, state, sent } = yield* fakeAccount("connecting");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => false);
        assert.deepStrictEqual(sent, []);
        yield* SubscriptionRef.set(state, signedIn("online"));
        yield* until(() => sent.length > 0);
        assert.lengthOf(sent, 1);
        yield* Fiber.interrupt(opening);
      }),
    ),
  );

  it.effect("fails when this device stays off the relay", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { account, sent } = yield* fakeAccount("connecting");
        const opening = yield* openTunnel(account, desk, { hello: "hello" }).pipe(Effect.forkScoped);
        yield* until(() => false);
        yield* TestClock.adjust("8 seconds");
        const exit = yield* Fiber.await(opening);
        assert.isTrue(Exit.isFailure(exit));
        assert.deepStrictEqual(sent, []);
      }),
    ),
  );
});

describe("a tunnel's failure reason", () => {
  const closed = (code: number, closeReason?: string) =>
    new Socket.SocketError({ reason: new Socket.SocketCloseError({ code, closeReason }) });

  it("is what the tunnel closed with", () => {
    assert.strictEqual(
      tunnelFailureReason(closed(CLOSE_UNREACHABLE, unreachableReason.lost)),
      unreachableReason.lost,
    );
    assert.strictEqual(tunnelFailureReason(closed(CLOSE_ENDED, FRAME_TOO_LARGE)), FRAME_TOO_LARGE);
  });

  it("is none for a socket closed on purpose, or closed without one", () => {
    assert.isUndefined(tunnelFailureReason(closed(1000, "Bye")));
    assert.isUndefined(tunnelFailureReason(closed(4000, "Switching machines")));
    assert.isUndefined(tunnelFailureReason(closed(CLOSE_UNREACHABLE)));
  });

  it("reads an open's cause, as an error or as text", () => {
    const open = (cause: unknown) =>
      new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) });
    assert.strictEqual(tunnelFailureReason(open(new Error("No route."))), "No route.");
    assert.strictEqual(tunnelFailureReason(open("No computer is chosen.")), "No computer is chosen.");
    assert.isUndefined(tunnelFailureReason(open(undefined)));
  });
});
