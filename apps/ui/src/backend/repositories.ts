import type { CloneEvent } from "@cerium/rpc";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";

import { Backend } from "./client.ts";

/** One dialog submission. Closing the dialog releases the stream and stops a running clone. */
export const openProject = (folder: string, url?: string) =>
  Backend.runtime
    .atom(
      Stream.unwrap(
        Backend.use((client) => {
          const save = (path: string) =>
            client("SaveProject", { path }).pipe(
              Effect.map((project) => ({ _tag: "Saved" as const, path: project.path })),
            );
          return Effect.succeed(
            url === undefined
              ? Stream.fromEffect(save(folder))
              : client("CloneRepository", { url, folder }).pipe(
                  Stream.mapEffect(
                    Effect.fnUntraced(function* (event: CloneEvent) {
                      if (event._tag === "Cloned") return yield* save(event.path);
                      return event;
                    }),
                  ),
                ),
          );
        }),
      ),
    )
    .pipe(Atom.setIdleTTL(0));

/** Makes a folder a git repository. */
export const initRepository = Backend.mutation("InitRepository");
