import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

import { browseFolders, createFolder, folderNameProblem, folderTarget } from "../src/folders.ts";

describe("folderTarget", () => {
  it("reads home, ~ and absolute paths, and refuses relative ones", () => {
    expect(folderTarget(undefined, "/home/me", posix)).toBe("/home/me");
    expect(folderTarget("  ", "/home/me", posix)).toBe("/home/me");
    expect(folderTarget("~", "/home/me", posix)).toBe("/home/me");
    expect(folderTarget("~/code/", "/home/me", posix)).toBe("/home/me/code");
    expect(folderTarget("/srv/../etc", "/home/me", posix)).toBe("/etc");
    expect(folderTarget("code", "/home/me", posix)).toBeUndefined();
    expect(folderTarget("c:", "C:\\Users\\me", win32)).toBe("C:\\");
    expect(folderTarget("D:\\work", "C:\\Users\\me", win32)).toBe("D:\\work");
  });
});

describe("folderNameProblem", () => {
  it("takes one name and refuses paths", () => {
    expect(folderNameProblem("app", posix)).toBeUndefined();
    for (const name of ["", " ", ".", "..", "a/b", "../x"])
      expect(folderNameProblem(name, posix)).toBeDefined();
    expect(folderNameProblem("a\\b", win32)).toBeDefined();
    expect(folderNameProblem("con", win32)).toBeDefined();
  });
});

describe("browseFolders", () => {
  it.effect("lists folders only, by name, marking repositories, links and hidden ones", () =>
    Effect.gen(function* () {
      const api = process.platform === "win32" ? win32 : posix;
      const root = yield* Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "folders-"))));
      yield* Effect.addFinalizer(() => Effect.promise(() => rm(root, { recursive: true, force: true })));
      yield* Effect.promise(async () => {
        await mkdir(join(root, "b10"));
        await mkdir(join(root, "b2", ".git"), { recursive: true });
        await mkdir(join(root, ".cache"));
        await writeFile(join(root, "notes.txt"), "");
        await symlink(
          join(root, "b10"),
          join(root, "linked"),
          process.platform === "win32" ? "junction" : "dir",
        );
      });
      const listing = yield* browseFolders(root, api, root);
      assert.strictEqual(listing.path, root);
      assert.strictEqual(listing.home, root);
      assert.strictEqual(listing.parent, api.dirname(root));
      assert.strictEqual(listing.roots.includes(api.parse(root).root.toUpperCase()), true);
      assert.deepStrictEqual(listing.folders, [
        { name: ".cache", hidden: true },
        { name: "b2", repository: true },
        { name: "b10" },
        { name: "linked", link: true },
      ]);
      const missing = yield* Effect.exit(browseFolders(join(root, "nope"), api, root));
      assert.strictEqual(Exit.isFailure(missing), true);
      const file = yield* Effect.exit(browseFolders(join(root, "notes.txt"), api, root));
      assert.strictEqual(Exit.isFailure(file), true);
      const made = yield* createFolder(root, " fresh ", api);
      assert.strictEqual(made.path, join(root, "fresh"));
      const again = yield* Effect.exit(createFolder(root, "fresh", api));
      assert.strictEqual(Exit.isFailure(again), true);
    }).pipe(Effect.scoped),
  );
});
