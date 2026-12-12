import {
  AccountProfile,
  AccountState,
  ASSISTANT_MCP_PATH,
  buildQuery,
  ClaimLinkResponse,
  CLOSE_BAD_CREDENTIAL,
  ConnectedAssistants,
  CLOSE_REMOVED,
  CreateLinkResponse,
  DeviceId,
  fitsRelayFrame,
  FRAME_TOO_LARGE,
  formatCredential,
  hashSecret,
  LinkCallback,
  LINK_CALLBACK_PATH,
  isLoopbackName,
  LinkCode,
  LinkHandoffMode,
  parseCredential,
  randomToken,
  RelayMessage,
  relayProtocols,
  type AssistantNotice,
  type ChannelId,
  type ConnectionId,
  type ConnectedAssistant,
  type CloudThreadStateView,
  type ClaimLinkRequest,
  type CreateLinkRequest,
  type Credential,
  type DeviceDraft,
  type DeviceInfo,
  type DeviceMessage,
  type Installation,
  type PushMessage,
  type SyncNotice,
  type ThreadId,
  type TunnelMessage,
} from "@cerium/protocol";
import {
  Context,
  Data,
  Deferred,
  Effect,
  FiberHandle,
  Layer,
  Option,
  PubSub,
  Queue,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
  type Scope,
} from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { Socket } from "effect/socket";

import { Vault } from "./vault.ts";

// A device's Cerium account: signing in through the user's browser, the live connection to the relay
// that keeps the device reachable, and acting on the account's devices. The relay is the source of
// truth; the state here is the last one it sent. A desktop's backend and the web client run the same
// code.

/** A request about the account that failed; `message` is written for the user. */
export class AccountError extends Schema.TaggedError<AccountError>()("AccountError", {
  message: Schema.String,
  /** The relay's HTTP status, when it answered. */
  status: Schema.optionalKey(Schema.Int),
  /** How many seconds the relay asked to wait before trying again, when it refused for too many requests. */
  retryAfter: Schema.optionalKey(Schema.Int),
}) {}

/** Only serialized messages within the relay budget reach the underlying account socket. */
export const writeDeviceFrame = (
  writer: Pick<Socket.Writer, "write">,
  message: DeviceMessage,
): Effect.Effect<void, Socket.SocketError | AccountError> => {
  const json = JSON.stringify(message);
  return fitsRelayFrame(json)
    ? writer.write(json)
    : Effect.fail(new AccountError({ status: 413, message: FRAME_TOO_LARGE }));
};

/** The seconds a response's `Retry-After` asks to wait, when it gives a number of them. */
const retryAfterOf = (response: HttpClientResponse.HttpClientResponse): number | undefined => {
  const seconds = Number(response.headers["retry-after"] ?? "");
  return Number.isInteger(seconds) && seconds > 0 ? seconds : undefined;
};

/** Cerium's own relay. */
export const DEFAULT_RELAY_URL = "https://cerium.nonlooped.xyz";

/**
 * What the relay says besides the account's state: tunnel messages, sync notices, assistants' calls
 * to a desktop, and `RelayLost`
 * when this device's connection to the relay drops, which ends every channel it carried.
 */
export type RelayEvent =
  | TunnelMessage
  | (SyncNotice & { readonly accountId?: string })
  | AssistantNotice
  | { readonly _tag: "RelayLost" };

export interface AccountOptions {
  /** The relay, e.g. `https://cerium.nonlooped.xyz`. */
  readonly relayUrl: string;
  /** How this device describes itself when it signs in; its build, again each time it connects. */
  readonly device: DeviceDraft;
  /** Open the live device socket after sign-in. Account-only CLI commands set this to false. */
  readonly connect?: boolean;
  /** This install, so signing in again takes back its place in the account instead of adding it twice. */
  readonly installation?: Installation | undefined;
  /**
   * Calls `check` whenever the relay connection may have died unnoticed, such as a page shown again
   * or a network back, and returns how to stop. Sleep is noticed anyway, from timers running late.
   * `away` is how many milliseconds the device was away, when it knows; without it the check is as
   * strict as after a long sleep.
   */
  readonly wakes?: (check: (away?: number) => void, connected: () => boolean) => () => void;
  /** How the sign-in page hands this device its code; a device without one can't sign in. */
  readonly handoff?: LinkHandoff | undefined;
}

/** A code the sign-in page handed this device, for the link it names. */
export interface HandedCode {
  readonly link: string;
  readonly code: string;
}

/**
 * A desktop listens on its loopback address, a CLI takes a code pasted into its terminal, and
 * the web client receives the code on its own page.
 */
export interface LinkHandoff {
  /** A manual listener supplies terminal input and needs no loopback callback. */
  readonly mode?: LinkHandoffMode;
  /**
   * Starts taking codes, for as long as the scope lasts: on `callback`, the one a link made before a
   * restart named, or on a new one. The page goes to `returnTo(link)` once it handed one over.
   */
  listen(options: {
    readonly callback?: LinkCallback | undefined;
    readonly returnTo: (link: string) => string;
  }): Effect.Effect<
    { readonly callback?: LinkCallback; readonly next: Effect.Effect<HandedCode | string> },
    AccountError,
    Scope.Scope
  >;
}

/** What the vault keeps once signed in: the credential and what the relay said about the account. */
const Linked = Schema.Struct({
  relayUrl: Schema.String,
  credential: Schema.String,
  account: AccountProfile,
  deviceId: DeviceId,
});
type Linked = typeof Linked.Type;

/**
 * What it keeps while the user confirms in the browser: the link and its secret, so a reload or a
 * restart picks the sign-in back up. The web client leaves the page to confirm.
 */
