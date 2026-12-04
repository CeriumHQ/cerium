import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Git } from "../src/git.ts";
import { GitBranches } from "../src/gitBranches.ts";
import { layerWithSpawner, makeGitBranchesFixture } from "./gitBranchesRepoFixtures.ts";

const { git, sandbox, TestLayer } = makeGitBranchesFixture();

describe("GitBranches switching", () => {
  it.effect("switches to a branch and carries changes that don't collide", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      yield* git(root, "branch", "other");
      yield* box.write(root, "mine.txt", "x");
      yield* branches.switchTo(root, "other", "carry");
      assert.strictEqual((yield* branches.state(root)).branch, "other");
      assert.isTrue(yield* box.exists(root, "mine.txt"));
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("refuses to carry changes that collide, and stashes them on request", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      yield* git(root, "switch", "-q", "-c", "other");
      yield* box.commit(root, "a.txt", "other\n");
      yield* git(root, "switch", "-q", "main");
      yield* box.write(root, "a.txt", "mine\n");
      const refused = yield* branches.switchTo(root, "other", "carry").pipe(Effect.flip);
      assert.include(refused.message, "Commit or stash");
      assert.strictEqual((yield* branches.state(root)).branch, "main");
      yield* branches.switchTo(root, "other", "stash");
      const state = yield* branches.state(root);
      assert.strictEqual(state.branch, "other");
      assert.strictEqual(state.changes, 0);
      const stashes = yield* branches.stashes(root);
      assert.lengthOf(stashes, 1);
      assert.include(stashes[0]!.message, "before switching to other");
      assert.strictEqual(stashes[0]!.branch, "main");
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("puts stashed changes back when the switch fails", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      yield* box.write(root, "a.txt", "mine\n");
      yield* box.write(root, "staged.txt", "staged\n");
      yield* git(root, "add", "staged.txt");
      yield* box.write(root, "staged.txt", "staged\nunstaged\n");
      const error = yield* branches.switchTo(root, "no-such-branch", "stash").pipe(Effect.flip);
      assert.strictEqual(error.message, "Git doesn't know that branch.");
      assert.strictEqual(yield* box.read(root, "a.txt"), "mine\n");
      assert.strictEqual(yield* box.read(root, "staged.txt"), "staged\nunstaged\n");
      assert.strictEqual(yield* git(root, "show", ":staged.txt"), "staged\n");
      assert.deepStrictEqual(yield* branches.stashes(root), []);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("keeps the saved stash and explains it when putting the changes back fails", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      yield* box.write(root, "a.txt", "mine\n");
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      const wrapped = ChildProcessSpawner.make((command) => {
        if (
          command._tag === "StandardCommand" &&
          command.command === "git" &&
          command.args[0] === "stash" &&
          command.args[1] === "pop"
        ) {
          return real.spawn(
            ChildProcess.make(
              process.execPath,
              ["-e", "console.error('error: pop denied'); process.exit(1)"],
              {
                cwd: command.options.cwd,
                stdin: "ignore",
              },
            ),
          );
        }
        return real.spawn(command);
      });
      const context = yield* Layer.build(layerWithSpawner(wrapped));
      const branches = Context.get(context, GitBranches);

      const error = yield* branches.switchTo(root, "no-such-branch", "stash").pipe(Effect.flip);
      assert.include(error.message, "Git doesn't know that branch.");
      assert.include(error.message, "Couldn't restore the saved changes: pop denied");
      const stashes = yield* branches.stashes(root);
      assert.lengthOf(stashes, 1);
      assert.include(error.message, `Check the stash (${stashes[0]!.commit})`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("switches to a remote branch by making a local one that follows it", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      const bare = yield* box.remote(root);
      yield* git(root, "push", "-q", "-u", "origin", "main");
      const other = yield* box.clone(bare, "other");
      yield* git(other, "switch", "-q", "-c", "feature");
      yield* box.commit(other, "f.txt", "f\n");
      yield* git(other, "push", "-q", "origin", "feature");
      yield* git(root, "fetch", "-q");
      yield* branches.switchTo(root, "origin/feature");
      const state = yield* branches.state(root);
      assert.strictEqual(state.branch, "feature");
      assert.deepStrictEqual(state.upstream, { name: "origin/feature", ahead: 0, behind: 0, gone: false });
      assert.isTrue(yield* box.exists(root, "f.txt"));
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("won't take a branch another worktree has, and says so in plain words", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      const worktree = box.path.join(box.base, "linked");
      yield* git(root, "worktree", "add", "-q", "-b", "side", worktree);
      const list = yield* branches.branches(worktree);
      assert.isDefined(list.local.find((branch) => branch.name === "main")!.checkedOutAt);
      assert.isTrue(list.local.find((branch) => branch.name === "side")!.current);
      const error = yield* branches.switchTo(worktree, "main").pipe(Effect.flip);
      assert.include(error.message, "main is already checked out in another worktree");
      assert.include(error.message, "can't switch to it");
      // Nothing was stashed on the way.
      const stashed = yield* branches.switchTo(worktree, "main", "stash").pipe(Effect.flip);
      assert.include(stashed.message, "another worktree");
      assert.deepStrictEqual(yield* branches.stashes(worktree), []);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.live("makes root and linked-worktree changes take the same turn", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      yield* git(root, "branch", "target");
      const linked = box.path.join(box.base, "linked");
      yield* git(root, "worktree", "add", "-q", "-b", "side", linked);

      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      const hold = yield* Deferred.make<void>();
      const firstReached = yield* Deferred.make<void>();
      const spawns: Array<ReadonlyArray<string>> = [];
      const wrapped = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand" || command.command !== "git") return real.spawn(command);
        const args = command.args;
        if (args[0] === "config" && args[1] === "cerium.locktest") {
          return Effect.gen(function* () {
            yield* Deferred.succeed(firstReached, undefined);
            yield* Deferred.await(hold);
            spawns.push(args);
            return yield* real.spawn(command);
          });
        }
        return Effect.gen(function* () {
          spawns.push(args);
          return yield* real.spawn(command);
        });
      });
      const context = yield* Layer.build(layerWithSpawner(wrapped));
      const branches = Context.get(context, GitBranches);
      const gitService = Context.get(context, Git);
      const rootRepository = yield* gitService.requireRepository(root);
      const linkedRepository = yield* gitService.requireRepository(linked);
      assert.strictEqual(rootRepository.commonDir, linkedRepository.commonDir);
      yield* branches.state(linked);

      const first = yield* gitService
        .change(root, ["config", "cerium.locktest", "yes"], { fallback: "Couldn't mark the test." })
        .pipe(Effect.forkChild);
      yield* Deferred.await(firstReached);
      spawns.length = 0;
      const candidate = yield* branches.switchTo(linked, "target").pipe(Effect.forkChild);
      yield* Effect.sleep("100 millis");
      assert.deepStrictEqual(spawns, []);

      yield* Deferred.succeed(hold, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(candidate);
      assert.deepStrictEqual(spawns[0], ["config", "cerium.locktest", "yes"]);
      assert.isTrue(spawns.some((args, index) => index > 0 && args[0] === "switch" && args[1] === "target"));
      assert.strictEqual((yield* branches.state(linked)).branch, "target");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a name that git would read as an option", () =>
    Effect.gen(function* () {
      const branches = yield* GitBranches;
      const box = yield* sandbox;
      const root = yield* box.init("repo");
      const error = yield* branches.switchTo(root, "--detach").pipe(Effect.flip);
      assert.strictEqual(error.message, "That isn't a valid branch name.");
      const created = yield* branches.createBranch(root, "-x").pipe(Effect.flip);
      assert.strictEqual(created.message, "That isn't a valid branch name.");
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
