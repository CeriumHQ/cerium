import type { AccountState, DeviceId } from "@cerium/protocol";
import { DeviceRpcs } from "@cerium/rpc";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

// `cerium-host login` and `logout` while a host runs in the data directory: they ask that host,
// over the authenticated local RPC its own UI uses, so the device's secret stays in the host, and
// nothing restarts and no agent stops. The code a manual sign-in's page shows is entered here.

/** What these commands need of a running host's device RPCs. */
export interface DaemonAccount {
  readonly WatchAccount: () => Stream.Stream<AccountState, unknown>;
  readonly SignIn: () => Effect.Effect<{ readonly url: string }, unknown>;
  readonly SubmitSignInCode: (payload: { readonly input: string }) => Effect.Effect<void, unknown>;
  readonly CancelSignIn: () => Effect.Effect<void, unknown>;
  readonly SignOut: () => Effect.Effect<void, unknown>;
  readonly RenameDevice: (payload: {
    readonly deviceId: DeviceId;
    readonly name: string;
  }) => Effect.Effect<void, unknown>;
}

export interface DaemonLoginIo {
  readonly relayUrl: string;
  readonly name?: string | undefined;
  /** No browser here: the user opens the page on another computer. */
  readonly manual: boolean;
  readonly print: (text: string) => void;
  readonly warn: (text: string) => void;
  /** Shown before each line the user is asked to enter. */
  readonly prompt: () => void;
  readonly openBrowser: (url: string) => void;
  /** The user's lines, until the returned function stops them. */
  readonly lines: (onLine: (line: string) => void) => () => void;
  /** Calls back on Ctrl-C, until the returned function stops it. */
  readonly interrupted: (onInterrupt: () => void) => () => void;
}

const messageOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : "The running host didn't answer.";

class DaemonAccountError extends Schema.TaggedError<DaemonAccountError>()("DaemonAccountError", {
  message: Schema.String,
}) {}

const who = (state: Extract<AccountState, { _tag: "SignedIn" }>) =>
  state.account.email ?? state.account.name ?? state.account.id;

/** Signs the running host in, the user confirming in a browser and entering a code if it shows one. */
export const loginThrough = (client: DaemonAccount, io: DaemonLoginIo) =>
  Effect.gen(function* () {
    const fail = (message: string) => Effect.fail(new DaemonAccountError({ message }));
    const current = Option.getOrUndefined(yield* Stream.runHead(client.WatchAccount()));
    if (current?._tag === "SignedIn") return io.print(`Already signed in as ${who(current)}.`);
    const { url } = yield* client.SignIn();
    if (URL.parse(url)?.origin !== new URL(io.relayUrl).origin) {
      yield* client.CancelSignIn().pipe(Effect.ignore);
      return yield* fail(
        "The running host signs in through another relay. Pass the --relay-url it was started with.",
      );
    }
    const waiting = Option.getOrUndefined(yield* Stream.runHead(client.WatchAccount()));
    if (waiting?._tag === "SignedOut" || waiting === undefined)
      return yield* fail(waiting?.error ?? "Sign-in ended before the host was linked.");
    const manual = waiting?._tag === "SigningIn" && waiting.handoff === "manual";
    io.print(`Open this page to link your host:\n\n  ${url}\n`);
    io.print(
      manual
        ? "After confirming in your browser, paste the confirmation code here and press Enter."
        : io.manual
          ? "Once you confirm, the page goes to a 127.0.0.1 address that won't load on another computer. Paste that address here."
          : "Your browser will return to this host automatically. You can also paste its callback address here.",
    );
    if (!io.manual) io.openBrowser(url);
    io.prompt();

    let cancelled = false;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const stopLines = io.lines((line) => {
      if (!line.trim()) return io.prompt();
      void run(
        client.SubmitSignInCode({ input: line.trim() }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              io.warn(messageOf(error));
              io.prompt();
            }),
          ),
        ),
      );
    });
    const stopInterrupt = io.interrupted(() => {
      cancelled = true;
      void run(client.CancelSignIn().pipe(Effect.ignore));
    });
    const result = yield* client.WatchAccount().pipe(
      Stream.filter((state) => state._tag !== "SigningIn"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      Effect.ensuring(
        Effect.sync(() => {
          stopLines();
          stopInterrupt();
        }),
      ),
    );
    if (cancelled) return io.print("Sign-in cancelled.");
    if (result?._tag !== "SignedIn")
      return yield* fail(
        (result?._tag === "SignedOut" ? result.error : undefined) ??
          "Sign-in ended before the host was linked.",
      );
    io.print(`Signed in as ${who(result)}.`);
    if (io.name !== undefined)
      yield* client
        .RenameDevice({ deviceId: result.deviceId, name: io.name })
        .pipe(Effect.catch((error) => Effect.sync(() => io.warn(`Couldn't rename it: ${messageOf(error)}`))));
    io.print("The running host is linked to your account; nothing needed restarting.");
  });

/** Signs the running host out. */
export const logoutThrough = (client: DaemonAccount, print: (text: string) => void) =>
  Effect.gen(function* () {
    yield* client.SignOut();
    print("Signed out. The running host keeps working on this computer.");
  });

/** Runs `use` with the device RPCs of the host published at `connection`. */
export const withDaemon = <A>(
  connection: { readonly url: string; readonly token: string },
  use: (client: DaemonAccount) => Effect.Effect<A, unknown>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(DeviceRpcs);
      return yield* use(client);
    }).pipe(
      Effect.provide(
        RpcClient.layerProtocolSocket().pipe(
          Layer.provide(
            Socket.layerWebSocket(`${connection.url}?token=${encodeURIComponent(connection.token)}`),
          ),
          Layer.provide(Socket.layerWebSocketConstructorGlobal),
          Layer.provide(RpcSerialization.layerJson),
        ),
      ),
      Effect.scoped,
      Effect.mapError((error) => new DaemonAccountError({ message: messageOf(error) })),
    ),
  );
