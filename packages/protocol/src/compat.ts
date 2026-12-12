import { Effect, Exit, Schema, SchemaTransformation } from "effect";

// Reading what another version of Cerium wrote. Machines, browsers and the relay run different
// versions, and newer ones add values, events and fields. What an older version can't read mustn't
// hide a thread or end a feed: an enum that grows reads its unknown values as a fallback, and a list
// or feed skips the items it can't read.

/**
 * Opaque JSON value with `unknown` TypeScript type that avoids `Schema.Unknown`'s `isJson`
 * WeakMap tree walk on decode/encode. Safe for payloads already coming from or going to JSON.
 */
export const OpaqueJson: Schema.Codec<unknown, unknown> = Schema.declare(
  (_value: unknown): _value is unknown => true,
  { toCodecJson: () => undefined },
);

/** A schema that reads a value this version doesn't know as `fallback`. */
export const withFallback = <S extends Schema.Top>(schema: S, fallback: S["Type"]) =>
  schema.pipe(Schema.catchDecoding(() => Effect.succeedSome(fallback)));

/** A list that skips the items it can't read, rather than failing as a whole. */
export const LenientArray = <S extends Schema.Codec<unknown, unknown>>(item: S) => {
  const decodeItem = Schema.decodeUnknownExit(item);
  const encodeItem = Schema.encodeSync(item);
  // `Schema.Any` on the encoded side avoids a `toCodecJson` `isJson` tree walk over every element,
  // and `Schema.declare` on the decoded side avoids re-validating items that `decodeItem`/`encodeItem`
  // already validated once.
  const target = Schema.declare((input: unknown): input is ReadonlyArray<S["Type"]> => Array.isArray(input), {
    toCodecJson: () => undefined,
  });
  return Schema.Array(Schema.Any).pipe(
    Schema.decodeTo(
      target,
      SchemaTransformation.transform({
        decode: (items): ReadonlyArray<S["Type"]> => {
          const out: Array<S["Type"]> = [];
          for (let i = 0; i < items.length; i++) {
            const exit = decodeItem(items[i]);
            if (Exit.isSuccess(exit)) out.push(exit.value);
          }
          return out;
        },
        encode: (items): ReadonlyArray<unknown> => {
          const out: Array<unknown> = new Array(items.length);
          for (let i = 0; i < items.length; i++) out[i] = encodeItem(items[i]);
          return out;
        },
      }),
    ),
  );
};

/**
 * One item of a feed, read as `undefined` when this version can't read it, so the feed carries on.
 * Readers skip the `undefined`s.
 */
export const Skippable = <S extends Schema.Codec<unknown, unknown>>(item: S) => {
  const decodeItem = Schema.decodeUnknownExit(item);
  const encodeItem = Schema.encodeSync(item);
  const target = Schema.declare((_input: unknown): _input is S["Type"] | undefined => true, {
    toCodecJson: () => undefined,
  });
  return Schema.Any.pipe(
    Schema.decodeTo(
      target,
      SchemaTransformation.transform({
        decode: (value): S["Type"] | undefined => {
          if (value === undefined) return undefined;
          const exit = decodeItem(value);
          return Exit.isSuccess(exit) ? exit.value : undefined;
        },
        encode: (value): unknown => (value === undefined ? undefined : encodeItem(value)),
      }),
    ),
  );
};
