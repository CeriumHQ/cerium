import { Effect, Option } from "effect";

interface IndexedRows<A extends { readonly id: string }> {
  readonly rows: ReadonlyArray<A>;
  readonly byId: ReadonlyMap<A["id"], A>;
}

const indexRows = <A extends { readonly id: string }>(rows: ReadonlyArray<A>): IndexedRows<A> => {
  const byId = new Map<A["id"], A>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    byId.set(row.id, row);
  }
  return { rows, byId };
};

/** Cache list rows by identity; changing one agent must not decode every agent again. */
export const rememberedRows = <A extends { readonly id: string; readonly createdAt: number }, E>(
  fresh: Effect.Effect<ReadonlyArray<A>, E>,
  one: (id: A["id"]) => Effect.Effect<Option.Option<A>, E>,
  notify: Effect.Effect<void>,
) => {
  let kept: Option.Option<IndexedRows<A>> = Option.none();
  let writes = 0;
  return {
    read: Effect.suspend(() => {
      if (Option.isSome(kept)) return Effect.succeed(kept.value.rows);
      const before = writes;
      return Effect.tap(fresh, (rows) =>
        Effect.sync(() => {
          if (writes === before) kept = Option.some(indexRows(rows));
        }),
      );
    }),
    /** O(1) lookup from memory when the list cache is warm; falls back to single-row query when cold. */
    find: (id: A["id"]): Effect.Effect<Option.Option<A>, E> =>
      Effect.suspend(() =>
        Option.isSome(kept) ? Effect.succeed(Option.fromUndefinedOr(kept.value.byId.get(id))) : one(id),
      ),
    /** Returns the cached list when warm without forcing a full-table load when cold. */
    peek: (): ReadonlyArray<A> | undefined => (Option.isSome(kept) ? kept.value.rows : undefined),
    changed:
      (id: A["id"]) =>
      <B, E2, R>(write: Effect.Effect<B, E2, R>) =>
        Effect.tap(write, () =>
          Effect.gen(function* () {
            const before = ++writes;
            const previous = kept;
            kept = Option.none();
            if (Option.isSome(previous)) {
              const row = yield* one(id);
              if (writes === before) {
                const prevRows = previous.value.rows;
                const index = prevRows.findIndex((item) => item.id === id);
                const rows = [...prevRows];
                if (index >= 0) {
                  if (Option.isSome(row)) rows[index] = row.value;
                  else rows.splice(index, 1);
                } else if (Option.isSome(row)) {
                  rows.push(row.value);
                  rows.sort((a, b) => a.createdAt - b.createdAt);
                }
                kept = Option.some(indexRows(rows));
              }
            }
            yield* notify;
          }),
        ),
    forget: <B, E2, R>(write: Effect.Effect<B, E2, R>) =>
      Effect.tap(write, () =>
        Effect.gen(function* () {
          writes++;
          kept = Option.none();
          yield* notify;
        }),
      ),
  };
};
