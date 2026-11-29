import { Account, CLOSE_UNREACHABLE, unreachableReason } from "@cerium/account";
import { BusHttpServer } from "@cerium/bus";
import type { AccountState } from "@cerium/protocol";
import { REMOTE_PROTOCOL, REMOTE_REFUSED_PROTOCOL } from "@cerium/rpc";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { remoteRoutes } from "../src/remote.ts";
import { requireToken } from "../src/rpc.ts";

const signedOut: AccountState = { _tag: "SignedOut" };
const server = HttpRouter.serve(remoteRoutes(requireToken("launch-token")), {
  disableListenLog: true,
  disableLogger: true,
}).pipe(
  Layer.provide(Layer.succeed(Account, { changes: Stream.make(signedOut) } as Account["Service"])),
  Layer.provideMerge(BusHttpServer),
);

describe("the desktop remote endpoint", () => {
  it.live("sends the reason to a current client and keeps the HTTP refusal for older ones", () =>
    HttpServer.addressFormattedWith((address) =>
      Effect.promise(async () => {
        const route = `${address}/remote?machine=desktop-1`;
        assert.strictEqual((await fetch(route)).status, 401);

        const authorized = `${route}&token=launch-token`;
        const old = await fetch(authorized);
        assert.strictEqual(old.status, 503);
        assert.strictEqual(await old.text(), unreachableReason.lost);

        const close = await new Promise<{ protocol: string; code: number; reason: string }>(
          (resolve, reject) => {
            const ws = new WebSocket(authorized.replace(/^http/, "ws"), [
              REMOTE_PROTOCOL,
              REMOTE_REFUSED_PROTOCOL,
            ]);
            ws.addEventListener("error", reject, { once: true });
            ws.addEventListener(
              "close",
              ({ code, reason }) => resolve({ protocol: ws.protocol, code, reason }),
              {
                once: true,
              },
            );
          },
        );
        assert.deepStrictEqual(close, {
          protocol: REMOTE_REFUSED_PROTOCOL,
          code: CLOSE_UNREACHABLE,
          reason: unreachableReason.lost,
        });
      }),
    ).pipe(Effect.provide(server)),
  );
});
