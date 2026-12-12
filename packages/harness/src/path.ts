import { Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { homedir, tmpdir } from "node:os";

import { HarnessFailure } from "./adapter.ts";

/**
 * A folder of this user's own for a harness to run in outside any project (`name` inside it, when
 * given), so no project's configuration loads. The system's temp folder on Windows and macOS, which
 * is the user's own there; on Linux that is `/tmp`, where any local user can leave an
 * `opencode.json` or a `.cursor` folder for the harness to load, so it is `cerium` in the user's
 * runtime folder, or in `~/.cache` without one, which no other user can write in or above.
 */
export const scratchFolder = Effect.fn("scratchFolder")(function* (provider: string, name?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base =
    process.platform === "linux"
      ? path.join(process.env["XDG_RUNTIME_DIR"] || path.join(homedir(), ".cache"), "cerium")
      : tmpdir();
  const folder = name === undefined ? base : path.join(base, name);
  yield* fs
    .makeDirectory(folder, { recursive: true, mode: 0o700 })
    .pipe(
      Effect.mapError(
        (cause) => new HarnessFailure({ provider, message: "Couldn't prepare the harness's folder", cause }),
      ),
    );
  return folder;
});

/**
 * Each executable file named `program` in the folders of `pathList` (a POSIX PATH), in their order,
 * as `which -a` lists them.
 */
export const executablesOnPath = Effect.fn("executablesOnPath")(function* (
  program: string,
  pathList: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const seen = new Set<string>();
  const candidates: Array<string> = [];
  for (const folder of pathList.split(":")) {
    // An empty entry means the current folder, which `which` skips too.
    if (folder === "") continue;
    const candidate = path.join(folder, program);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    candidates.push(candidate);
  }
  const checked = yield* Effect.forEach(
    candidates,
    (candidate) =>
      fs.stat(candidate).pipe(
        Effect.map((info) => (info.type === "File" && (info.mode & 0o111) !== 0 ? candidate : undefined)),
        Effect.orElseSucceed(() => undefined),
      ),
    { concurrency: "unbounded" },
  );
  return checked.filter((item): item is string => item !== undefined);
});

/**
 * Every `program` on PATH, in PATH's order: what Windows' `where` lists (shims and all), or on macOS
 * and Linux each executable file of that name. Not `which` itself, which Arch's base system, minimal
 * Fedora and many containers don't install, and whose absence read as every harness missing. None
 * when nothing can be found.
 */
export const findOnPath = Effect.fn("findOnPath")(function* (program: string) {
  if (process.platform !== "win32") return yield* executablesOnPath(program, process.env["PATH"] ?? "");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.lines(ChildProcess.make("where", [program])).pipe(
    Effect.map((lines) => lines.map((line) => line.trim()).filter((line) => line !== "")),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
});
