import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentId, Team } from "@cerium/protocol";
import { makeFakeAdapter } from "@cerium/harness/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { Orchestrator, UserSettings } from "../src/index.ts";
import { recordEvents, testLayer } from "./fakes.ts";

const team: Team = {
  id: "team-ship",
  name: "Ship it",
  lead: "plan",
  roles: [
    { id: "plan", name: "Planning", provider: "claude", model: "opus", guidance: "Owns the plan" },
    { id: "design", name: "Design", provider: "claude", model: "sonnet", effort: "medium", speed: "fast" },
    { id: "review", name: "Final Review", provider: "codex", model: "gpt-6-astra", review: true },
  ],
};

const startTeamThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator;
  return yield* orchestrator.createThread({
    title: "Team",
    mode: "work",
    cwd: ".",
    team,
    lead: { provider: "claude", model: "opus", access: "acceptEdits" },
  });
});

describe("Teams", () => {
  it.live("keeps the team on the thread and briefs its lead on every role", () => {
    const claude = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { thread, lead } = yield* startTeamThread;
      assert.deepStrictEqual(thread.team, team);
      yield* orchestrator.sendUserMessage(lead.id, "Build the page");
      yield* waitFor((events) =>
        events.find((event) => event.agentId === lead.id && event.payload._tag === "TurnCompleted"),
      );
      const prompt = claude.sessions[0]?.options.appendSystemPrompt ?? "";
      assert.include(prompt, '## Team "Ship it"');
      assert.include(prompt, "as **Planning** (Owns the plan)");
      assert.include(prompt, "- **Design** (provider: claude, model: sonnet, effort: medium, speed: fast)");
      assert.include(prompt, "never pass `worktree: true`");
      assert.include(prompt, "work in a specialist's category goes to that specialist");
      assert.include(prompt, "have **Final Review** review the shared checkout");
    }).pipe(Effect.provide(testLayer([claude.adapter])), Effect.scoped);
  });

  it.live("starts a team's specialists without asking, on their own model in the shared checkout", () => {
    const claude = makeFakeAdapter("claude");
    const codex = makeFakeAdapter("codex");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* startTeamThread;

      // Named by its category, whatever model the lead wrote, and asked for a worktree it doesn't get.
      const design = yield* orchestrator.spawn(lead.id, {
        role: "design",
        model: "whatever",
        worktree: true,
        prompt: "Lay out the page",
      });
      assert.strictEqual(design._tag, "Spawned");
      const designer = yield* orchestrator.agent(
        design._tag === "Spawned" ? design.agentId : ("" as AgentId),
      );
      assert.deepInclude(designer, {
        role: "Design",
        provider: "claude",
        model: "sonnet",
        effort: "medium",
        speed: "fast",
        access: "acceptEdits",
      });
      assert.isUndefined(designer.worktree, "the team shares the thread's checkout");

      // Named by its model alone, the review only reads.
      const review = yield* orchestrator.spawn(lead.id, {
        role: "reviewer",
        model: "gpt-6-astra",
        prompt: "Review the checkout",
      });
      assert.strictEqual(review._tag, "Spawned");
      const reviewer = yield* orchestrator.agent(
        review._tag === "Spawned" ? review.agentId : ("" as AgentId),
      );
      assert.deepInclude(reviewer, { role: "Final Review", provider: "codex", access: "readOnly" });
      assert.isFalse(orchestrator.awaitingApproval(lead.threadId), "nothing waited on the user");
    }).pipe(Effect.provide(testLayer([claude.adapter, codex.adapter])), Effect.scoped);
  });

  it.live("still asks before a model off the team and the roster", () => {
    const claude = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* startTeamThread;
      const outcome = yield* orchestrator.spawn(lead.id, {
        role: "translator",
        provider: "claude",
        model: "haiku",
        prompt: "Translate",
      });
      assert.strictEqual(outcome._tag, "PendingApproval");
    }).pipe(Effect.provide(testLayer([claude.adapter])), Effect.scoped);
  });

  it.live("runs a role at the effort the user set, over the one its lead asks for", () => {
    const claude = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* startTeamThread;
      const outcome = yield* orchestrator.spawn(lead.id, {
        role: "Design",
        model: "sonnet",
        effort: "max",
        prompt: "Lay out the page",
      });
      assert.strictEqual(outcome._tag, "Spawned");
      const designer = yield* orchestrator.agent(
        outcome._tag === "Spawned" ? outcome.agentId : ("" as AgentId),
      );
      assert.strictEqual(designer.effort, "medium");
    }).pipe(Effect.provide(testLayer([claude.adapter])), Effect.scoped);
  });

  it.live("asks again for a role whose harness the user has since turned off", () => {
    const claude = makeFakeAdapter("claude");
    const codex = makeFakeAdapter("codex");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* startTeamThread;
      yield* (yield* UserSettings).update({ disabledProviders: ["codex"] });
      const outcome = yield* orchestrator.spawn(lead.id, {
        role: "Final Review",
        provider: "codex",
        model: "gpt-6-astra",
        prompt: "Review the checkout",
      });
      assert.strictEqual(outcome._tag, "PendingApproval");
    }).pipe(Effect.provide(testLayer([claude.adapter, codex.adapter])), Effect.scoped);
  });

  it.live("keeps a thread's team across a restart", () => {
    const database = join(mkdtempSync(join(tmpdir(), "cerium-team-")), "cerium.db");
    const layer = () => testLayer([makeFakeAdapter("claude").adapter], { database });
    return Effect.gen(function* () {
      const { lead } = yield* startTeamThread.pipe(Effect.provide(layer()), Effect.scoped);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const [thread] = (yield* orchestrator.listThreads).filter((each) => each.id === lead.threadId);
        assert.deepStrictEqual(thread?.team, team);
        const { waitFor } = yield* recordEvents;
        yield* orchestrator.sendUserMessage(lead.id, "Carry on");
        yield* waitFor((events) =>
          events.find((event) => event.agentId === lead.id && event.payload._tag === "TurnCompleted"),
        );
        const outcome = yield* orchestrator.spawn(lead.id, {
          role: "Design",
          model: "sonnet",
          prompt: "Lay out the page",
        });
        assert.strictEqual(outcome._tag, "Spawned");
      }).pipe(Effect.provide(layer()), Effect.scoped);
    });
  });
});
