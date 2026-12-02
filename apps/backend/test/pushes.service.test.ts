import { Orchestrator } from "@cerium/orchestrator";
import { AgentId, ThreadId, type AgentInfo, type ThreadInfo } from "@cerium/protocol";
import { NodeServices } from "@effect/platform-node";
import { assert, it } from "@effect/vitest";
import { Context, Deferred, Effect, FileSystem, Layer, Path } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { GitHub } from "../src/github.ts";
import { Notifications } from "../src/notify.ts";
import { Pushes } from "../src/pushes.ts";

it.live("wakes the caller when a push succeeds after the tool returns checking", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const path = yield* Path.Path;
    const github = yield* GitHub;
    const git = (...args: Array<string>) =>
      github
        .git(cwd, args)
        .pipe(Effect.tap((result) => Effect.sync(() => assert.strictEqual(result.code, 0, result.stderr))));
    yield* git("init", "-q", "-b", "main", "--template=");
    yield* git("init", "-q", "--bare", "--template=", "remote.git");
    yield* git("remote", "add", "origin", "./remote.git");
    yield* git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );

    const id = AgentId.make("agt_push");
    const threadId = ThreadId.make("thr_push");
    const lead: AgentInfo = {
      id,
      threadId,
      role: "lead",
      provider: "claude",
      model: "opus",
      access: "auto",
      state: "idle",
      createdAt: 0,
      updatedAt: 0,
    };
    const thread: ThreadInfo = { id: threadId, cwd, mode: "work", title: "Push", createdAt: 0, updatedAt: 0 };
    const delivered = yield* Deferred.make<{ agentId: AgentId; text: string; wakes: boolean }>();
    const report = (wakes: boolean) => (agentId: AgentId, text: string) =>
      Deferred.succeed(delivered, { agentId, text, wakes }).pipe(Effect.asVoid);

    // Keep the local push pending until its asynchronous tool response comes back.
    const release = yield* Deferred.make<void>();
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const context = yield* Layer.build(
      Pushes.layer({ file: path.join(cwd, "pushes.json") }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) =>
                Deferred.await(release).pipe(Effect.andThen(spawner.spawn(command))),
              ),
            ),
            Layer.mock(Notifications, {}),
            Layer.mock(Orchestrator, {
              agent: () => Effect.succeed(lead),
              listThreads: Effect.succeed([thread]),
              awaitingApproval: () => false,
              requestApproval: () => Effect.succeed({ decision: "allow", scope: "once" }),
              notify: report(false),
              wake: report(true),
            }),
          ),
        ),
      ),
    );
    const push = Context.get(context, Pushes);
    const answer = yield* push.push(id, {});
    assert.strictEqual(answer.status, "checking");
    yield* Deferred.succeed(release, undefined);
    const notice = yield* Deferred.await(delivered);
    assert.strictEqual(notice.agentId, id);
    assert.match(notice.text, /^Pushed 1 commit to origin\/main/);
    assert.isTrue(notice.wakes, "completion must not wait for the next user turn");
  }).pipe(Effect.provide(GitHub.layer.pipe(Layer.provideMerge(NodeServices.layer))), Effect.scoped),
);