const Pending = Schema.TaggedStruct("Pending", {
  relayUrl: Schema.String,
  link: CreateLinkResponse,
  secret: Schema.String,
  handoff: Schema.optionalKey(LinkHandoffMode),
  /** Where the page hands a desktop its code, listened on again after a restart. */
  callback: Schema.optionalKey(LinkCallback),
});
type Pending = typeof Pending.Type;

const isLinkCode = Schema.is(LinkCode);

/**
 * What the user entered for a sign-in: the code a manual link's page displayed, or the loopback
 * address a page sent the browser to, with or without its scheme, as an address bar copies it.
 */
const pastedCode = (line: string, pending: Pending): string | undefined => {
  const input = line.trim();
  if (pending.handoff === "manual" && isLinkCode(input)) return input;
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `http://${input}`);
  if (
    url?.protocol !== "http:" ||
    !isLoopbackName(url.hostname) ||
    url.pathname !== LINK_CALLBACK_PATH ||
    url.searchParams.get("link") !== pending.link.id
  )
    return undefined;
  const code = url.searchParams.get("code");
  return isLinkCode(code) ? code : undefined;
};

/** The sign-in waiting on a code, and how to hand it one. */
interface Awaiting {
  readonly pending: Pending;
  readonly submitted: Deferred.Deferred<string>;
}

const SavedJson = Schema.fromJsonString(Schema.Union([Linked, Pending]));
const decodeSaved = Schema.decodeOption(SavedJson);

const decodeLinked = Schema.decodeUnknownOption(Schema.fromJsonString(Linked));

/** The owner of a saved sign-in, once its recorded profile and device match the relay credential. */
export const savedAccountId = (text: string | null, relayUrl: string): string | undefined => {
  const linked = Option.getOrUndefined(decodeLinked(text));
  if (!linked || linked.relayUrl !== relayUrl) return undefined;
  const credential = parseCredential(linked.credential);
  return credential?.accountId === linked.account.id && credential.deviceId === linked.deviceId
    ? credential.accountId
    : undefined;
};

const decodeRelayValue = Schema.decodeUnknownOption(RelayMessage);
const ID_TOKEN = /^[A-Za-z0-9_-]+$/;
const CHANNEL_OR_CONN_TOKEN = /^[A-Za-z0-9_-]{8,64}$/;

const isTunnelPeer = (
  value: unknown,
): value is { readonly device: DeviceId; readonly connection: ConnectionId } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { device?: unknown }).device === "string" &&
  ID_TOKEN.test((value as { device: string }).device) &&
  typeof (value as { connection?: unknown }).connection === "string" &&
  CHANNEL_OR_CONN_TOKEN.test((value as { connection: string }).connection);

/**
 * Fast-path JSON envelope decode for high-frequency tunnel frames (`Receive`, `Closed`,
 * `Undeliverable`, `Gone`), falling back to Effect Schema for all other relay messages without
 * double-parsing JSON.
 */
const decodeRelayFrame = (text: string): RelayMessage | undefined => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const msg = raw as Record<string, unknown>;
  const tag = msg["_tag"];
  if (tag === "Receive") {
    if (
      isTunnelPeer(msg["from"]) &&
      typeof msg["channel"] === "string" &&
      CHANNEL_OR_CONN_TOKEN.test(msg["channel"]) &&
      typeof msg["data"] === "string" &&
      (msg["more"] === undefined || typeof msg["more"] === "boolean")
    ) {
      return {
        _tag: "Receive",
        from: { device: msg["from"].device, connection: msg["from"].connection },
        channel: msg["channel"] as ChannelId,
        data: msg["data"],
        ...(msg["more"] === undefined ? {} : { more: msg["more"] }),
      };
    }
    return undefined;
  }
  if (tag === "Closed") {
    const reason = msg["reason"];
    if (
      isTunnelPeer(msg["from"]) &&
      typeof msg["channel"] === "string" &&
      CHANNEL_OR_CONN_TOKEN.test(msg["channel"]) &&
      (reason === undefined || reason === "tooLarge")
    ) {
      return {
        _tag: "Closed",
        from: { device: msg["from"].device, connection: msg["from"].connection },
        channel: msg["channel"] as ChannelId,
        ...(reason === undefined ? {} : { reason }),
      };
    }
    return undefined;
  }
  if (tag === "Undeliverable") {
    const reason = msg["reason"];
    if (
      typeof msg["channel"] === "string" &&
      CHANNEL_OR_CONN_TOKEN.test(msg["channel"]) &&
      (reason === "offline" || reason === "forbidden")
    ) {
      return {
        _tag: "Undeliverable",
        channel: msg["channel"] as ChannelId,
        reason,
      };
    }
    return undefined;
  }
  if (tag === "Gone") {
    if (typeof msg["connection"] === "string" && CHANNEL_OR_CONN_TOKEN.test(msg["connection"])) {
      return {
        _tag: "Gone",
        connection: msg["connection"] as ConnectionId,
      };
    }
    return undefined;
  }
  return Option.getOrUndefined(decodeRelayValue(raw));
};

/** How often a connected device pings the relay, and how long a silent connection is trusted. */
const PING_EVERY = "15 seconds";
const SILENT_FOR = "40 seconds";
const PRESENCE_EVERY = "30 seconds";
/**
 * How long a check waits for the relay's answer. A suspended page or a sleeping machine often finds
 * its socket still open but dead, which only an unanswered ping tells. After a long absence, or with
 * the network back, the line is likely dead and every moment waited is a phone that can't show
 * anything new yet, so the check is quick; still, a phone's radio takes a moment to wake, and a line
 * that was fine but answered late reconnects and reads everything again.
 */
const CHECK_WITHIN_MS = 2_000;
/**
 * A glance away, at a notification or another app, rarely kills the line: its check waits longer for
 * the answer rather than tear down a working connection the moment the radio is slow.
 */
