import { makeFakeAdapter } from "@cerium/harness/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { homedir } from "node:os";

import { Checkpoints, Orchestrator } from "../src/index.ts";
import { recordEvents, testLayer } from "./fakes.ts";

describe("work threads without a project", () => {
  it.live("starts, resumes and forks in the home directory without taking project snapshots", () => {
    const harness = makeFakeAdapter("claude", { fork: true });
    const saved: string[] = [];
    const checkpoints = Layer.succeed(Checkpoints, {
      save: (folder) =>
        Effect.sync(() => {
          saved.push(folder);
          return "snapshot";
        }),
      changes: () => Effect.succeed([]),
      lines: () => Effect.succeed([]),
      diff: () => Effect.succeed(""),
      restore: () => Effect.succeed([]),
      restoreInto: () => Effect.void,
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { thread, lead } = yield* orchestrator.createThread({
        title: "Diagnose this computer",
        mode: "work",
        lead: { provider: "claude", model: "sonnet", access: "auto" },
      });
      assert.isUndefined(thread.cwd);
      yield* orchestrator.sendUserMessage(lead.id, "Check this computer's disk usage.");
      const firstInput = yield* waitFor((events) =>
        events.find((event) => event.agentId === lead.id && event.payload._tag === "TurnInput"),
      );
      assert(firstInput.payload._tag === "TurnInput" && firstInput.payload.turnId !== undefined);
      const firstTurn = yield* waitFor((events) =>
        events.find((event) => event.agentId === lead.id && event.payload._tag === "TurnCompleted"),
      );
      assert.strictEqual(harness.sessions[0]?.options.cwd, homedir());
      assert.strictEqual(harness.sessions[0]?.options.access, "auto");

      yield* orchestrator.stopAgent(lead.id);
      yield* orchestrator.sendUserMessage(lead.id, "Check available memory too.");
      yield* waitFor((events) =>
        events.find(
          (event) =>
            event.agentId === lead.id &&
            event.sequence > firstTurn.sequence &&
            event.payload._tag === "TurnCompleted",
        ),
      );
      assert.strictEqual(harness.sessions[1]?.options.resume, "fake-1");
      assert.strictEqual(harness.sessions[1]?.options.cwd, homedir());

      const fork = yield* orchestrator.forkThread({ threadId: thread.id, turn: firstInput.payload.turnId });
      assert.isUndefined(fork.thread.cwd);
      const forkSession = yield* waitFor(() => harness.sessions[2]);
      assert.strictEqual(forkSession.options.cwd, homedir());
      assert.deepStrictEqual(saved, []);
    }).pipe(Effect.provide(testLayer([harness.adapter], { checkpoints })));
  });
});
