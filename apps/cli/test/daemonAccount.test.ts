import type { AccountState, DeviceId } from "@cerium/protocol";
import { CeriumError } from "@cerium/rpc";
import { Effect, SubscriptionRef } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { loginThrough, logoutThrough, type DaemonAccount } from "../src/daemonAccount.ts";

const relayUrl = "https://relay.example";
const code = "c".repeat(40);
const signedIn: AccountState = {
  _tag: "SignedIn",
  account: { id: "user_1", email: "me@example.com" } as never,
  deviceId: "device_1" as DeviceId,
  connection: "online",
  devices: [],
};

/** A running host whose account takes the code its page shows, as a headless one does. */
const fakeHost = (options: { handoff?: "manual"; url?: string } = {}) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make<AccountState>({ _tag: "SignedOut" });
    const calls: string[] = [];
    const client: DaemonAccount = {
      WatchAccount: () => SubscriptionRef.changes(state),
      SignIn: () =>
        SubscriptionRef.set(state, {
          _tag: "SigningIn",
          url: options.url ?? `${relayUrl}/link#1`,
          expiresAt: Date.now() + 60_000,
          ...(options.handoff ? { handoff: options.handoff } : {}),
        }).pipe(Effect.as({ url: options.url ?? `${relayUrl}/link#1` })),
      SubmitSignInCode: ({ input }) => {
        calls.push(`submit ${input}`);
        return input === code
          ? SubscriptionRef.set(state, signedIn)
          : Effect.fail(new CeriumError({ message: "That doesn't look like the confirmation code." }));
      },
      CancelSignIn: () =>
        Effect.sync(() => calls.push("cancel")).pipe(
          Effect.andThen(SubscriptionRef.set(state, { _tag: "SignedOut" })),
        ),
      SignOut: () => Effect.sync(() => void calls.push("signOut")),
      RenameDevice: ({ deviceId, name }) => Effect.sync(() => void calls.push(`rename ${deviceId} ${name}`)),
    };
    return { client, calls, state };
  });

const io = (entered: string[], options: { manual?: boolean; interrupt?: boolean } = {}) => {
  const out: string[] = [];
  const opened: string[] = [];
  return {
    out,
    opened,
    io: {
      relayUrl,
      name: "Office",
      manual: options.manual ?? true,
      print: (text: string) => void out.push(text),
      warn: (text: string) => void out.push(`! ${text}`),
      prompt: () => {},
      openBrowser: (url: string) => void opened.push(url),
      lines: (onLine: (line: string) => void) => {
        const timer = setTimeout(() => entered.forEach(onLine), 10);
        return () => clearTimeout(timer);
      },
      interrupted: (onInterrupt: () => void) => {
        const timer = options.interrupt ? setTimeout(onInterrupt, 10) : undefined;
        return () => clearTimeout(timer);
      },
    },
  };
};

describe("signing in through a running host", () => {
  it("takes the page's code, says what was wrong with other input, and names the device", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* fakeHost({ handoff: "manual" });
        const run = io(["", "not it", code], { manual: false });
        yield* loginThrough(host.client, run.io);
        expect(host.calls).toEqual(["submit not it", `submit ${code}`, "rename device_1 Office"]);
        expect(run.opened).toEqual([`${relayUrl}/link#1`]);
        expect(run.out.join("\n")).toContain("paste the confirmation code");
        expect(run.out).toContain("! That doesn't look like the confirmation code.");
        expect(run.out).toContain("Signed in as me@example.com.");
      }),
    );
  });
  it("opens the browser for a host the page hands its code to by itself", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* fakeHost();
        const run = io([code], { manual: false });
        yield* loginThrough(host.client, run.io);
        expect(run.opened).toEqual([`${relayUrl}/link#1`]);
      }),
    );
  });
  it("cancels on Ctrl-C, and refuses a sign-in page on another relay", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* fakeHost({ handoff: "manual" });
        const run = io([], { interrupt: true });
        yield* loginThrough(host.client, run.io);
        expect(host.calls).toEqual(["cancel"]);
        expect(run.out).toContain("Sign-in cancelled.");
        const other = yield* fakeHost({ url: "https://evil.example/link#1" });
        const error = yield* Effect.flip(loginThrough(other.client, io([]).io));
        expect(String(error)).toMatch(/another relay/);
        expect(other.calls).toEqual(["cancel"]);
      }),
    );
  });
  it("says so when already signed in, and signs out without stopping the host", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* fakeHost();
        yield* SubscriptionRef.set(host.state, signedIn);
        const run = io([]);
        yield* loginThrough(host.client, run.io);
        expect(run.out).toEqual(["Already signed in as me@example.com."]);
        yield* logoutThrough(host.client, run.io.print);
        expect(host.calls).toEqual(["signOut"]);
      }),
    );
  });
  it("reports how a sign-in ended without linking", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* fakeHost({ handoff: "manual" });
        const client: DaemonAccount = {
          ...host.client,
          SubmitSignInCode: () =>
            SubscriptionRef.set(host.state, {
              _tag: "SignedOut",
              error: "The sign-in couldn't be finished.",
            }),
        };
        const error = yield* Effect.flip(loginThrough(client, io([code]).io));
        expect(String(error)).toContain("couldn't be finished");
      }),
    );
  });
});
