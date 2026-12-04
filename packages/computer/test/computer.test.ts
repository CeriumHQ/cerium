import { AgentId, ThreadId } from "@cerium/protocol";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { Computer, ComputerError } from "../src/computer.ts";
import { AGENT_DESKTOP_VERSION } from "../src/release.ts";

const settle = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 100 && !done(); turn++) yield* Effect.yieldNow;
  });

interface ControlledStart {
  readonly id: string;
  readonly gate: Deferred.Deferred<void>;
  readonly ok: boolean;
  spawned: number;
}

const encoder = new TextEncoder();
const envelope = (ok: boolean, data?: unknown) =>
  encoder.encode(JSON.stringify({ ok, version: "2.0.0", ...(data === undefined ? {} : { data }) }));
const output = (ok: boolean, data?: unknown) => Stream.make(envelope(ok, data));

const controlledStart = (id: string, ok = true): ControlledStart => ({
  id,
  gate: Deferred.makeUnsafe<void>(),
  ok,
  spawned: 0,
});

const open = (start: ControlledStart) => {
  Deferred.doneUnsafe(start.gate, Effect.void);
  return start;
};

const computerHarness = () => {
  const queued: Array<ControlledStart> = [];
  const starts: Array<ControlledStart> = [];
  const ended: Array<string> = [];
  const batchSessions: Array<string> = [];
  const cursors: Array<{ readonly session: string; readonly agent: string }> = [];

  const handle = (stdout: Stream.Stream<Uint8Array>) =>
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(1),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: Sink.drain,
      stdout,
      stderr: Stream.empty,
      all: stdout,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    });

  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const args = command._tag === "StandardCommand" ? command.args : [];
      const sessionArg = args.includes("--session") ? args[args.indexOf("--session") + 1] : undefined;
      let stdout: Stream.Stream<Uint8Array>;
      if (args[0] === "version") {
        stdout = output(true, { version: AGENT_DESKTOP_VERSION });
      } else if (args[0] === "permissions") {
        stdout = output(true, { accessibility: { state: "granted" } });
      } else if (args[0] === "session" && args[1] === "list") {
        stdout = output(true, { sessions: [] });
      } else if (args[0] === "session" && args[1] === "gc") {
        stdout = output(true, {});
      } else if (args[0] === "session" && args[1] === "end") {
        ended.push(String(args[2]));
        stdout = output(true, {});
      } else if (args[0] === "session" && args[1] === "start") {
        const start = queued.shift() ?? open(controlledStart(`session-${starts.length + 1}`));
        start.spawned++;
        starts.push(start);
        stdout = Stream.unwrap(
          Deferred.await(start.gate).pipe(
            Effect.map(() => (start.ok ? output(true, { session_id: start.id }) : output(false))),
          ),
        );
      } else if (args.includes("cursor-overlay")) {
        cursors.push({ session: String(sessionArg), agent: String(args[args.indexOf("--agent-id") + 1]) });
        stdout = output(true, {});
      } else if (args.includes("batch")) {
        batchSessions.push(String(sessionArg));
        stdout = output(true, { results: [{ ok: true, command: "snapshot", data: {} }] });
      } else {
        stdout = output(true, {});
      }
      return handle(stdout);
    }),
  );

  return {
    starts,
    ended,
    batchSessions,
    cursors,
    enqueue: (start: ControlledStart) => {
      queued.push(start);
      return start;
    },
    layer: Computer.layer({ toolsDirectory: "/tools", stateDirectory: "/state" }).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
          Path.layer,
        ),
      ),
    ),
  };
};

const caller = (thread: string, agent: string) => ({
  threadId: ThreadId.make(thread),
  agentId: AgentId.make(agent),
  label: agent,
});

describe("computer session startup", () => {
  it.effect("shares one service-owned start, independent of the first caller", () => {
    const harness = computerHarness();
    return Effect.gen(function* () {
      const computer = yield* Computer;
      const start = harness.enqueue(controlledStart("shared"));
      const firstCaller = caller("thread-shared", "first");
      const secondCaller = caller("thread-shared", "second");
      const first = yield* computer.read(firstCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      yield* settle(() => harness.starts.length === 1);
      assert.strictEqual(harness.starts.length, 1);

      const second = yield* computer.read(secondCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      assert.strictEqual(harness.starts.length, 1);

      yield* Fiber.interrupt(first);
      open(start);
      const answer = yield* Fiber.join(second);
      assert.isTrue(answer.ok);
      assert.strictEqual(harness.starts.length, 1);
      assert.deepStrictEqual(harness.batchSessions, ["shared"]);
      assert.deepStrictEqual(harness.cursors, [{ session: "shared", agent: "second" }]);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("completes every waiter when startup fails and lets a later call retry", () => {
    const harness = computerHarness();
    return Effect.gen(function* () {
      const computer = yield* Computer;
      const failed = harness.enqueue(controlledStart("failed", false));
      const firstCaller = caller("thread-failure", "first");
      const secondCaller = caller("thread-failure", "second");
      const first = yield* computer.read(firstCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      yield* settle(() => harness.starts.length === 1);
      const second = yield* computer.read(secondCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;

      open(failed);
      const [firstExit, secondExit] = yield* Effect.all([Fiber.await(first), Fiber.await(second)]);
      for (const exit of [firstExit, secondExit]) {
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause);
          assert.instanceOf(error, ComputerError);
          assert.strictEqual((error as ComputerError).reason, "run");
        }
      }
      assert.strictEqual(harness.starts.length, 1);

      open(harness.enqueue(controlledStart("retry")));
      const answer = yield* computer.read(firstCaller, { command: "snapshot" });
      assert.isTrue(answer.ok);
      assert.strictEqual(harness.starts.length, 2);
      assert.deepStrictEqual(harness.batchSessions, ["retry"]);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("ends a session that finishes starting after its thread was stopped", () => {
    const harness = computerHarness();
    return Effect.gen(function* () {
      const computer = yield* Computer;
      const late = harness.enqueue(controlledStart("late"));
      const stoppedCaller = caller("thread-stopped", "first");
      const waiting = yield* computer.read(stoppedCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      yield* settle(() => harness.starts.length === 1);

      yield* computer.stop(stoppedCaller.threadId);
      const stopped = yield* Fiber.await(waiting);
      assert.isTrue(Exit.isFailure(stopped));
      if (Exit.isFailure(stopped)) {
        const error = Cause.squash(stopped.cause);
        assert.instanceOf(error, ComputerError);
        assert.strictEqual((error as ComputerError).reason, "stopped");
      }
      assert.deepStrictEqual(harness.ended, []);

      yield* computer.resume(stoppedCaller.threadId);
      const replacement = harness.enqueue(controlledStart("replacement"));
      const retrying = yield* computer.read(stoppedCaller, { command: "snapshot" }).pipe(Effect.forkScoped);
      yield* settle(() => harness.starts.length === 2);
      open(replacement);
      const answer = yield* Fiber.join(retrying);
      assert.isTrue(answer.ok);
      assert.strictEqual(harness.starts.length, 2);
      assert.deepStrictEqual(harness.batchSessions, ["replacement"]);

      open(late);
      yield* settle(() => harness.ended.includes("late"));
      assert.deepStrictEqual(harness.ended, ["late"]);
      assert.deepStrictEqual(harness.batchSessions, ["replacement"]);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });
});
