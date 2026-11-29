import { isIP } from "node:net";

// Whether a request names this computer's loopback address, as a browser on it does. A page on
// another site that rebinds its own name to 127.0.0.1 still sends that name in `Host`, so only the
// loopback names themselves pass. The port isn't checked: a tunnel or forwarded port reaches the
// same listener under another port, and no web page can choose the name it's reached by.

/** The name in a `Host` header, lowercased and without a trailing dot; undefined if it's malformed. */
export const hostName = (header: string | undefined): string | undefined => {
  if (!header || /[\s/?#@\\]/.test(header)) return undefined;
  const url = URL.parse(`http://${header}`);
  if (!url || url.pathname !== "/") return undefined;
  return url.hostname.replace(/\.$/, "").toLowerCase();
};

/** `localhost` and its subdomains, `127.0.0.0/8` and `[::1]`, which only ever name this computer. */
export const isLoopbackName = (name: string): boolean => {
  const bare = name
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "")
    .toLowerCase();
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  if (isIP(bare) === 4) return bare.startsWith("127.");
  // An IPv4-mapped address, as written or as a URL serializes it (`::ffff:7f00:1`).
  return bare === "::1" || /^::ffff:(?:127\.|7f[0-9a-f]{2}:)/.test(bare);
};

/** Whether a `Host` header names this computer's loopback address, on any port. */
export const isLoopbackHost = (header: string | undefined): boolean => {
  const name = hostName(header);
  return name !== undefined && isLoopbackName(name);
};
