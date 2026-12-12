const encoder = new TextEncoder();
const nodeBuffer = (globalThis as { Buffer?: { byteLength(text: string, encoding: string): number } }).Buffer;

export const utf8Bytes = (text: string): number =>
  nodeBuffer !== undefined ? nodeBuffer.byteLength(text, "utf8") : encoder.encode(text).byteLength;
export const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

/** Fast check whether `text` encodes to at most `limit` UTF-8 bytes without always encoding. */
export const utf8Fits = (text: string, limit: number): boolean =>
  text.length * 3 <= limit || (text.length <= limit && utf8Bytes(text) <= limit);

/** Application limit for a complete JSON message on either account WebSocket writer. */
export const MAX_RELAY_FRAME_BYTES = 1024 * 1024;
export const FRAME_TOO_LARGE = "This message is too large for this remote connection.";

/** Already-serialized JSON, including the envelope and any escaping of tunneled strings. */
export const fitsRelayFrame = (json: string): boolean => utf8Fits(json, MAX_RELAY_FRAME_BYTES);

/** Leaves room for relay message headers and SQLite row keys. */
export const MAX_SYNC_BATCH_BYTES = 900_000;

/** Ordered batches by encoded size, counting array brackets and separators. Callers bound individual rows. */
export function* byteBatches<A>(
  entries: Iterable<A>,
  bytes: (entry: A) => number = jsonBytes,
  limit = MAX_SYNC_BATCH_BYTES,
): Generator<A[]> {
  let batch: A[] = [];
  let size = 2;
  for (const entry of entries) {
    const length = bytes(entry);
    if (batch.length > 0 && size + 1 + length > limit) {
      yield batch;
      batch = [];
      size = 2;
    }
    size += length + (batch.length > 0 ? 1 : 0);
    batch.push(entry);
  }
  if (batch.length > 0) yield batch;
}

/** End of a prefix that fits inside a JSON string, counting UTF-8 bytes and JSON escapes. */
export const jsonStringEnd = (text: string, start: number, limit: number): number => {
  let end = start;
  let bytes = 0;
  const len = text.length;
  while (end < len) {
    const code = text.charCodeAt(end);
    let size: number;
    let step = 1;
    if (code < 128) {
      if (code === 34 || code === 92) size = 2; // quote or backslash
      else if (code < 32)
        size = code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
      else size = 1;
    } else if (code < 2048) {
      size = 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: pair with trailing low surrogate (4 UTF-8 bytes) or escape lone surrogate (6 bytes).
      const next = end + 1 < len ? text.charCodeAt(end + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        size = 4;
        step = 2;
      } else {
        size = 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      size = 6; // escaped lone low surrogate
    } else {
      size = 3;
    }
    if (bytes + size > limit) break;
    bytes += size;
    end += step;
  }
  return end;
};
