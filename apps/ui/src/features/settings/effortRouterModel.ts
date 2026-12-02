import type { SecretProtection } from "@cerium/rpc";

/** Where an OpenRouter account makes its keys. */
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/settings/keys";

/**
 * How this computer stores an OpenRouter key, honestly stated: only OS-keychain-backed builds may
 * claim encryption, while unsigned macOS and headless/dev builds store it in a user-only plain file.
 */
export const keyStorageHint = ({
  protection,
  hasKey,
}: {
  readonly protection: SecretProtection | undefined;
  readonly hasKey: boolean;
}): { readonly text: string; readonly attention: boolean } | undefined => {
  if (protection === "file") {
    return {
      text: hasKey
        ? "Stored unencrypted in a user-only file (0600) on this computer because this build doesn't use the OS keychain. Sent only to OpenRouter."
        : "This build doesn't use the OS keychain, so your key will be stored unencrypted in a user-only file (0600) on this computer. Sent only to OpenRouter.",
      attention: true,
    };
  }
  if (hasKey) return undefined;
  return {
    text:
      protection === "encrypted"
        ? "Kept encrypted in your system keychain and sent only to OpenRouter."
        : "Stored on this computer and sent only to OpenRouter.",
    attention: false,
  };
};

/**
 * What the switch's row says under it, if anything: how to turn the router on without a key, and that
 * a router left on without one (its key file gone) waits for one.
 */
export const routerHint = ({
  enabled,
  hasKey,
  local,
  machineName,
}: {
  readonly enabled: boolean;
  /** Absent while the status is still loading. */
  readonly hasKey: boolean | undefined;
  readonly local: boolean;
  readonly machineName: string | undefined;
}): { readonly text: string; readonly attention: boolean } | undefined => {
  if (hasKey !== false) return undefined;
  if (enabled)
    return {
      text: "Waiting for an OpenRouter key. Until then, agents run at the effort set for them.",
      attention: true,
    };
  return local
    ? { text: "Turns on when you save an OpenRouter key below.", attention: false }
    : { text: `Needs an OpenRouter key from ${machineName ?? "that computer"}.`, attention: false };
};
