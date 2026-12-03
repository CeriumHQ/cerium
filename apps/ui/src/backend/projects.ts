import { BROWSE_FOLDERS_RPC_VERSION } from "@cerium/rpc";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";

import { drivenRpcVersionAtom } from "./atoms.ts";
import { Backend, connectionEpochAtom } from "./client.ts";
import { machineAtom } from "./machine.ts";

// The folders the composer offers to work in, and what the inbox shows about a work thread's
// folder, keyed by the folder's path.

/** The saved projects, most recently used first. Re-read whenever the project picker opens. */
export const savedProjectsAtom = Backend.runtime.atom((get) => {
  get(machineAtom);
  get(connectionEpochAtom);
  return Backend.use((client) => client("ListProjects", undefined));
});

export const saveProject = Backend.mutation("SaveProject");
export const removeProject = Backend.mutation("RemoveProject");
export const checkoutsAtom = Atom.family((root: string) =>
  Backend.runtime
    .atom((get) => {
      get(machineAtom);
      get(connectionEpochAtom);
      return Backend.use((client) => client("ListCheckouts", { root }));
    })
    .pipe(Atom.setIdleTTL("30 seconds")),
);

/**
 * The branch checked out in a folder (a short commit when detached); undefined outside git, and for
 * no folder (`""`).
 */
export const gitBranchAtom = Atom.family((cwd: string) =>
  Backend.runtime
    .atom((get) => {
      get(machineAtom);
      get(connectionEpochAtom);
      return cwd === ""
        ? Effect.succeed<string | undefined>(undefined)
        : Backend.use((client) => client("GitBranch", { cwd })).pipe(Effect.map(({ branch }) => branch));
    })
    .pipe(Atom.setIdleTTL("1 minute")),
);

/** What a thread's worktree holds that its base doesn't, asked for before archiving it. */
export const worktreeChanges = Backend.mutation("WorktreeChanges");

/** The project's own icon as a data URL; undefined when it has none. Rarely changes, so kept a while. */
export const projectIconAtom = Atom.family((cwd: string) =>
  Backend.runtime
    .atom((get) => {
      get(machineAtom);
      get(connectionEpochAtom);
      return Backend.use((client) => client("ProjectIcon", { cwd })).pipe(
        Effect.map(({ icon }) => (icon ? `data:${icon.mediaType};base64,${icon.data}` : undefined)),
      );
    })
    .pipe(Atom.setIdleTTL("10 minutes")),
);

/**
 * The folders inside a folder of the driven machine's disk, for the folder browser; `""` is the home
 * folder. Kept briefly, so going back up shows at once.
 */
export const browseFoldersAtom = Atom.family((path: string) =>
  Backend.runtime
    .atom((get) => {
      get(machineAtom);
      get(connectionEpochAtom);
      return Backend.use((client) => client("BrowseFolders", path === "" ? {} : { path }));
    })
    .pipe(Atom.setIdleTTL("30 seconds")),
);

export const createFolder = Backend.mutation("CreateFolder");

/** Whether the driven machine's backend has the folder browser; one that doesn't takes a typed path. */
export const folderBrowserAtom = Atom.make((get) => get(drivenRpcVersionAtom) >= BROWSE_FOLDERS_RPC_VERSION);
