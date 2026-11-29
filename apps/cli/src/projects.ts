import { readRuntimeConnection } from "@cerium/backend/runtime";
import { MachineRpcs } from "@cerium/rpc";
import { Effect, Layer, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

/** Use the daemon's authenticated loopback RPC so the terminal and remote devices share its projects. */
export async function projectCommand({
  dataDirectory,
  folder,
  url,
}: {
  readonly dataDirectory: string;
  readonly folder: string;
  readonly url: string | undefined;
}) {
  const connection = readRuntimeConnection(dataDirectory);
  if (!connection) throw new Error(`Start Cerium Host with --data-dir "${dataDirectory}" first.`);
  const endpoint = new URL(connection.url);
  endpoint.searchParams.set("token", connection.token);
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(MachineRpcs);
      const save = (path: string) =>
        client
          .SaveProject({ path })
          .pipe(Effect.tap((project) => Effect.sync(() => console.log(project.path))));
      if (url === undefined) {
        yield* save(folder);
        return;
      }
      yield* Stream.runForEach(client.CloneRepository({ url, folder }), (event) =>
        event._tag === "Progress" ? Effect.sync(() => console.error(event.text)) : save(event.path),
      );
    }).pipe(
      Effect.provide(
        RpcClient.layerProtocolSocket().pipe(
          Layer.provide(Socket.layerWebSocket(endpoint.href)),
          Layer.provide(Socket.layerWebSocketConstructorGlobal),
          Layer.provide(RpcSerialization.layerJson),
        ),
      ),
      Effect.scoped,
    ),
  );
}
