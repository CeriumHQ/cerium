import { Account, openTunnel } from "@cerium/account";
import { DeviceId } from "@cerium/protocol";
import { MachineRpcs, RPC_TUNNEL, MEDIA_RANGE_RPC_VERSION, byteRange } from "@cerium/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { Effect, Layer, Option, RcMap, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { Files } from "./files.ts";

// A media file the viewer shows, served straight to the page's `<video>`, `<audio>` or `<img>` in the
// byte ranges it asks for, so playback starts once its first pieces arrive and seeking skips ahead,
// instead of the whole file going over the RPC socket as base64 before anything plays.

export const MEDIA_PATH = "/media";

/** Share a remote RPC connection across a player's probes, seeks and concurrent requests. */
const remoteClients = Effect.gen(function* () {
  const account = yield* Account;
  return yield* RcMap.make({
    idleTimeToLive: "30 seconds",
    lookup: (machine: DeviceId) => {
      const transport = RpcClient.layerProtocolSocket({ pingTimeout: "15 seconds" }).pipe(
        Layer.provide(
          Layer.effect(Socket.Socket, Socket.fromWebSocket(openTunnel(account, machine, RPC_TUNNEL))),
        ),
        Layer.provide(RpcSerialization.layerJson),
      );
      return Layer.build(transport).pipe(
        Effect.flatMap((services) => RpcClient.make(MachineRpcs).pipe(Effect.provide(services))),
      );
    },
  });
});

const serve = Effect.fn("Media.serve")(function* (clients: Effect.Success<typeof remoteClients>) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const query = new URL(request.url, "http://localhost").searchParams;
  const root = query.get("root");
  const path = query.get("path");
  if (root === null || path === null) return HttpServerResponse.empty({ status: 400 });
  const remote = query.get("machine");
  if (remote !== null) {
    const id = Schema.decodeUnknownOption(DeviceId)(remote);
    if (Option.isNone(id)) return HttpServerResponse.empty({ status: 400 });
    const account = yield* Account;
    const state = Option.getOrUndefined(yield* Stream.runHead(account.changes));
    if (
      state?._tag !== "SignedIn" ||
      state.connection !== "online" ||
      !state.devices.some(
        (d) =>
          d.id === id.value &&
          d.kind === "desktop" &&
          d.online &&
          (d.rpcVersion ?? 0) >= MEDIA_RANGE_RPC_VERSION,
      )
    )
      return HttpServerResponse.empty({ status: 503 });
    const client = yield* RcMap.get(clients, id.value);
    const file = yield* client.ReadFile({ root, path, streamMedia: true }).pipe(Effect.result);
    if (file._tag === "Failure" && file.failure._tag === "RpcClientError") {
      yield* RcMap.invalidate(clients, id.value);
      return HttpServerResponse.empty({ status: 503 });
    }
    if (file._tag === "Failure" || file.success._tag !== "Media")
      return HttpServerResponse.empty({ status: 404 });
    const { size, mediaType } = file.success;
    const range = byteRange(request.headers["range"], size);
    const headers = { "accept-ranges": "bytes", "cache-control": "no-store" };
    if (range._tag === "Unsatisfiable")
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...headers, "content-range": `bytes */${size}` },
      });
    const part =
      range._tag === "Part" ? { offset: range.start, length: range.end - range.start + 1 } : undefined;
    const body =
      size === 0
        ? Stream.empty
        : client
            .ReadFileBytes(
              { root, path, range: part ?? { offset: 0, length: size } },
              { streamBufferSize: 1 },
            )
            .pipe(Stream.map(({ data }) => Buffer.from(data, "base64")));
    return HttpServerResponse.stream(body, {
      status: part ? 206 : 200,
      contentType: mediaType,
      contentLength: part?.length ?? size,
      headers: {
        ...headers,
        ...(range._tag === "Part" ? { "content-range": `bytes ${range.start}-${range.end}/${size}` } : {}),
      },
    });
  }
  const files = yield* Files;
  const found = yield* files.media(root, path).pipe(Effect.result);
  if (found._tag === "Failure") return HttpServerResponse.text(found.failure.message, { status: 404 });
  const { target, size, mediaType } = found.success;
  const range = byteRange(request.headers["range"], size);
  const headers = { "accept-ranges": "bytes", "cache-control": "no-store" };
  if (range._tag === "Unsatisfiable") {
    return HttpServerResponse.empty({
      status: 416,
      headers: { ...headers, "content-range": `bytes */${size}` },
    });
  }
  return yield* (
    range._tag === "Whole"
      ? HttpServerResponse.file(target, { contentType: mediaType, headers })
      : HttpServerResponse.file(target, {
          status: 206,
          contentType: mediaType,
          offset: range.start,
          bytesToRead: range.end - range.start + 1,
          headers: { ...headers, "content-range": `bytes ${range.start}-${range.end}/${size}` },
        })
  ).pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 404 }))));
});

/** Serves media files to the UI holding this launch's token. Requires `Files` and an `HttpRouter`. */
export const mediaRoutes = (requireToken: Layer.Layer<never>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter;
      const clients = yield* remoteClients;
      yield* router.add("GET", MEDIA_PATH, serve(clients));
    }),
  ).pipe(Layer.provide(requireToken));
