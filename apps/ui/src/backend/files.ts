import { dataFileUrl } from "@cerium/artifacts";
import type { ProviderId, ToolImageRef } from "@cerium/protocol";
import { IMAGE_CHUNKS_RPC_VERSION } from "@cerium/rpc";
import { Effect, Schedule, Stream } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { knownDrivenRpcVersionAtom } from "./atoms.ts";
import { Backend, connectionEpochAtom } from "./client.ts";
import { machineAtom } from "./machine.ts";

// The user's files as the message box and transcript need them: what `@` and `$` offer, and images.

const readImage = (source: string | ToolImageRef, chunked: boolean) =>
  Backend.use((client) => {
    if (!chunked)
      return (
        typeof source === "string" ? client("ReadImage", { path: source }) : client("ToolImage", source)
      ).pipe(Effect.map(({ mediaType, data }) => `data:${mediaType};base64,${data}`));
    return client("ImageChunks", typeof source === "string" ? { path: source } : source).pipe(
      Stream.runCollect,
      Effect.map(
        (chunks) => `data:${chunks[0]?.mediaType};base64,${chunks.map(({ data }) => data).join("")}`,
      ),
    );
  });

/** Successful image reads stay cached. A transport failure retries when the connection changes. */
const cachedImage = (source: string | ToolImageRef) =>
  Backend.runtime
    .atom((get) => {
      get(machineAtom);
      const version = get(knownDrivenRpcVersionAtom);
      if (version === undefined) return Effect.never;
      return readImage(source, version >= IMAGE_CHUNKS_RPC_VERSION).pipe(
        Effect.tapErrorTag("RpcClientError", () => Effect.sync(() => get(connectionEpochAtom))),
      );
    })
    .pipe(Atom.setIdleTTL("5 minutes"));

/** An image file as a data URL, read through the backend. Kept a while after it scrolls away. */
export const imageAtom = Atom.family((path: string) => cachedImage(path));

/** An image omitted from a tool's history, keyed by its `ToolImageRef` as JSON. */
export const toolImageAtom = Atom.family((key: string) => cachedImage(JSON.parse(key) as ToolImageRef));

/**
 * A local file an artifact names, and how it is read: an image from anywhere, or a data file under
 * the thread's folder (`root`, at `relative`), whose text is embedded only whole.
 */
export type ArtifactFile =
  | { readonly path: string; readonly kind: "image" }
  | {
      readonly path: string;
      readonly kind: "data";
      readonly mediaType: string;
      readonly root: string;
      readonly relative: string;
    };

const readArtifactFile = (file: ArtifactFile, chunked: boolean) =>
  file.kind === "image"
    ? readImage(file.path, chunked)
    : Backend.use((client) => client("ReadFile", { root: file.root, path: file.relative })).pipe(
        Effect.flatMap((preview) =>
          preview._tag === "Text" && !preview.truncated
            ? Effect.succeed(dataFileUrl(file.mediaType, preview.text))
            : Effect.fail(preview),
        ),
      );

/**
 * The local files an artifact names, as data URLs by path; keyed by the files as JSON. One that
 * can't be read is left out, and the page keeps the path it wrote.
 */
export const artifactFilesAtom = Atom.family(
  (key: string): Atom.Atom<AsyncResult.AsyncResult<ReadonlyMap<string, string>, unknown>> => {
    const files = JSON.parse(key) as ReadonlyArray<ArtifactFile>;
    return files.length === 0
      ? Atom.make(AsyncResult.success(new Map()))
      : Backend.runtime
          .atom((get) => {
            get(machineAtom);
            const version = get(knownDrivenRpcVersionAtom);
            if (version === undefined) return Effect.never;
            const chunked = version >= IMAGE_CHUNKS_RPC_VERSION;
            return Effect.forEach(
              files,
              (file) =>
                readArtifactFile(file, chunked).pipe(
                  Effect.map((url) => [file.path, url] as const),
                  Effect.orElseSucceed(() => undefined),
                ),
              { concurrency: 4 },
            ).pipe(
              Effect.map(
                (read): ReadonlyMap<string, string> => new Map(read.filter((entry) => entry !== undefined)),
              ),
            );
          })
          .pipe(Atom.setIdleTTL("5 minutes"));
  },
);

/** Files and folders matching a query; keyed `cwd` and query on separate lines. */
const searchWorkspace = (key: string) => {
  const [cwd = "", ...rest] = key.split("\n");
  return Backend.use((client) => client("SearchWorkspace", { cwd, query: rest.join("\n") }));
};

export const workspaceSearchAtom = Atom.family((key: string) => Backend.runtime.atom(searchWorkspace(key)));

/** The palette pauses briefly before looking in the chosen project. */
export const paletteFilesAtom = Atom.family((key: string) =>
  Backend.runtime.atom(
    Effect.sleep("180 millis").pipe(Effect.andThen(searchWorkspace(key)), Effect.timeout("10 seconds")),
  ),
);

export const workspaceSearchKey = (cwd: string, query: string) => `${cwd}\n${query}`;

/** The skills a provider's harness offers in a folder; keyed `provider` and folder on separate lines. */
export const skillsAtom = Atom.family((key: string) => {
  const [provider, cwd = ""] = key.split("\n") as [ProviderId, string?];
  return Backend.runtime
    .atom(Backend.use((client) => client("ListSkills", { provider, ...(cwd === "" ? {} : { cwd }) })))
    .pipe(Atom.setIdleTTL("1 minute"));
});

export const skillsKey = (provider: ProviderId, cwd: string | undefined) => `${provider}\n${cwd ?? ""}`;

/**
 * Saving one attached file's bytes, an atom for each file: files attached together save at once, and
 * one shared mutation would interrupt each save with the next and answer every file with the last.
 */
const saveAttachmentAtom = Atom.family((_file: string) =>
  Backend.runtime.fn<{ readonly name: string; readonly mediaType: string; readonly data: string }>()(
    (payload) => Backend.use((client) => client("SaveAttachment", payload)),
  ),
);

/** Saves the bytes of the attached file `file` (any key of its own) and resolves to where they went. */
export const saveAttachment = (
  registry: AtomRegistry.AtomRegistry,
  file: string,
  payload: { readonly name: string; readonly mediaType: string; readonly data: string },
) => {
  const atom = saveAttachmentAtom(file);
  registry.set(atom, payload);
  return Effect.runPromise(AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }));
};

/** The artifacts drawn in a project's threads, newest first; read again when refreshed or reconnected. */
export const projectArtifactsAtom = Atom.family((folder: string) =>
  Backend.runtime.atom((get) => {
    get(connectionEpochAtom);
    return Backend.use((client) => client("ListArtifacts", { folder })).pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 3 }),
    );
  }),
);

/** An artifact drawn as a PNG to keep, in the theme it's given. */
export const renderArtifact = Backend.mutation("RenderArtifact");
