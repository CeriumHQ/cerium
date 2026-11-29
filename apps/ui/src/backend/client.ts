import {
  Account,
  CLOSE_ENDED,
  CLOSE_UNREACHABLE,
  deviceHandlers,
  noBrowserHosting,
  openTunnel,
  refuseEffortRouterKey,
  tunnelFailureReason,
  unreachableReason,
} from "@cerium/account";
import type { DeviceId } from "@cerium/protocol";
import { DeviceRpcs, MachineRpcs, REMOTE_PROTOCOL, REMOTE_REFUSED_PROTOCOL, RPC_TUNNEL } from "@cerium/rpc";
import { Effect, Layer, Schedule, Schema, Stream } from "effect";
import { Atom, AtomRpc, type AtomRegistry } from "effect/reactivity";
import { RpcClient, RpcSerialization, RpcTest } from "effect/rpc";
import { Socket } from "effect/socket";

import { checkRelayNow, WebDevice } from "../web/device.ts";
import { liveness, type ConnectionState, type Liveness } from "./liveness.ts";
import { drivenMachine, onMachineChange } from "./machine.ts";
import { shellBridge, type BackendConnection } from "./shell.ts";
import { WEB } from "./target.ts";

export class BackendUnreachable extends Schema.TaggedError<BackendUnreachable>()("BackendUnreachable", {
  message: Schema.String,
}) {}

/** The packaged app gets its connection from the shell; development asks the Vite dev server. */
const connection = Effect.tryPromise({
  try: async (): Promise<BackendConnection> => {
    const fromShell = await shellBridge()?.backendConnection?.();
    if (fromShell) return fromShell;
    const response = await fetch("/__cerium/connection", { cache: "no-store" });
    if (!response.ok) throw new BackendUnreachable({ message: await response.text() });
    return (await response.json()) as BackendConnection;
  },
  catch: (cause) =>
    cause instanceof BackendUnreachable
      ? cause
      : new BackendUnreachable({ message: `Couldn't reach the Cerium backend: ${String(cause)}` }),
});

export type { ConnectionState };

/** Whether the UI is connected to the machine it drives right now. */
export const connectionAtom = Atom.make<ConnectionState>("connecting").pipe(Atom.keepAlive);

/**
 * Which connection to the driven machine reads belong to. It moves on with every change of
 * `connectionAtom` but a line dropping, so a read made again when it moves keeps its value while the
 * line comes back, then reads afresh what changed meanwhile, which never arrives.
 */
export const connectionEpochAtom = Atom.make(0).pipe(Atom.keepAlive);

/**
 * Why the driven machine can't be reached, as its tunnel last said (the relay lost, the machine not
 * connected to it, a frame too large), while it isn't connected; none when nothing said why.
 */
export const connectionProblemAtom = Atom.make<string | undefined>(undefined).pipe(Atom.keepAlive);

/**
 * Whether the UI is connected to this device's own side right now: a desktop's backend, or for the
 * web client the page itself, which always is.
 */
export const localConnectionAtom = Atom.make<ConnectionState>(WEB ? "connected" : "connecting").pipe(
  Atom.keepAlive,
);

/** Where a connection goes: always this computer's backend, or whichever machine the window drives. */
type Target = "local" | "driven";

const openFailed = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) });

/**
 * Opens a socket, re-reading the connection each time so a restarted dev backend with a new port
 * and token just works. A backend that isn't up yet counts as a failed open, which the client
 * retries. Another machine is reached through this computer's backend at `/remote`.
 */
const desktopSocket = (destination: () => DeviceId | undefined) =>
  Effect.gen(function* () {
    const makeWebSocket = yield* Socket.WebSocketConstructor;
    const { url, token } = yield* connection;
    const machine = destination();
    const query = `token=${encodeURIComponent(token)}`;
    if (machine === undefined) return makeWebSocket(`${url}?${query}`);
    const remote = `${url.replace(/\/rpc$/, "/remote")}?${query}&machine=${encodeURIComponent(machine)}`;
    return yield* Effect.callback<Socket.WebSocketLike, Socket.SocketError>((resume) => {
      const ws = makeWebSocket(remote, [REMOTE_PROTOCOL, REMOTE_REFUSED_PROTOCOL]);
      const cleanup = () => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("close", onClose);
        ws.removeEventListener("error", onError);
      };
      const onOpen = () => {
        if ("protocol" in ws && ws.protocol === REMOTE_REFUSED_PROTOCOL) return;
        cleanup();
        resume(Effect.succeed(ws));
      };
      const onClose = ({ reason }: Socket.WebSocketEvent) => {
        cleanup();
        resume(Effect.fail(openFailed(reason || unreachableReason.silent)));
      };
      const onError = () => {
        cleanup();
        resume(Effect.fail(openFailed(unreachableReason.silent)));
      };
      ws.addEventListener("open", onOpen);
      ws.addEventListener("close", onClose);
      ws.addEventListener("error", onError);
      return Effect.sync(() => {
        cleanup();
        ws.close();
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail(openFailed(unreachableReason.silent)),
      }),
    );
  }).pipe(Effect.mapError((error) => (error._tag === "SocketError" ? error : openFailed(error))));

