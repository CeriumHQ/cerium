const encoder = new TextEncoder();

export const utf8Bytes = (text: string): number => encoder.encode(text).byteLength;
export const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

/** Application limit for a complete JSON message on either account WebSocket writer. */
export const MAX_RELAY_FRAME_BYTES = 1024 * 1024;
export const FRAME_TOO_LARGE = "This message is too large for this remote connection.";

/** Already-serialized JSON, including the envelope and any escaping of tunneled strings. */
export const fitsRelayFrame = (json: string): boolean =>
  json.length * 3 <= MAX_RELAY_FRAME_BYTES ||
  (json.length <= MAX_RELAY_FRAME_BYTES && utf8Bytes(json) <= MAX_RELAY_FRAME_BYTES);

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
  while (end < text.length) {
    const point = text.codePointAt(end)!;
    let size: number;
    if (point === 34 || point === 92) size = 2; // quote or backslash
    else if (point < 32) size = [8, 9, 10, 12, 13].includes(point) ? 2 : 6;
    else if (point < 128) size = 1;
    else if (point < 2048) size = 2;
    else if (point >= 0xd800 && point <= 0xdfff) size = 6; // escaped lone surrogate
    else size = point <= 0xffff ? 3 : 4;
    if (bytes + size > limit) break;
    bytes += size;
    end += point <= 0xffff ? 1 : 2;
  }
  return end;
};
