import type { BrowsedFolder, FolderBrowse } from "@cerium/rpc";
import { Effect, Schema } from "effect";
import type { Dirent } from "node:fs";
import { access, mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

import { pathSegments } from "./files.ts";

// The folder browser that chooses a project: one folder of the host's disk at a time, folders only,
// read wherever the backend runs, so the browser, the desktop app and a machine driven from another
// all choose the same way.

/** A folder the browser couldn't list or make; `message` is written for the user. */
export class FolderError extends Schema.TaggedError<FolderError>()("FolderError", {
  message: Schema.String,
}) {}

type PathApi = typeof posix;

/** Folders one listing holds; a folder with more is cut short and says so. */
const MAX_FOLDERS = 2_000;
/** Folders whose `.git` is looked for at once. */
const PROBES = 16;

/**
 * The folders macOS guards in the home folder. Looking inside one asks the user for access, so a
 * listing of home doesn't look for a repository in them; opening one is the user's choice.
 */
const GUARDED_ON_MAC = new Set([
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Movies",
  "Music",
  "Pictures",
]);

/**
 * The absolute folder `input` names: home when it is empty, `~` standing for home. Undefined for a
 * relative path, which has nothing to be relative to.
 */
export const folderTarget = (input: string | undefined, home: string, api: PathApi): string | undefined => {
  const text = input?.trim() ?? "";
  if (text === "" || text === "~") return api.resolve(home);
  if (text.includes("\0")) return undefined;
  if (/^~[\\/]/.test(text)) return api.resolve(home, text.slice(2));
  // `C:` alone is the drive's current folder to Windows; the browser means its top.
  if (api === win32 && /^[a-z]:$/i.test(text)) return `${text.toUpperCase()}\\`;
  return api.isAbsolute(text) ? api.resolve(text) : undefined;
};

/** Whether `name` is one folder's name that can be made inside another, as written. */
export const folderNameProblem = (name: string, api: PathApi): string | undefined => {
  const trimmed = name.trim();
  if (trimmed === "") return "Name the folder.";
  const segments = pathSegments(trimmed, api);
  if (segments === undefined || segments.length !== 1 || segments[0] !== trimmed || trimmed.includes("/"))
    return "A folder's name can't hold a slash or be . or ..";
  return undefined;
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const codeOf = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : undefined;

const unreadable = (path: string, cause: unknown) => {
  const code = codeOf(cause);
  return new FolderError({
    message:
      code === "ENOENT"
        ? `There's no folder at ${path}.`
        : code === "ENOTDIR"
          ? `${path} is a file, not a folder.`
          : code === "EACCES" || code === "EPERM"
            ? `Cerium isn't allowed to read ${path}.`
            : `Cerium couldn't read ${path}.`,
  });
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Each drive Windows has, or the one root anywhere else. */
const rootsOf = async (api: PathApi): Promise<ReadonlyArray<string>> => {
  if (api !== win32) return ["/"];
  const letters = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`);
  const present = await Promise.all(letters.map(exists));
  return letters.filter((_, index) => present[index]);
};

/** Runs `each` over `items`, `limit` at a time. */
const inBatches = async <A, B>(items: ReadonlyArray<A>, limit: number, each: (item: A) => Promise<B>) => {
  const results: Array<B> = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await each(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/** The folder among `dirents`, following links to see whether they lead to one. */
const folderOf = async (folder: string, dirent: Dirent, api: PathApi): Promise<BrowsedFolder | undefined> => {
  const hidden = dirent.name.startsWith(".") ? { hidden: true } : {};
  if (dirent.isDirectory()) return { name: dirent.name, ...hidden };
  if (!dirent.isSymbolicLink()) return undefined;
  const target = await stat(api.join(folder, dirent.name)).catch(() => undefined);
  return target?.isDirectory() === true ? { name: dirent.name, link: true, ...hidden } : undefined;
};

/** Lists the folders inside `input`'s folder, or home's. */
export const browseFolders = Effect.fn("Folders.browse")(function* (
  input: string | undefined,
  api: PathApi = process.platform === "win32" ? win32 : posix,
  home: string = homedir(),
) {
  const path = folderTarget(input, home, api);
  if (path === undefined)
    return yield* new FolderError({
      message: `Enter a full path, such as ${api === win32 ? "C:\\Users\\you\\projects" : "/home/you/projects"}.`,
    });
  const dirents = yield* Effect.tryPromise({
    try: () => readdir(path, { withFileTypes: true }),
    catch: (cause) => unreadable(path, cause),
  });
  const guarded = process.platform === "darwin" && api.resolve(home) === path ? GUARDED_ON_MAC : undefined;
  const listed = yield* Effect.promise(async () => {
    const found = (await inBatches(dirents, PROBES, (dirent) => folderOf(path, dirent, api))).filter(
      (folder): folder is BrowsedFolder => folder !== undefined,
    );
    const sorted = found.toSorted((a, b) => collator.compare(a.name, b.name)).slice(0, MAX_FOLDERS);
    const folders = await inBatches(sorted, PROBES, async (folder) =>
      guarded?.has(folder.name) !== true && (await exists(api.join(path, folder.name, ".git")))
        ? { ...folder, repository: true }
        : folder,
    );
    return { folders, truncated: found.length > MAX_FOLDERS, roots: await rootsOf(api) };
  });
  const parent = api.dirname(path);
  return {
    path,
    ...(parent !== path ? { parent } : {}),
    home: api.resolve(home),
    roots: listed.roots,
    separator: api.sep === "\\" ? "\\" : "/",
    folders: listed.folders,
    ...(listed.truncated ? { truncated: true } : {}),
  } satisfies FolderBrowse;
});

/** Makes a folder named `name` inside `parent`, and gives its path. */
export const createFolder = Effect.fn("Folders.create")(function* (
  parent: string,
  name: string,
  api: PathApi = process.platform === "win32" ? win32 : posix,
) {
  if (!api.isAbsolute(parent)) return yield* new FolderError({ message: "Choose where the folder goes." });
  const problem = folderNameProblem(name, api);
  if (problem !== undefined) return yield* new FolderError({ message: problem });
  const path = api.join(api.resolve(parent), name.trim());
  yield* Effect.tryPromise({
    try: () => mkdir(path),
    catch: (cause) =>
      codeOf(cause) === "EEXIST"
        ? new FolderError({ message: `There's already something named ${name.trim()} there.` })
        : codeOf(cause) === "EACCES" || codeOf(cause) === "EPERM"
          ? new FolderError({ message: `Cerium isn't allowed to make a folder in ${parent}.` })
          : new FolderError({ message: `Cerium couldn't make that folder.` }),
  });
  return { path };
});
