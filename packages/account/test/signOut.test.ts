import { formatCredential, type AccountId, type DeviceId } from "@cerium/protocol";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Socket } from "effect/socket";

import { Account, Vault, VaultError } from "../src/index.ts";

const relay = "https://relay.example";
const accountId = "account_1" as AccountId;
const deviceId = "device_1" as DeviceId;
const saved = JSON.stringify({
  relayUrl: relay,
  credential: formatCredential({ accountId, deviceId, secret: "secret" }),
  account: { id: accountId },
  deviceId,
});

const layer = (vault: Vault["Service"], client: HttpClient.HttpClient) =>
  Account.layer({
    relayUrl: relay,
    connect: false,
    device: { kind: "desktop", name: "Server", platform: "linux", channel: "stable", version: "1" },
  }).pipe(
    Layer.provide(Layer.succeed(Vault, vault)),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(
      Layer.succeed(Socket.WebSocketConstructor, () => {
        throw new Error("Account-only sign-out must not open the device socket");
      }),
    ),
  );

const noHttp = HttpClient.make(() => Effect.die("no HTTP"));

describe("signing out", () => {
  it.effect("stays signed in and removes nothing when the device's saved sign-in can't be cleared", () =>
    Effect.gen(function* () {
      let deletions = 0;
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          deletions++;
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
        }),
      );
      const testLayer = layer(
        {
          read: Effect.succeed(saved),
          write: () => Effect.fail(new VaultError({ message: "The keychain is locked." })),
        },
        client,
      );
      yield* Effect.gen(function* () {
        const account = yield* Account;
        const failure = yield* Effect.flip(account.signOut);
        assert.include(failure.message, "Cerium couldn't clear this device's saved sign-in");
        assert.include(failure.message, "The keychain is locked.");
        assert.strictEqual(deletions, 0);
        const current = Option.getOrThrow(yield* Stream.runHead(account.changes));
        assert.strictEqual(current._tag, "SignedIn");
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("signs out locally and shows the warning when the relay refuses removal", () =>
    Effect.gen(function* () {
      let deletions = 0;
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          deletions++;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ message: "The relay couldn't remove the device." }, { status: 500 }),
          );
        }),
      );
      let stored: string | undefined = saved;
      const testLayer = layer(
        {
          read: Effect.sync(() => stored),
          write: (text) =>
            Effect.sync(() => {
              stored = text;
            }),
        },
        client,
      );
      yield* Effect.gen(function* () {
        const account = yield* Account;
        const failure = yield* Effect.flip(account.signOut);
        assert.strictEqual(deletions, 1);
        assert.strictEqual(stored, undefined);
        assert.strictEqual(failure.status, 500);
        assert.include(failure.message, "Signed out here, but Cerium couldn't remove this device");
        assert.include(failure.message, "The relay couldn't remove the device.");
        const current = Option.getOrThrow(yield* Stream.runHead(account.changes));
        assert.strictEqual(current._tag, "SignedOut");
        if (current._tag === "SignedOut") assert.strictEqual(current.error, failure.message);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("does no relay work while already signed out", () =>
    Effect.gen(function* () {
      const testLayer = layer({ read: Effect.succeed(undefined), write: () => Effect.void }, noHttp);
      yield* Effect.gen(function* () {
        const account = yield* Account;
        yield* account.signOut;
      }).pipe(Effect.provide(testLayer));
    }),
  );
});