/**
 * The web client reaches the machine it drives through a tunnel on its own relay connection,
 * open once the machine answers; with none chosen yet, there's nothing to open.
 */
const tunnelSocket = (machine: DeviceId | undefined) =>
  machine === undefined
    ? openFailed("No computer is chosen.")
    : Account.use((account) => openTunnel(account, machine, RPC_TUNNEL));

const openTunnelSocket = Effect.suspend(() => tunnelSocket(drivenMachine()?.id));

/**
 * Where this computer's backend serves a media file straight to the page, in the byte ranges a
 * `<video>` asks for, so it plays while it loads. None in the web client, while the window drives
 * a machine predating range reads or when the local backend connection is unavailable.
 */
export const localMediaUrl = (root: string, path: string, version: number, rangeSupported = false) => {
  const machine = drivenMachine();
  return WEB || (machine !== undefined && !rangeSupported)
    ? Effect.succeed(undefined)
    : connection.pipe(
        Effect.map(({ url, token }) => {
          const media = new URL(url.replace(/\/rpc$/, "/media"));
          media.protocol = media.protocol === "wss:" ? "https:" : "http:";
          // The version makes a changed file load again.
          media.search = new URLSearchParams({
            token,
            root,
            path,
            ...(machine ? { machine: machine.id } : {}),
            v: String(version),
          }).toString();
          return media.href;
        }),
        Effect.orElseSucceed(() => undefined),
      );
};

/** Closed to switch machines; the client then reopens on the new one. */
const SWITCHING = 4000;
/** Closed to open again at once, as `reconnectNow` asks. */
const RECONNECTING = 4001;

/** What `reconnectNow` does to each connection to the driven machine, while it lasts. */
const reconnects = new Set<() => void>();
/** What `reconnectLocalNow` does to connections targeting this computer's local backend. */
const localReconnects = new Set<() => void>();

/**
 * Tries the driven machine again now, as a Retry button asks: the web client checks its relay
 * connection at once (a dead one opens again within a moment), the backoff between attempts starts
 * over, and the connection to the machine opens again. What the window shows of the machine stays
 * while it does.
 */
export const reconnectNow = () => {
  if (WEB) checkRelayNow();
  for (const reconnect of reconnects) reconnect();
};

/** Cuts short local backend reconnect backoff, e.g. right after `cerium-host` comes back up. */
export const reconnectLocalNow = () => {
  for (const reconnect of localReconnects) reconnect();
  if (drivenMachine() === undefined) {
    for (const reconnect of reconnects) reconnect();
  }
};

/**
 * Calls `wake` whenever the page comes back to the screen or the network comes back: a phone
 * resuming the app shouldn't wait out a backoff built up while it was away.
 */
const pageWakes = (wake: () => void) => {
  if (typeof document === "undefined") return () => undefined;
  const shown = () => {
    if (document.visibilityState === "visible") wake();
  };
  document.addEventListener("visibilitychange", shown);
  window.addEventListener("online", wake);
  return () => {
    document.removeEventListener("visibilitychange", shown);
    window.removeEventListener("online", wake);
  };
};
/**
 * How long the driven machine may stay silent before the connection counts as lost. Another machine
 * answers through the relay, where a moment's stall on either computer is no reason to give up.
 */
const DRIVEN_PING_TIMEOUT = "15 seconds";

const backendSocket = <R>(
  open: Effect.Effect<Socket.WebSocketLike, Socket.SocketError, R>,
  target: Target,
  live: Liveness,
  /** Keeps what a failed open or a tunnel's close said about why. */
  report: (problem: string | undefined) => void = () => undefined,
) =>
  Layer.effect(
    Socket.Socket,
    Effect.gen(function* () {
      let current: Socket.WebSocketLike | undefined;
      if (target === "local") {
        const reconnect = () => {
          live.retryNow();
          current?.close(RECONNECTING, "Reconnecting");
        };
        localReconnects.add(reconnect);
        yield* Effect.addFinalizer(() => Effect.sync(() => localReconnects.delete(reconnect)));
      }
      if (target === "driven") {
        const stop = onMachineChange(() => {
          report(undefined);
          live.restart();
          current?.close(SWITCHING, "Switching machines");
        });
        const reconnect = () => {
          live.retryNow();
          current?.close(RECONNECTING, "Reconnecting");
        };
        reconnects.add(reconnect);
        const stopWakes = pageWakes(live.retryNow);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            stop();
            stopWakes();
            reconnects.delete(reconnect);
          }),
        );
      }
      // The wait between attempts comes first, outside the open, so it can be cut short or ended.
      return yield* Socket.fromWebSocket(
        Effect.andThen(
          live.backoff,
          Effect.acquireRelease(
            open.pipe(
              Effect.tapError((error) => Effect.sync(() => report(tunnelFailureReason(error)))),
              Effect.tap((ws) =>
                Effect.sync(() => {
                  current = ws;
                  // A tunnel that ends says why: the relay lost, the machine gone, a frame too large.
                  ws.addEventListener(
                    "close",
                    ({ code, reason }) => {
                      if ((code === CLOSE_UNREACHABLE || code === CLOSE_ENDED) && reason) report(reason);
                    },
                    { once: true },
                  );
                }),
              ),
            ),
            (ws) => Effect.sync(() => ws.close(1000)),
          ),
        ),
      );
    }),
  );