const BRIEF_CHECK_WITHIN_MS = 5_000;
/** An absence shorter than this is a glance away. */
const BRIEF_AWAY_MS = 30_000;

/** How long a check waits for the relay's answer, after the device was `away` that many milliseconds. */
export const checkWithin = (away?: number) =>
  away !== undefined && away < BRIEF_AWAY_MS ? BRIEF_CHECK_WITHIN_MS : CHECK_WITHIN_MS;
/** A timer running this late means the device slept or its page was suspended. */
const ASLEEP_AFTER_MS = 15_000;
const TICK = "5 seconds";
/** How soon a device that has its code asks again when the relay couldn't be reached. */
const CLAIM_EVERY = "2 seconds";
/** A connection that stayed up this long dropped for a reason of its own, not the relay refusing it. */
const STEADY_FOR_MS = 10_000;

/**
 * Close codes of a line that ended as lines do: normally, going away, with no code, abnormally (the
 * network), or the relay restarting for a deploy.
 */
const DROPPED_CODES: ReadonlySet<number> = new Set([1000, 1001, 1005, 1006, 1012]);

/**
 * Reconnecting after a steady connection drops goes again at once, within a quarter second's
 * jitter; then it backs off from one second to thirty, jittered so devices don't stampede.
 */
const reconnectDelay = (failures: number) => {
  if (failures === 0) return Math.round(Math.random() * 250);
  const base = Math.min(30_000, 1000 * 2 ** (failures - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
};

/** What this device's window shows. */
export type Presence = Omit<Extract<PushMessage, { readonly _tag: "Presence" }>, "_tag">;

/** The relay ended this device's sign-in: it was removed, or its credential isn't valid. */
class SignedOff extends Data.TaggedError("SignedOff")<{ readonly reason: "removed" | "invalid" }> {}

const signedOffMessage = {
  removed: "This device was removed from your Cerium account.",
  invalid: "This device's sign-in is no longer valid. Sign in again.",
} as const;

const unreachable = () =>
  new AccountError({ message: "Can't reach Cerium's cloud. Check your connection and try again." });

export class Account extends Context.Service<
  Account,
  {
    /** The account as this device knows it now, then every change. */
    readonly changes: Stream.Stream<AccountState>;
    /** Starts signing in; the user confirms at the returned page in their browser. */
    readonly signIn: Effect.Effect<{ readonly url: string }, AccountError>;
    readonly cancelSignIn: Effect.Effect<void>;
    /**
     * Hands the sign-in under way what the user entered: the code its page showed, or the address
     * the page sent the browser to. Fails while nothing waits for one, or when it's neither.
     */
    readonly submitCode: (input: string) => Effect.Effect<void, AccountError>;
    /** Removes this device from the account and forgets its sign-in. */
    readonly signOut: Effect.Effect<void, AccountError>;
    rename(deviceId: DeviceId, name: string): Effect.Effect<void, AccountError>;
    /** Removes a device from the account; removing this one signs it out. */
    remove(deviceId: DeviceId): Effect.Effect<void, AccountError>;
    /** Sends a message through the relay; fails while this device isn't connected. */
    send(message: DeviceMessage): Effect.Effect<void, AccountError>;
    /**
     * Tells the relay what this device's window shows, now and again whenever it reconnects, so
     * nobody is notified about what they're looking at.
     */
    reportPresence(presence: Presence): Effect.Effect<void>;
    /**
     * Tells the relay whether this desktop takes the account's assistants' calls, now and again
     * whenever it reconnects.
     */
    offerAssistants(enabled: boolean): Effect.Effect<void>;
    /** The assistants connected to the account, and the address they connect to. */
    readonly assistants: Effect.Effect<
      { readonly url: string; readonly assistants: ReadonlyArray<ConnectedAssistant> },
      AccountError
    >;
    /** Disconnects an assistant from the account: it can do nothing more. */
    disconnectAssistant(id: string): Effect.Effect<void, AccountError>;
    /** Exports every user-facing record stored in the relay for this account as JSON. */
    readonly exportAccountData: Effect.Effect<string, AccountError>;
    /** Permanently deletes all synced relay data for this account and signs out locally. */
    readonly deleteAccountData: Effect.Effect<void, AccountError>;
    /** What the relay says from now on, for as long as the scope lasts. */
    readonly relayEvents: Effect.Effect<PubSub.Subscription<RelayEvent>, never, Scope.Scope>;
    /** Another machine's thread from the cloud copy, undecoded. */
    readThread(
      machine: DeviceId,
      threadId: ThreadId,
      page?: { readonly before?: number; readonly state?: CloudThreadStateView },
    ): Effect.Effect<unknown, AccountError>;
    /**
     * A channel this device opens to a machine, for as long as the scope lasts. A desktop both opens
     * channels and answers them, so answers on its own channels mustn't look like new ones.
     */
    readonly openChannel: Effect.Effect<ChannelId, never, Scope.Scope>;
    /** Whether this device opened the channel, rather than another device. */
    isOwnChannel(channel: ChannelId): boolean;
    /** Direct O(1) listener for a channel opened by this device, bypassing global PubSub fanout. */
    readonly watchChannel?: (
      channel: ChannelId,
      onEvent: (event: RelayEvent) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cerium/account/Account") {
  /** Requires `Vault`, an `HttpClient` and a `WebSocketConstructor`. */
  static readonly layer = (options: AccountOptions) =>
    Layer.effect(
      Account,
      Effect.gen(function* () {
        const vault = yield* Vault;
        const client = yield* HttpClient.HttpClient;
        const webSockets = yield* Socket.WebSocketConstructor;
        const state = yield* SubscriptionRef.make<AccountState>({ _tag: "SignedOut" });
        // The one long-running task: waiting for the browser, then staying connected.
        const session = yield* FiberHandle.make<void, never>();
        /** Writes to the relay while connected. */
        const live = yield* Ref.make<Option.Option<Socket.Writer>>(Option.none());
        const tunnelEvents = yield* PubSub.unbounded<RelayEvent>();
        const ownChannels = new Set<string>();
        const channelListeners = new Map<string, (event: RelayEvent) => void>();
        /** Cached active credential to avoid repeated Vault/Keychain reads on every HTTP request. */
        let cachedCredential: Credential | undefined;
        /**
         * Asks for the connection to be checked now; one waiting check stands for any number, with
         * the quickest of their waits.
         */
        const checks = yield* Queue.sliding<void>(1);
        let checkWait: number | undefined;
        const check = (away?: number) => {
          checkWait = Math.min(checkWait ?? Infinity, checkWithin(away));
          Queue.offerUnsafe(checks, undefined);
        };
        const takeCheck = Queue.take(checks).pipe(
          Effect.map(() => {
            const wait = checkWait ?? CHECK_WITHIN_MS;
            checkWait = undefined;
            return wait;
          }),
        );
        yield* Effect.gen(function* () {
          let last = Date.now();
          while (true) {
            yield* Effect.sleep(TICK);
            const now = Date.now();
            if (now - last > ASLEEP_AFTER_MS) check(now - last);
            last = now;
          }
        }).pipe(Effect.forkScoped);
        /** What the window shows, as last reported; sent again on every connection. */
        let presence: Presence | undefined;
        /** Whether this desktop takes assistants' calls, as last said; sent again on every connection. */
        let offeringAssistants = false;
        const relay = options.relayUrl.replace(/\/+$/, "");

        // ---- The relay's HTTP API ------------------------------------------------------------

        /** The relay's answer, or its refusal's own message. */
        const refusal = (response: HttpClientResponse.HttpClientResponse) =>
          response.json.pipe(
            Effect.orElseSucceed(() => ({})),
            Effect.flatMap((body) => {
              const message =
                typeof body === "object" && body !== null && "message" in body ? body.message : undefined;
              const retryAfter = response.status === 429 ? retryAfterOf(response) : undefined;
              return Effect.fail(
                new AccountError({
                  message:
                    typeof message === "string"
                      ? message
                      : `Cerium's cloud refused the request (${response.status}).`,
                  status: response.status,
                  ...(retryAfter === undefined ? {} : { retryAfter }),
                }),
              );
            }),
          );

        const send = (request: HttpClientRequest.HttpClientRequest) =>
          client.execute(request).pipe(
            Effect.mapError(unreachable),
            Effect.filterOrElse((response) => response.status >= 200 && response.status < 300, refusal),
          );

        const decode =
          <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
          (response: HttpClientResponse.HttpClientResponse) =>
            response.json.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
              Effect.mapError(
                () =>
                  new AccountError({ message: "Cerium's cloud sent an answer Cerium doesn't understand." }),
              ),
            );

        const withCredential = (request: HttpClientRequest.HttpClientRequest, credential: Credential) =>
          request.pipe(HttpClientRequest.bearerToken(formatCredential(credential)));

        const createLink = (body: CreateLinkRequest) =>
          HttpClientRequest.post(`${relay}/api/links`).pipe(
            HttpClientRequest.bodyJson(body),
            Effect.orDie,
            Effect.flatMap(send),
            Effect.flatMap(decode(CreateLinkResponse)),
          );

        const claimLink = (id: string, secret: string, code: string) =>
          HttpClientRequest.post(`${relay}/api/links/${id}/claim`).pipe(
            HttpClientRequest.bearerToken(secret),
            HttpClientRequest.bodyJson({ code } satisfies ClaimLinkRequest),
            Effect.orDie,
            Effect.flatMap(send),
            Effect.flatMap(decode(ClaimLinkResponse)),
          );

        // ---- State ---------------------------------------------------------------------------

        const update = (change: (current: AccountState) => AccountState) =>
          SubscriptionRef.update(state, change);

        const setConnection = (connection: "connecting" | "online" | "offline") =>
          update((current) => (current._tag === "SignedIn" ? { ...current, connection } : current));

        const save = (saved: Linked | Pending) =>
          Schema.encodeEffect(SavedJson)(saved).pipe(
            Effect.orDie,
            Effect.flatMap((text) => vault.write(text)),
            Effect.tap(() =>
              Effect.sync(() => {
                cachedCredential = "_tag" in saved ? undefined : parseCredential(saved.credential);
              }),
            ),
          );

        /** Forgets the sign-in here, telling the user why when the relay ended it. */
        const forget = (error?: string) =>
          Effect.gen(function* () {
            cachedCredential = undefined;
            const saved = yield* vault.write(undefined).pipe(Effect.result);
            let message = error;
            if (saved._tag === "Failure") {
              const warning = `Cerium couldn't clear this device's saved sign-in: ${saved.failure.message}`;
              yield* Effect.logWarning(warning);
              message = message === undefined ? warning : `${message} ${warning}`;
            }
            yield* SubscriptionRef.set(
              state,
              message === undefined ? { _tag: "SignedOut" } : { _tag: "SignedOut", error: message },
            );
          });

        // ---- The live connection -------------------------------------------------------------

        /** One connection to the relay, until it drops or the relay signs this device off. */
        const connectOnce = (credential: Credential, linked: Linked) =>
          Effect.gen(function* () {
            const query = buildQuery(options.device);
            const socket = yield* Socket.makeWebSocket(
              `${relay.replace(/^http/, "ws")}/api/connect?${query}`,
              {
                protocols: relayProtocols(credential),
                openTimeout: "15 seconds",
              },
            );
            const pull = yield* Socket.readerString(socket);
            const writer = yield* socket.writer;
            yield* Ref.set(live, Option.some(writer));
            yield* Effect.addFinalizer(() =>
              Ref.set(live, Option.none()).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    const lost: RelayEvent = { _tag: "RelayLost" };
                    for (const listener of channelListeners.values()) listener(lost);
                  }),
                ),
                Effect.andThen(PubSub.publish(tunnelEvents, { _tag: "RelayLost" })),
              ),
            );
            yield* writer.write("ping").pipe(Effect.delay(PING_EVERY), Effect.forever, Effect.forkScoped);
            const sendPresence = () =>
              presence === undefined
                ? Effect.void
                : writeDeviceFrame(writer, { _tag: "Presence", ...presence }).pipe(
                    Effect.catchTag("AccountError", () => Effect.void),
                  );
            yield* sendPresence();
            const presenceBeat = Effect.suspend(() =>
              presence?.visible === true ? sendPresence() : Effect.void,
            );
            yield* Effect.sleep(PRESENCE_EVERY).pipe(
              Effect.andThen(presenceBeat),
              Effect.forever,
              Effect.forkScoped,
            );
            if (offeringAssistants) {
              yield* writeDeviceFrame(writer, { _tag: "OfferAssistants", enabled: true }).pipe(
                Effect.catchTag("AccountError", () => Effect.void),
              );
            }
            // A connection this new needs no check.
            yield* Queue.clear(checks);
            checkWait = undefined;
            // Only a pong answers a check: other frames may have been on their way already.
            const pongs = yield* Queue.sliding<void>(1);
            const checking = Effect.gen(function* () {
              while (true) {
                const wait = yield* takeCheck;
                yield* Queue.clear(pongs);
                yield* writer.write("ping");
                // The answer ends the wait, so the next check, perhaps a quicker one, goes at once.
                const answered = yield* Queue.take(pongs).pipe(Effect.timeoutOption(wait));
                if (Option.isNone(answered)) {
                  return yield* new Socket.SocketError({
                    reason: new Socket.SocketReadError({ cause: "unanswered" }),
                  });
                }
              }
            });
            const reading = Effect.gen(function* () {
              let roster: DeviceInfo[] = [];
              while (true) {
                const frames = yield* pull.pipe(
                  Effect.timeoutOrElse({
                    duration: SILENT_FOR,
                    orElse: () =>
                      Effect.fail(
                        new Socket.SocketError({ reason: new Socket.SocketReadError({ cause: "silent" }) }),
                      ),
                  }),
                );
                for (const frame of frames) {
                  if (frame === "pong") {
                    Queue.offerUnsafe(pongs, undefined);
                    continue;
                  }
                  const message = decodeRelayFrame(frame);
                  if (message === undefined) {
                    // The relay and this build disagree on a message: reported, never with the frame.
                    yield* Effect.logWarning("Couldn't read a message from the relay").pipe(
                      Effect.annotateLogs({ report: "relay", kind: "decode" }),
                    );
                    continue;
                  }
                  if (message._tag === "SignedOut") return yield* new SignedOff({ reason: message.reason });
                  if (message._tag !== "State") {
                    if (
                      message._tag === "Receive" ||
                      message._tag === "Closed" ||
                      message._tag === "Undeliverable"
                    ) {
                      const direct = channelListeners.get(message.channel);
                      if (direct !== undefined) {
                        direct(message);
                        continue;
                      }
                    } else if (message._tag === "Gone") {
                      for (const listener of channelListeners.values()) listener(message);
                    }
                    yield* PubSub.publish(
                      tunnelEvents,
                      message._tag === "AccountThreads"
                        ? { ...message, accountId: credential.accountId }
                        : message,
                    );
                    continue;
                  }
                  if (message.account.id !== credential.accountId || message.self !== credential.deviceId) {
                    return yield* new SignedOff({ reason: "invalid" });
                  }
                  if (message.more === true) {
                    for (const device of message.devices) roster.push(device);
                    continue;
                  }
                  yield* SubscriptionRef.set(state, {
                    _tag: "SignedIn",
                    account: message.account,
                    deviceId: linked.deviceId,
                    connection: "online",
                    devices: roster.length === 0 ? message.devices : [...roster, ...message.devices],
                  });
                  roster = [];
                }
              }
            });
            return yield* Effect.raceFirst(reading, checking);
          }).pipe(
            Effect.scoped,
            Effect.provideService(Socket.WebSocketConstructor, webSockets),
            Effect.catchTag("SocketError", (error) => {
              const reason = error.reason;
              if (reason._tag === "SocketCloseError" && reason.code === CLOSE_REMOVED) {
                return Effect.fail(new SignedOff({ reason: "removed" }));
              }
              if (reason._tag === "SocketCloseError" && reason.code === CLOSE_BAD_CREDENTIAL) {
                return Effect.fail(new SignedOff({ reason: "invalid" }));
              }
              // A line that dropped closes normally or not at all; any other code is the relay's own
              // failure, and is reported (apps/backend/src/reports.ts) before reconnecting as usual.
              if (reason._tag === "SocketCloseError" && !DROPPED_CODES.has(reason.code)) {
                return Effect.logWarning(`The relay closed the connection with code ${reason.code}`).pipe(
                  Effect.annotateLogs({ report: "relay", kind: "close", code: reason.code }),
                );
              }
              return Effect.void;
            }),
          );

        /** Stays connected, backing off between attempts, until the relay signs this device off. */
        const stayConnected = (linked: Linked) =>
          Effect.gen(function* () {
            const credential = parseCredential(linked.credential);
            if (credential === undefined) return yield* forget(signedOffMessage.invalid);
            if (options.connect === false) return;
            const { wakes } = options;
            if (wakes !== undefined) {
              yield* Effect.acquireRelease(
                Effect.sync(() => wakes(check, () => Option.isSome(Ref.getUnsafe(live)))),
                (stop) => Effect.sync(stop),
              );
            }
            let failures = 0;
            while (true) {
              const online = yield* SubscriptionRef.get(state).pipe(
                Effect.map((current) => current._tag === "SignedIn" && current.connection === "online"),
              );
              if (!online) yield* setConnection("connecting");
              const began = Date.now();
              const ended = yield* connectOnce(credential, linked).pipe(
                Effect.as(undefined),
                Effect.catchTag("SignedOff", Effect.succeed),
              );
              if (ended !== undefined) return yield* forget(signedOffMessage[ended.reason]);
              const wasOnline = yield* SubscriptionRef.get(state).pipe(
                Effect.map((current) => current._tag === "SignedIn" && current.connection === "online"),
              );
              // One that keeps dropping as soon as it's up waits a moment each time.
              failures = wasOnline ? (Date.now() - began >= STEADY_FOR_MS ? 0 : 1) : failures + 1;
              yield* setConnection("offline");
              // A check meanwhile, such as the page shown again, tries again at once.
              yield* Effect.raceFirst(Effect.sleep(reconnectDelay(failures)), takeCheck);
            }
          }).pipe(Effect.scoped);

        const setSignedIn = (linked: Linked) =>
          SubscriptionRef.set(state, {
            _tag: "SignedIn",
            account: linked.account,
            deviceId: linked.deviceId,
            connection: options.connect === false ? "offline" : "connecting",
            devices: [],
          });

        const start = (linked: Linked) =>
          setSignedIn(linked).pipe(
            Effect.andThen(FiberHandle.run(session, stayConnected(linked))),
            Effect.asVoid,
          );

        // ---- Signing in ----------------------------------------------------------------------

        let awaiting: Awaiting | undefined;

        /**
         * Waits for the page to hand over this link's code once the user confirms, or for the user
         * to enter it (`submitCode`), claims the link with it, then saves the sign-in and connects.
         */
        const waitForBrowser = (
          pending: Pending,
          next: Effect.Effect<HandedCode | string>,
          started?: Deferred.Deferred<{ readonly url: string }, AccountError>,
        ) =>
          Effect.gen(function* () {
            const { link, secret } = pending;
            const submitted = yield* Deferred.make<string>();
            const waiting: Awaiting = { pending, submitted };
            awaiting = waiting;
            // Codes for other links, which a page someone else sent the user might bring, are no use.
            const handed = yield* Effect.gen(function* () {
              yield* signingIn(pending);
              if (started !== undefined) yield* Deferred.succeed(started, { url: link.url });
              while (true) {
                const got = yield* Effect.race(
                  next,
                  Deferred.await(submitted).pipe(Effect.map((code) => ({ link: link.id, code }))),
                );
                if (typeof got === "string") {
                  if (options.handoff?.mode === "manual") {
                    const code = pastedCode(got, pending);
                    if (code !== undefined) return code;
                  }
                } else if (got.link === link.id) return got.code;
              }
            }).pipe(
              Effect.timeoutOption(Math.max(0, link.expiresAt - Date.now())),
              Effect.ensuring(
                Effect.sync(() => {
                  if (awaiting === waiting) awaiting = undefined;
                }),
              ),
            );
            if (Option.isNone(handed))
              return yield* forget("The sign-in wasn't confirmed in time. Try again.");
            while (Date.now() < link.expiresAt) {
              const claim = yield* claimLink(link.id, secret, handed.value).pipe(
                Effect.map((answer) => ({ answer })),
                Effect.catch((error: AccountError) => Effect.succeed({ error })),
              );
              if ("answer" in claim && claim.answer._tag === "Linked") {
                const credential = {
                  accountId: claim.answer.account.id,
                  deviceId: claim.answer.deviceId,
                  secret,
                };
                const linked: Linked = {
                  relayUrl: relay,
                  credential: formatCredential(credential),
                  account: claim.answer.account,
                  deviceId: claim.answer.deviceId,
                };
                const saved = yield* save(linked).pipe(Effect.result);
                if (saved._tag === "Failure") {
                  return yield* SubscriptionRef.set(state, {
                    _tag: "SignedOut",
                    error: saved.failure.message,
                  });
                }
                yield* setSignedIn(linked);
                return linked;
              }
              // Gone or refused: this link won't be confirmed. Anything else is worth asking again.
              if ("error" in claim && (claim.error.status === 410 || claim.error.status === 403)) break;
              // Asked to slow down, it waits as long as the relay says.
              const wait = "error" in claim ? claim.error.retryAfter : undefined;
              yield* Effect.sleep(wait === undefined ? CLAIM_EVERY : `${wait} seconds`);
            }
            yield* forget("The sign-in couldn't be finished. Try again.");
          });

        /** What the user enters in the UI or CLI goes to the link waiting on it, if any. */
        const submitCode = (input: string) =>
          Effect.gen(function* () {
            const waiting = awaiting;
            if (waiting === undefined || (yield* SubscriptionRef.get(state))._tag !== "SigningIn")
              return yield* new AccountError({ message: "This device isn't waiting for a sign-in code." });
            const code = pastedCode(input, waiting.pending);
            if (code === undefined)
              return yield* new AccountError({
                message:
                  waiting.pending.handoff === "manual"
                    ? "That doesn't look like the confirmation code. Copy it from the sign-in page."
                    : "That isn't the address the sign-in page sent your browser to.",
              });
            if (!(yield* Deferred.succeed(waiting.submitted, code)))
              return yield* new AccountError({ message: "A sign-in code was already submitted." });
          });

        const { handoff } = options;
        const noHandoff = new AccountError({ message: "This device can't sign in to Cerium." });
        /** Where the page goes once it handed a desktop its code: back to say how it went. */
        const returnTo = (link: string) => `${relay}/link#${link}`;

        const signingIn = (pending: Pending) =>
          SubscriptionRef.set(state, {
            _tag: "SigningIn",
            url: pending.link.url,
            expiresAt: pending.link.expiresAt,
            ...(pending.handoff === "manual" ? { handoff: "manual" as const } : {}),
          });

        /** Waits for the browser again on a link a reload or restart found. */
        const resumeLink = (pending: Pending) =>
          handoff === undefined || (pending.handoff === "manual" && handoff.mode !== "manual")
            ? forget()
            : signingIn(pending).pipe(
                Effect.andThen(
                  FiberHandle.run(
                    session,
                    handoff.listen({ callback: pending.callback, returnTo }).pipe(
                      Effect.flatMap((listening) => waitForBrowser(pending, listening.next)),
                      Effect.catch((error: AccountError) => forget(error.message)),
                      Effect.scoped,
                      Effect.flatMap((linked) =>
                        linked === undefined ? Effect.void : stayConnected(linked),
                      ),
                    ),
                  ),
                ),
                Effect.asVoid,
              );

        const signIn = Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          if (current._tag === "SignedIn") {
            return yield* new AccountError({ message: "This device is already signed in." });
          }
          // Opening the page again reuses the link it's waiting on.
          if (current._tag === "SigningIn" && current.expiresAt > Date.now() + 30_000)
            return { url: current.url };
          if (handoff === undefined) return yield* noHandoff;
          // Listening, making the link and waiting on it all run in the session, which ends the
          // listener with it; this waits only until the link is made.
          const started = yield* Deferred.make<{ readonly url: string }, AccountError>();
          yield* FiberHandle.run(
            session,
            Effect.gen(function* () {
              const listening = yield* handoff.listen({ returnTo });
              const secret = randomToken(32);
              const secretHash = yield* Effect.promise(() => hashSecret(secret));
              const link = yield* createLink({
                device: options.device,
                secretHash,
                ...(handoff.mode === undefined ? {} : { handoff: handoff.mode }),
                ...(options.installation === undefined ? {} : { installation: options.installation }),
                ...(listening.callback === undefined ? {} : { callback: listening.callback }),
              });
              const pending: Pending = {
                _tag: "Pending",
                relayUrl: relay,
                link,
                secret,
                ...(handoff.mode === undefined ? {} : { handoff: handoff.mode }),
                ...(listening.callback === undefined ? {} : { callback: listening.callback }),
              };
              // Best effort: without it, the sign-in still finishes unless this device restarts first.
              yield* save(pending).pipe(Effect.ignore);
              return yield* waitForBrowser(pending, listening.next, started);
            }).pipe(
              Effect.catch((error: AccountError) => Deferred.fail(started, error).pipe(Effect.asVoid)),
              // Cancelled before the link was made, the caller hears so; done, this does nothing.
              Effect.ensuring(
                Deferred.fail(started, new AccountError({ message: "Signing in was cancelled." })),
              ),
              Effect.scoped,
              Effect.flatMap((linked) => (linked === undefined ? Effect.void : stayConnected(linked))),
            ),
          );
          return yield* Deferred.await(started);
        });

        const cancelSignIn = Effect.gen(function* () {
          if ((yield* SubscriptionRef.get(state))._tag !== "SigningIn") return;
          yield* FiberHandle.clear(session);
          yield* forget();
        });

        // ---- Acting on devices ---------------------------------------------------------------

        const readSaved = (text: string | undefined) =>
          text === undefined ? undefined : Option.getOrUndefined(decodeSaved(text));

        const readVaultCredential = vault.read.pipe(
          Effect.mapError((error) => new AccountError({ message: error.message })),
          Effect.map(readSaved),
          Effect.flatMap((saved) => {
            const credential =
              saved === undefined || "_tag" in saved ? undefined : parseCredential(saved.credential);
            cachedCredential = credential;
            return credential === undefined
              ? Effect.fail(new AccountError({ message: "This device isn't signed in." }))
              : Effect.succeed(credential);
          }),
        );

        const signedIn = Effect.suspend(() =>
          cachedCredential !== undefined ? Effect.succeed(cachedCredential) : readVaultCredential,
        );

        const sendAuthenticated = (request: HttpClientRequest.HttpClientRequest) =>
          Effect.gen(function* () {
            const credential = yield* signedIn;
            return yield* send(withCredential(request, credential)).pipe(
              Effect.tapError((error) =>
                error.status !== 401
                  ? Effect.void
                  : Effect.gen(function* () {
                      const current = yield* readVaultCredential;
                      // A response can arrive after another sign-in replaced the rejected credential.
                      if (formatCredential(current) !== formatCredential(credential)) return;
                      yield* FiberHandle.clear(session);
                      yield* forget(signedOffMessage.invalid);
                    }).pipe(Effect.ignore),
              ),
            );
          });

        const deviceRequest = (
          make: (url: string) => HttpClientRequest.HttpClientRequest,
          deviceId: DeviceId,
          body?: unknown,
        ) =>
          Effect.gen(function* () {
            let request = make(`${relay}/api/devices/${deviceId}`);
            if (body !== undefined)
              request = yield* HttpClientRequest.bodyJson(request, body).pipe(Effect.orDie);
            yield* sendAuthenticated(request);
          });

        const signOut = Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          if (current._tag === "SigningIn") return yield* cancelSignIn;
          if (current._tag !== "SignedIn") return;
          const saved = yield* readVaultCredential.pipe(Effect.result);
          cachedCredential = undefined;
          yield* vault.write(undefined).pipe(
            Effect.mapError(
              (error) =>
                new AccountError({
                  message: `Cerium couldn't clear this device's saved sign-in: ${error.message}`,
                }),
            ),
          );
          // Stop reconnecting first, so the relay closing the socket isn't taken as a dropped line.
          yield* FiberHandle.clear(session);
          // The local boundary takes effect even if the browser closes while removal is in flight.
          yield* SubscriptionRef.set(state, { _tag: "SignedOut" });
          const removal =
            saved._tag === "Failure"
              ? Effect.fail(saved.failure)
              : saved.success.accountId !== current.account.id || saved.success.deviceId !== current.deviceId
                ? Effect.fail(new AccountError({ message: "This device's saved sign-in changed." }))
                : send(
                    withCredential(
                      HttpClientRequest.delete(`${relay}/api/devices/${current.deviceId}`),
                      saved.success,
                    ),
                  );
          yield* removal.pipe(
            Effect.asVoid,
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.fail(new AccountError({ message: "The relay didn't answer in time." })),
            }),
            Effect.mapError(
              (error) =>
                new AccountError({
                  ...(error.status === undefined ? {} : { status: error.status }),
                  message: `Signed out here, but Cerium couldn't remove this device from your account: ${error.message}`,
                }),
            ),
            Effect.tapError((error) =>
              Effect.andThen(
                Effect.logWarning(error.message),
                update((current) =>
                  current._tag === "SignedOut" ? { ...current, error: error.message } : current,
                ),
              ),
            ),
          );
        });

        // ---- Startup -------------------------------------------------------------------------

        const saved = yield* vault.read.pipe(Effect.result);
        if (saved._tag === "Failure") {
          yield* Effect.logWarning(`Couldn't read the saved sign-in: ${saved.failure.message}`);
          yield* SubscriptionRef.set(state, {
            _tag: "SignedOut",
            error: "Cerium couldn't read this device's sign-in. Sign in again.",
          });
        } else if (saved.success !== undefined) {
          const found = readSaved(saved.success);
          // A sign-in for another relay (a development one, say) can't be used here.
          if (found === undefined || found.relayUrl !== relay) yield* forget();
          else if (!("_tag" in found)) {
            const credential = parseCredential(found.credential);
            if (credential?.accountId === found.account.id && credential.deviceId === found.deviceId) {
              cachedCredential = credential;
              yield* start(found);
            } else yield* forget(signedOffMessage.invalid);
          } else if (found.link.expiresAt > Date.now()) yield* resumeLink(found);
          else yield* forget();
        }

        const sendFrame = (message: DeviceMessage) =>
          Ref.get(live).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.fail(unreachable()),
                onSome: (writer) =>
                  writeDeviceFrame(writer, message).pipe(
                    Effect.mapError((error) => (error._tag === "AccountError" ? error : unreachable())),
                  ),
              }),
            ),
          );

        return Account.of({
          send: sendFrame,
          reportPresence: (next) =>
            Effect.suspend(() => {
              presence = next;
              // Offline, it goes when the connection comes back.
              return sendFrame({ _tag: "Presence", ...next }).pipe(Effect.ignore);
            }),
          offerAssistants: (enabled) =>
            Effect.suspend(() => {
              offeringAssistants = enabled;
              return sendFrame({ _tag: "OfferAssistants", enabled }).pipe(Effect.ignore);
            }),
          assistants: Effect.gen(function* () {
            const response = yield* sendAuthenticated(HttpClientRequest.get(`${relay}/api/assistants`));
            const { assistants } = yield* decode(ConnectedAssistants)(response);
            return { url: `${relay}${ASSISTANT_MCP_PATH}`, assistants };
          }),
          disconnectAssistant: (id) =>
            sendAuthenticated(
              HttpClientRequest.delete(`${relay}/api/assistants/${encodeURIComponent(id)}`),
            ).pipe(Effect.asVoid),
          exportAccountData: Effect.gen(function* () {
            const response = yield* sendAuthenticated(HttpClientRequest.get(`${relay}/api/account/export`));
            return yield* response.text.pipe(
              Effect.mapError(
                () => new AccountError({ message: "Cerium's cloud sent an export Cerium couldn't read." }),
              ),
            );
          }),
          deleteAccountData: Effect.gen(function* () {
            yield* sendAuthenticated(HttpClientRequest.delete(`${relay}/api/account`));
            yield* FiberHandle.clear(session);
            yield* forget();
          }),
          relayEvents: PubSub.subscribe(tunnelEvents),
          readThread: (machine, threadId, page) =>
            Effect.gen(function* () {
              const query = new URLSearchParams();
              if (page !== undefined) {
                query.set("page", "1");
                if (page.before !== undefined) query.set("before", String(page.before));
                if (page.state !== undefined) query.set("state", page.state);
              }
              const request = HttpClientRequest.get(`${relay}/api/sync/${machine}/${threadId}`, {
                urlParams: query,
              });
              const response = yield* sendAuthenticated(request);
              return yield* response.json.pipe(
                Effect.mapError(
                  () => new AccountError({ message: "Cerium's cloud sent a thread Cerium can't read." }),
                ),
              );
            }),
          openChannel: Effect.acquireRelease(
            Effect.sync(() => {
              const channel = randomToken(12) as ChannelId;
              ownChannels.add(channel);
              return channel;
            }),
            (channel) => Effect.sync(() => ownChannels.delete(channel)),
          ),
          isOwnChannel: (channel) => ownChannels.has(channel),
          watchChannel: (channel, onEvent) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                channelListeners.set(channel, onEvent);
              }),
              () =>
                Effect.sync(() => {
                  channelListeners.delete(channel);
                }),
            ),
          changes: SubscriptionRef.changes(state),
          signIn,
          cancelSignIn,
          submitCode,
          signOut,
          rename: (deviceId, name) => deviceRequest(HttpClientRequest.patch, deviceId, { name }),
          remove: (deviceId) =>
            Effect.gen(function* () {
              const current = yield* SubscriptionRef.get(state);
              if (current._tag === "SignedIn" && current.deviceId === deviceId) return yield* signOut;
              yield* deviceRequest(HttpClientRequest.delete, deviceId);
            }),
        });
      }),
    );
}
