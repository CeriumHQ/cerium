import { randomUUID } from "node:crypto";

import { Vault, VaultError, type VaultProtection } from "@cerium/account";
import { Context, Deferred, Effect, FileSystem, Layer, Path } from "effect";

import type { ParentPort } from "./shell.ts";

// Where the backend keeps its secrets: this machine's Cerium sign-in, Cerium's own credential, and the
// OpenRouter key the user gave the effort router. The packaged shell encrypts them with the OS
// keychain/DPAPI (or a user-only 0600 file on ad hoc macOS builds); a development or headless
// backend keeps them in a user-only 0600 file in its data folder.

/** Which of the shell's secrets: absent for the sign-in. */
type SecretName = "effortRouter";

/** What the backend asks the shell over its parent port, and what the shell answers. */
export interface VaultRequest {
  readonly type: "vault";
  readonly id: string;
  readonly op: "read" | "write" | "protection";
  readonly name?: SecretName;
  /** For a write: the new contents, or `null` to forget them. */
  readonly value?: string | null;
}

export interface VaultReply {
  readonly type: "vault";
  readonly id: string;
  readonly value?: string | null;
  readonly error?: string;
}

const isReply = (message: unknown): message is VaultReply =>
  typeof message === "object" &&
  message !== null &&
  (message as { type?: unknown }).type === "vault" &&
  typeof (message as { id?: unknown }).id === "string";

/** The OpenRouter key the effort router decides with; kept like the sign-in, never sent anywhere else. */
export class EffortRouterKey extends Context.Service<EffortRouterKey, Vault["Service"]>()(
  "cerium/backend/EffortRouterKey",
) {}

/** One of the packaged shell's secrets, asked for over the backend's parent port. */
const shellSecret = (port: ParentPort, name: SecretName | undefined): Vault["Service"] => {
  const waiting = new Map<string, (reply: VaultReply) => void>();
  port.on("message", ({ data }) => {
    if (!isReply(data)) return;
    waiting.get(data.id)?.(data);
    waiting.delete(data.id);
  });

  const ask = (request: Pick<VaultRequest, "op" | "value">) =>
    Effect.gen(function* () {
      const id = randomUUID();
      const answer = yield* Deferred.make<VaultReply>();
      waiting.set(id, (reply) => Deferred.doneUnsafe(answer, Effect.succeed(reply)));
      port.postMessage({
        type: "vault",
        id,
        ...(name === undefined ? {} : { name }),
        ...request,
      } satisfies VaultRequest);
      const reply = yield* Deferred.await(answer).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.fail(new VaultError({ message: "Cerium's window didn't answer in time." })),
        }),
        Effect.ensuring(Effect.sync(() => waiting.delete(id))),
      );
      if (reply.error !== undefined) return yield* new VaultError({ message: reply.error });
      return reply;
    });

  return Vault.of({
    read: ask({ op: "read" }).pipe(Effect.map((reply) => reply.value ?? undefined)),
    write: (value) => ask({ op: "write", value: value ?? null }).pipe(Effect.asVoid),
    protection: ask({ op: "protection" }).pipe(
      Effect.map((reply): VaultProtection => (reply.value === "encrypted" ? "encrypted" : "file")),
      Effect.orElseSucceed((): VaultProtection => "file"),
    ),
  });
};

/** The packaged shell's vault for the sign-in. */
export const shellVault = (port: ParentPort) => Layer.sync(Vault, () => shellSecret(port, undefined));

/** The packaged shell's vault for the effort router's key. */
export const shellEffortRouterKey = (port: ParentPort) =>
  Layer.sync(EffortRouterKey, () => shellSecret(port, "effortRouter"));

/** A development backend's secret: a plain file. `what` names it in errors. */
const fileSecret = (file: string, what: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const failed = (message: string) => () => new VaultError({ message });
    const directory = path.dirname(file);
    const secureDirectory = fs
      .makeDirectory(directory, { recursive: true, mode: 0o700 })
      .pipe(Effect.andThen(process.platform === "win32" ? Effect.void : fs.chmod(directory, 0o700)));
    return Vault.of({
      protection: Effect.succeed("file" as const),
      read: Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return undefined;
        // Tighten files written by older releases before using the saved credentials.
        if (process.platform !== "win32") {
          yield* fs.chmod(directory, 0o700);
          yield* fs.chmod(file, 0o600);
        }
        return yield* fs.readFileString(file);
      }).pipe(Effect.mapError(failed(`Couldn't read ${what}.`))),
      write: (value) =>
        value === undefined
          ? fs.remove(file, { force: true }).pipe(Effect.mapError(failed(`Couldn't forget ${what}.`)))
          : Effect.gen(function* () {
              yield* secureDirectory;
              const pending = file + "." + randomUUID();
              yield* fs
                .writeFileString(pending, value, { flag: "wx", mode: 0o600 })
                .pipe(
                  Effect.andThen(fs.rename(pending, file)),
                  Effect.ensuring(fs.remove(pending, { force: true }).pipe(Effect.ignore)),
                );
            }).pipe(Effect.mapError(failed(`Couldn't save ${what}.`))),
    });
  });

/** A development backend's vault for the sign-in. Requires `FileSystem` and `Path`. */
export const fileVault = (file: string) => Layer.effect(Vault, fileSecret(file, "the sign-in"));

/** A development backend's effort router key. Requires `FileSystem` and `Path`. */
export const fileEffortRouterKey = (file: string) =>
  Layer.effect(EffortRouterKey, fileSecret(file, "the effort router's key"));
