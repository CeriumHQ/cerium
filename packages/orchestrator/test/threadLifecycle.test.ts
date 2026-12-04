import { makeFakeAdapter } from "@cerium/harness/testing";
import { defaultSettings } from "@cerium/protocol";
import { Store } from "@cerium/store";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import { homedir } from "node:os";
import { join } from "node:path";

import { Checkpoints, Orchestrator, UserSettings } from "../src/index.ts";
import { recordEvents, testLayer } from "./fakes.ts";

describe("Composer follow-up", () => {
  it.live("shares one suggestion for a completed reply, sends it only on request, and can abstain", () => {
    const suggestion = "Run the compatibility check.";
    const fake = makeFakeAdapter("claude", {
      reply: (text) => (text === suggestion ? "The check passed." : "Only the compatibility check remains."),
      complete: ({ prompt }) => (prompt.includes("The check passed.") ? "null" : JSON.stringify(suggestion)),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* orchestrator.createThread({
        title: "Migration",
        mode: "chat",
        lead: { provider: "claude", model: "opus", access: "readOnly" },
      });
      const ask = (afterSeq: number) => orchestrator.suggestFollowup(lead.threadId, lead.id, afterSeq);
      const completedAfter = (seq: number) =>
        waitFor((events) =>
          events.find((event) => event.sequence > seq && event.payload._tag === "TurnCompleted"),
        );
      yield* orchestrator.sendUserMessage(lead.id, "Check the migration.");
      const first = yield* completedAfter(-1);
      const replies = yield* Effect.all([ask(first.sequence), ask(first.sequence)], { concurrency: 2 });
      assert.deepStrictEqual(replies, [suggestion, suggestion]);
      const calls = fake.completions.filter(({ prompt }) =>
        prompt.includes("Only the compatibility check remains."),
      );
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0]?.model, "opus");
      assert.include(calls[0]?.prompt ?? "", "Check the migration.");
      assert.deepStrictEqual(fake.sessions[0]?.sent, ["Check the migration."]);
      yield* orchestrator.sendUserMessage(lead.id, suggestion);
      const second = yield* completedAfter(first.sequence);
      assert.isNull(yield* ask(first.sequence));
      assert.isNull(yield* ask(second.sequence));
      assert.deepStrictEqual(fake.sessions[0]?.sent, ["Check the migration.", suggestion]);
    }).pipe(Effect.provide(testLayer([fake.adapter])));
  });
});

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

const readSettings = Effect.gen(function* () {
  const settings = yield* UserSettings;
  return yield* settings.get;
}).pipe(Effect.provide(UserSettings.layer));

describe("UserSettings", () => {
  it.effect("streams the settings now and each change saved", () =>
    Effect.gen(function* () {
      const settings = yield* UserSettings;
      const seen = yield* settings.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped);
      yield* Effect.yieldNow;
      const discord = { enabled: true, showProject: false };
      yield* settings.update({ discord });
      assert.deepStrictEqual(Array.from(yield* Fiber.join(seen)), [
        defaultSettings,
        { ...defaultSettings, discord },
      ]);
    }).pipe(
      Effect.provide(
        UserSettings.layer.pipe(
          Layer.provide(
            Store.layer({
              filename: ":memory:",
              migrationsFolder: join(import.meta.dirname, "../../store/migrations"),
            }),
          ),
        ),
      ),
      Effect.scoped,
    ),
  );

  it.effect("reads saved settings back, and defaults any it can't decode", () =>
    Effect.gen(function* () {
      const store = yield* Store;
      assert.deepStrictEqual(yield* readSettings, defaultSettings);

      const advisor = { enabled: true, model: { provider: "claude", model: "opus", effort: "max" } } as const;
      yield* store.writeSettings({ advisor });
      assert.deepStrictEqual(yield* readSettings, { ...defaultSettings, advisor });

      yield* store.writeSettings({ advisor: { enabled: "yes" } });
      assert.deepStrictEqual(yield* readSettings, defaultSettings);
    }).pipe(
      Effect.provide(
        Store.layer({
          filename: ":memory:",
          migrationsFolder: join(import.meta.dirname, "../../store/migrations"),
        }),
      ),
    ),
  );
});

describe("Orchestrator tasks mirror", () => {
  it.live("reads what syncUserTasks enters, and what an agent added", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* orchestrator.syncUserTasks([
        { id: "one", updatedAt: Date.now(), task: { title: "Synced", createdAt: 1 } },
      ]);
      assert.strictEqual((yield* orchestrator.userTasks).length, 1);
      const { lead } = yield* orchestrator.createThread({
        title: "Mirror",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "ask" },
      });
      yield* orchestrator.addUserTask(lead.id, { title: "Read the lockfile" });
      assert.strictEqual((yield* orchestrator.userTasks).length, 2);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live(
    "allows Chat leads to add and remove tasks, prefers id over title, and blocks read-only work leads",
    () => {
      const fake = makeFakeAdapter("claude");
      return Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const { lead: chatLead } = yield* orchestrator.createThread({
          title: "Planning chat",
          mode: "chat",
          lead: { provider: "claude", model: "opus", access: "readOnly" },
        });
        const first = yield* orchestrator.addUserTask(chatLead.id, { title: "Ship release" });
        const second = yield* orchestrator.addUserTask(chatLead.id, { title: "Ship release" });
        assert.strictEqual((yield* orchestrator.userTasks).length, 2);

        // Passing both id and an ambiguous title succeeds using id.
        const removed = yield* orchestrator.removeUserTask(chatLead.id, {
          id: first.id,
          title: "Ship release",
        });
        assert.strictEqual(removed.id, first.id);
        assert.deepStrictEqual(
          (yield* orchestrator.userTasks).map((entry) => entry.id),
          [second.id],
        );

        // Read-only work leads still cannot mutate the user's tasks list.
        const { lead: roWorkLead } = yield* orchestrator.createThread({
          title: "Read-only work",
          mode: "work",
          cwd: ".",
          lead: { provider: "claude", model: "opus", access: "readOnly" },
        });
        const blocked = yield* Effect.exit(orchestrator.addUserTask(roWorkLead.id, { title: "Nope" }));
        assert.isTrue(blocked._tag === "Failure");
      }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
    },
  );
});
