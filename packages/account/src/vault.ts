import { Context, Schema, type Effect } from "effect";

// Where a device keeps its Cerium sign-in: the one credential Cerium holds, its own.
// A desktop's backend keeps it with the shell or in a file; the web client in the browser's local
// storage.

/** The sign-in couldn't be read or saved; `message` is written for the user. */
export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  message: Schema.String,
}) {}

/** How the vault protects a saved secret on this computer: OS keychain/DPAPI, or a user-only file. */
export type VaultProtection = "encrypted" | "file";

export class Vault extends Context.Service<
  Vault,
  {
    /** The saved sign-in, if there is one. */
    readonly read: Effect.Effect<string | undefined, VaultError>;
    /** Saves the sign-in, or forgets it with `undefined`. */
    write(value: string | undefined): Effect.Effect<void, VaultError>;
    /** Whether secrets are encrypted by the OS keychain or kept in a user-only (0600) file. */
    readonly protection?: Effect.Effect<VaultProtection>;
  }
>()("cerium/account/Vault") {}
