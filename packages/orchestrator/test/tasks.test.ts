import { makeFakeAdapter } from "@cerium/harness/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { Orchestrator } from "../src/index.ts";
import { testLayer } from "./fakes.ts";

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