/**
 * A desktop's UI opens WebSockets to its backend; the web client opens tunnels on the page's relay
 * connection, which every client shares.
 */
const socketLayer = (target: Target, live: Liveness, report?: (problem: string | undefined) => void) =>
  WEB
    ? backendSocket(openTunnelSocket, target, live, report).pipe(Layer.provide(WebDevice))
    : backendSocket(
        desktopSocket(() => (target === "driven" ? drivenMachine()?.id : undefined)),
        target,
        live,
        report,
      ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));

/** A short-lived RPC connection pinned to one outbox destination, independent of window navigation. */
export const outboxProtocol = (machine: DeviceId | undefined) => {
  const socket = WEB
    ? Layer.effect(Socket.Socket, Socket.fromWebSocket(tunnelSocket(machine))).pipe(Layer.provide(WebDevice))
    : Layer.effect(
        Socket.Socket,
        Socket.fromWebSocket(
          Effect.acquireRelease(
            desktopSocket(() => machine),
            (ws) => Effect.sync(() => ws.close(1000)),
          ),
        ),
      ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
  return RpcClient.layerProtocolSocket({
    retryPolicy: Schedule.recurs(0),
    pingTimeout: DRIVEN_PING_TIMEOUT,
  }).pipe(Layer.provide(socket), Layer.provide(RpcSerialization.layerJson));
};

/**
 * A call made while the line comes back waits for it, rather than failing on the connection that
 * dropped: a message sent the moment a phone is back in the app goes once the machine answers.
 */
const waitingOutReconnects = (live: Liveness) =>
  Layer.effect(
    RpcClient.Protocol,
    Effect.gen(function* () {
      const protocol = yield* RpcClient.Protocol;
      return RpcClient.Protocol.of({
        ...protocol,
        send: (clientId, request, transferables) =>
          request._tag === "Request"
            ? Effect.andThen(live.settled, protocol.send(clientId, request, transferables))
            : protocol.send(clientId, request, transferables),
      });
    }),
  );

const protocol = (target: Target, registry: AtomRegistry.AtomRegistry) => {
  const live =
    target === "local"
      ? liveness(registry, localConnectionAtom)
      : liveness(registry, connectionAtom, connectionEpochAtom);
  const report =
    target === "driven"
      ? (problem: string | undefined) => registry.set(connectionProblemAtom, problem)
      : undefined;
  return RpcClient.layerProtocolSocket({
    retryTransientErrors: true,
    retryPolicy: Schedule.forever.pipe(Schedule.modifyDelay(() => Effect.sync(live.deferRetry))),
    ...(target === "driven" ? { pingTimeout: DRIVEN_PING_TIMEOUT } : {}),
  }).pipe(
    Layer.provide(socketLayer(target, live, report)),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(
      Layer.succeed(RpcClient.ConnectionHooks, {
        onConnect: Effect.sync(() => {
          report?.(undefined);
          live.connected();
        }),
        onDisconnect: Effect.sync(live.lost),
      }),
    ),
    (socket) => waitingOutReconnects(live).pipe(Layer.provide(socket)),
  );
};

/** The RPC client of the machine the window drives, wired into atoms. */
export class Backend extends AtomRpc.Service<Backend>()("cerium/ui/Backend", {
  group: MachineRpcs,
  protocol: (get) => protocol("driven", get.registry),
}) {}

/** Names the device client's service, which each build makes its own way. */
interface LocalBackendId {
  readonly id: "cerium/ui/LocalBackend";
}

/** A desktop's backend answers the device RPCs over its socket. */
const desktopDevice = () =>
  AtomRpc.Service<LocalBackendId>()("cerium/ui/LocalBackend", {
    group: DeviceRpcs,
    protocol: (get) => protocol("local", get.registry),
  });

/** The web client answers them itself, in the page; a browser runs no agents. */
const webDevice = () =>
  AtomRpc.Service<LocalBackendId>()("cerium/ui/LocalBackend", {
    group: DeviceRpcs,
    protocol: deviceHandlers({
      working: Effect.succeed(Stream.succeed(false)),
      notifications: Effect.succeed(Stream.never),
      saveEffortRouterKey: Effect.succeed(refuseEffortRouterKey),
      browser: Effect.succeed(noBrowserHosting),
    }).pipe(Layer.provideMerge(WebDevice)),
    makeEffect: RpcTest.makeClient(DeviceRpcs, { flatten: true }),
  });

/**
 * This device's own side, whatever the window drives: its Cerium account, the account's threads and
 * whether its own agents are working, which keeps a desktop awake.
 */
export const LocalBackend = WEB ? webDevice() : desktopDevice();
