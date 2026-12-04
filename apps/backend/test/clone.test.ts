import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { join } from "node:path";
import { assert, describe, expect, it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { plainGitFailure, refuseCloneUrl, Repositories, repositoryName } from "../src/clone.ts";
import { Git } from "../src/git.ts";

describe("refuseCloneUrl", () => {
  it("accepts web, git and SSH addresses", () => {
    for (const url of [
      "https://github.com/nonlooped/cerium.git",
      "http://example.com/team/app",
      "ssh://git@example.com/team/app.git",
      "git://example.com/app.git",
      "git@github.com:nonlooped/cerium.git",
    ]) {
      expect([url, refuseCloneUrl(url)]).toEqual([url, undefined]);
    }
  });

  it("refuses transports that run commands, read local files, or read as options", () => {
    for (const url of [
      "ext::sh -c touch /tmp/x",
      "ext::sh%20-c%20touch%20/tmp/x",
      "file:///etc",
      "C:\\Users\\me\\repo",
      "/home/me/repo",
      "-oProxyCommand=touch x",
      "ssh://-oProxyCommand=touch/x",
      "git@-oProxy:repo.git",
      "",
      "not a url",
    ]) {
      expect([url, refuseCloneUrl(url) !== undefined]).toEqual([url, true]);
    }
  });
});

describe("repositoryName", () => {
  it("names the clone after the repository, without .git", () => {
    expect(repositoryName("https://github.com/nonlooped/cerium.git")).toBe("cerium");
    expect(repositoryName("https://github.com/nonlooped/cerium/")).toBe("cerium");
    expect(repositoryName("git@github.com:nonlooped/cerium.git")).toBe("cerium");
    expect(repositoryName("ssh://git@example.com:2222/team/app.GIT")).toBe("app");
  });

  it("finds no usable name for an address that ends in nothing a folder can hold", () => {
    expect(repositoryName("https://example.com/")).toBeUndefined();
    expect(repositoryName("https://example.com/..")).toBeUndefined();
    expect(repositoryName("https://example.com/bad:name")).toBeUndefined();
  });
});

describe("plainGitFailure", () => {
  it("says the common failures in plain words", () => {
    expect(plainGitFailure("fatal: unable to access 'https://x/': Could not resolve host: x", "")).toMatch(
      /couldn't find that address/,
    );
    expect(
      plainGitFailure("remote: Repository not found.\nfatal: repository 'https://x/y/' not found", ""),
    ).toMatch(/private and Git isn't signed in/);
    expect(
      plainGitFailure(
        "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
        "",
      ),
    ).toMatch(/needs a sign-in/);
    expect(
      plainGitFailure("fatal: destination path 'app' already exists and is not an empty directory.", ""),
    ).toMatch(/already holds something/);
  });

  it("falls back to git's own last fatal line, then to the given fallback", () => {
    expect(plainGitFailure("Cloning into 'x'...\nfatal: something odd happened\n", "fallback")).toBe(
      "something odd happened",
    );
    expect(plainGitFailure("", "The clone didn't finish.")).toBe("The clone didn't finish.");
  });
});

const spawnerWith = (chunks: ReadonlyArray<string>, code: number) =>
  ChildProcessSpawner.make(() => {
    const stderr = Stream.make(...chunks.map((text) => new TextEncoder().encode(text)));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr,
        all: stderr,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    );
  });

const platform = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  Layer.mergeAll(
    NodeFileSystem.layer,
    NodePath.layer,
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );

const cloning = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Repositories.layer.pipe(Layer.provide(Git.layer), Layer.provideMerge(platform(spawner))),
    );
    const fs = Context.get(context, FileSystem.FileSystem);
    const parent = yield* fs.makeTempDirectoryScoped();
    return { parent, repositories: Context.get(context, Repositories) };
  });

describe("Repositories.clone", () => {
  it.effect("reads progress lines whole however git's output is chunked", () =>
    Effect.gen(function* () {
      const { parent, repositories } = yield* cloning(
        spawnerWith(["Cloning in", "to repo\rReceive", "d 1\r", "\nFinished"], 0),
      );
      const events = yield* repositories
        .clone("https://example.com/team/repo.git", parent)
        .pipe(Stream.runCollect);
      assert.deepStrictEqual(events, [
        { _tag: "Progress", text: "Cloning into repo" },
        { _tag: "Progress", text: "Received 1" },
        { _tag: "Progress", text: "Finished" },
        { _tag: "Cloned", path: join(parent, "repo") },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("fails with git's complaint from the same output", () =>
    Effect.gen(function* () {
      const { parent, repositories } = yield* cloning(spawnerWith(["fatal: bo", "om\n"], 1));
      const error = yield* repositories
        .clone("https://example.com/team/repo.git", parent)
        .pipe(Stream.runCollect, Effect.flip);
      assert.strictEqual(error.message, "boom");
    }).pipe(Effect.scoped),
  );
});
