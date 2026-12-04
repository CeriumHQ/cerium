import { makeFakeAdapter } from "@cerium/harness/testing";
import type { AgentEvent, AgentId, ModelInfo, ReasoningEffort } from "@cerium/protocol";
import { Store } from "@cerium/store";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  clipContext,
  effortState,
  likeliest,
  selectEffort,
  supportedLevel,
  supportedProbabilities,
  TURN_CHARS,
  validProbabilities,
} from "../src/effort.ts";
import {
  EffortDecisionError,
  Orchestrator,
  UserSettings,
  type CatalogEntry,
  type EffortAnswer,
  type EffortDecider,
  type EffortQuestion,
} from "../src/index.ts";
import { recordEvents, testLayer } from "./fakes.ts";

const levels = ["low", "medium", "high"] as const;

const model = (id: string, cacheSafeEffort: boolean): ModelInfo => ({
  provider: "claude",
  id,
  label: id,
  efforts: [...levels],
  ...(cacheSafeEffort ? { cacheSafeEffort: true } : {}),
});

const models = [model("opus", true), model("claude-opus-5", false)];

const scout: CatalogEntry = {
  alias: "scout",
  provider: "claude",
  model: "opus",
  description: "Quick lookups",
};

/** A decision model that answers each question with the next of `answers`, and records the questions. */
const scripted = (answers: ReadonlyArray<EffortAnswer | string>) => {
  const asked: Array<EffortQuestion> = [];
  const decider: EffortDecider["Service"] = {
    ready: Effect.succeed(true),
    decide: (question) =>
      Effect.suspend(() => {
        const answer = answers[asked.length] ?? answers.at(-1);
        asked.push(question);
        return typeof answer === "string" || answer === undefined
          ? Effect.fail(new EffortDecisionError({ message: answer ?? "No answer." }))
          : Effect.succeed(answer);
      }),
  };
  return { decider, asked };
};

/** An answer sure of `level`. */
const sure = (level: (typeof levels)[number], confidence = 0.9, costUsd = 0.00002): EffortAnswer => ({
  probabilities: levels.map((each) => (each === level ? confidence : (1 - confidence) / 2)),
  confidence,
  costUsd,
});

const turnRouter = (enabled: boolean, children: "router" | "lead" = "router") =>
  Effect.gen(function* () {
    yield* (yield* UserSettings).update({ effortRouter: { enabled, children } });
  });

/** A lead on Auto, which falls back to `effort`. */
const startAutoLead = (modelId: string, effort: ReasoningEffort = "medium") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator;
    return yield* orchestrator.createThread({
      title: "Test",
      mode: "work",
      cwd: ".",
      lead: { provider: "claude", model: modelId, effort, autoEffort: true, access: "auto" },
    });
  });

const turnsCompleted = (count: number, agentId: AgentId) => (events: ReadonlyArray<AgentEvent>) => {
  const done = events.filter((event) => event.agentId === agentId && event.payload._tag === "TurnCompleted");
  return done.length >= count ? done : undefined;
};

const routed = (events: ReadonlyArray<AgentEvent>, agentId: AgentId) =>
  events.flatMap((event) =>
    event.agentId === agentId && event.payload._tag === "EffortRouted" ? [event.payload] : [],
  );

describe("likeliest", () => {
  it("picks the most probable level, the lower one on a tie", () => {
    assert.strictEqual(likeliest(levels, [0.2, 0.7, 0.1]), "medium");
    assert.strictEqual(likeliest(levels, [0.4, 0.4, 0.2]), "low");
    assert.isUndefined(likeliest(levels, []));
  });
});

describe("effortState", () => {
  it("cuts the turn and keeps the last two exchanges", () => {
    const state = effortState(
      { from: "user", text: "x".repeat(TURN_CHARS + 50) },
      [1, 2, 3].map((n) => ({ sent: `sent ${n}`, replied: `replied ${n}` })),
      undefined,
    );
    assert.isBelow(state.turn.text.length, TURN_CHARS + 50);
    assert.deepStrictEqual(
      state.recent.map((exchange) => exchange.sent),
      ["sent 2", "sent 3"],
    );
  });
});

describe("Orchestrator effort routing", () => {
  it.live(
    "carries pending work and tool errors to the decision model, and records a replayable posterior",
    () => {
      const fake = makeFakeAdapter("claude", {
        todos: [[{ text: "Repair the parser", status: "inProgress" }]],
        work: () => [{ _tag: "ToolCallCompleted", callId: "failed", output: "check failed", isError: true }],
      });
      const { decider, asked } = scripted([sure("high"), sure("low")]);
      return Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const store = yield* Store;
        const { waitFor } = yield* recordEvents;
        yield* turnRouter(true);
        const { lead } = yield* startAutoLead("opus");
        const task =
          "Investigate the parser's subtle dependency bug and implement a fix that preserves the existing serialization behavior.";
        yield* orchestrator.sendUserMessage(lead.id, task);
        yield* waitFor(turnsCompleted(1, lead.id));
        yield* orchestrator.sendUserMessage(lead.id, "Continue");
        yield* waitFor(turnsCompleted(2, lead.id));
        assert.include(asked[1]?.state.task ?? "", task);
        assert.deepStrictEqual(asked[1]?.state.pending, ["Repair the parser"]);
        assert.strictEqual(asked[1]?.state.previousTurn?.toolErrors, 1);
        assert.strictEqual(asked[1]?.state.previousTurn?.failed, false);
        const decision = routed(yield* store.listEvents(lead.id), lead.id)[1];
        // A failed tool call alone isn't a failed turn: the level comes down.
        assert.strictEqual(decision?.effort, "low");
        assert.strictEqual(decision?.kept, undefined);
        assert.strictEqual(decision?.policyVersion, "effort-v3");
        assert.deepStrictEqual(decision?.probabilities, sure("low").probabilities);
        assert.deepStrictEqual(decision?.question, asked[1]);
      }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
    },
  );

  it.live("doesn't lower the level right after a failed turn", () => {
    const fake = makeFakeAdapter("claude", {
      work: (text) =>
        text.includes("parser")
          ? [{ _tag: "AgentError", kind: "crash", message: "The harness stopped.", retryable: true }]
          : [],
    });
    const { decider } = scripted([sure("high"), sure("low")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      yield* turnRouter(true);
      const { lead } = yield* startAutoLead("opus");
      yield* orchestrator.sendUserMessage(lead.id, "Repair the parser");
      yield* waitFor(turnsCompleted(1, lead.id));
      yield* orchestrator.sendUserMessage(lead.id, "Try again");
      yield* waitFor(turnsCompleted(2, lead.id));
      const decision = routed(yield* store.listEvents(lead.id), lead.id)[1];
      assert.deepStrictEqual(
        [decision?.effort, decision?.kept, decision?.proposedEffort],
        ["high", "recovering", "low"],
      );
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
  });

  it.live("records the actual effort when a harness refuses the router's choice", () => {
    const fake = makeFakeAdapter("claude", { refuseSwitches: true });
    const { decider } = scripted([sure("high")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      yield* turnRouter(true);
      const { lead } = yield* startAutoLead("opus");
      yield* orchestrator.sendUserMessage(lead.id, "Investigate this bug");
      yield* waitFor(turnsCompleted(1, lead.id));
      const decision = routed(yield* store.listEvents(lead.id), lead.id)[0];
      assert.strictEqual(decision?.effort, "medium");
      assert.strictEqual(decision?.proposedEffort, "high");
      assert.include(decision?.detail ?? "", "harness kept");
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
  });

  it.live("routes every turn of an Auto lead on a cache-safe model", () => {
    const fake = makeFakeAdapter("claude");
    const { decider, asked } = scripted([sure("low"), sure("high")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      yield* turnRouter(true);
      const { lead } = yield* startAutoLead("opus");
      yield* orchestrator.sendUserMessage(lead.id, "rename a variable");
      yield* waitFor(turnsCompleted(1, lead.id));
      yield* orchestrator.sendUserMessage(lead.id, "now redesign the whole module");
      yield* waitFor(turnsCompleted(2, lead.id));

      assert.deepStrictEqual(fake.sessions[0]?.switches, [{ effort: "low" }, { effort: "high" }]);
      const decisions = routed(yield* store.listEvents(lead.id), lead.id);
      assert.deepStrictEqual(
        decisions.map(({ effort, kept, confidence }) => ({ effort, kept, confidence })),
        [
          { effort: "low", kept: undefined, confidence: 0.9 },
          { effort: "high", kept: undefined, confidence: 0.9 },
        ],
      );
      assert.strictEqual(decisions[0]?.costUsd, 0.00002);
      // The second question reads the first exchange, and how that turn went.
      assert.strictEqual(asked[1]?.state.turn.text.includes("redesign"), true);
      assert.lengthOf(asked[1]?.state.recent ?? [], 1);
      assert.strictEqual(asked[1]?.state.previousTurn?.failed, false);
      // The router's levels hold for the session; the level picked for the agent stays its own.
      const agent = yield* orchestrator.agent(lead.id);
      assert.deepStrictEqual([agent.effort, agent.autoEffort], ["medium", true]);
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
  });

  it.live(
    "falls back to the picked level, not the last one, when the decision model is unsure or fails",
    () => {
      const fake = makeFakeAdapter("claude");
      const { decider } = scripted([sure("low"), sure("high", 0.3), "OpenRouter didn't accept the key."]);
      return Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const store = yield* Store;
        const { waitFor } = yield* recordEvents;
        yield* turnRouter(true);
        const { lead } = yield* startAutoLead("opus", "medium");
        for (const [count, text] of [
          [1, "one"],
          [2, "two"],
          [3, "three"],
        ] as const) {
          yield* orchestrator.sendUserMessage(lead.id, text);
          yield* waitFor(turnsCompleted(count, lead.id));
        }

        assert.deepStrictEqual(fake.sessions[0]?.switches, [{ effort: "low" }, { effort: "medium" }]);
        const decisions = routed(yield* store.listEvents(lead.id), lead.id);
        assert.deepStrictEqual(
          decisions.map(({ effort, kept, baselineEffort, detail }) => ({
            effort,
            kept,
            baselineEffort,
            detail,
          })),
          [
            { effort: "low", kept: undefined, baselineEffort: "medium", detail: undefined },
            { effort: "medium", kept: "unsure", baselineEffort: "medium", detail: undefined },
            {
              effort: "medium",
              kept: "failed",
              baselineEffort: "medium",
              detail: "OpenRouter didn't accept the key.",
            },
          ],
        );
      }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
    },
  );

  it.live("routes only a new session's first turn on a model that restarts its cache", () => {
    const fake = makeFakeAdapter("claude");
    const { decider, asked } = scripted([sure("low")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      yield* turnRouter(true);
      const { lead } = yield* startAutoLead("claude-opus-5");
      yield* orchestrator.sendUserMessage(lead.id, "one");
      yield* waitFor(turnsCompleted(1, lead.id));
      yield* orchestrator.sendUserMessage(lead.id, "two");
      yield* waitFor(turnsCompleted(2, lead.id));

      assert.lengthOf(asked, 1);
      assert.deepStrictEqual(fake.sessions[0]?.switches, [{ effort: "low" }]);
      const decisions = routed(yield* store.listEvents(lead.id), lead.id);
      assert.deepStrictEqual(
        decisions.map(({ effort, kept }) => ({ effort, kept })),
        [
          { effort: "low", kept: undefined },
          { effort: "low", kept: "cache" },
        ],
      );
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
  });

  it.live("does nothing while the router is off, and Auto turns on and off apart from the level", () => {
    const fake = makeFakeAdapter("claude");
    const { decider, asked } = scripted([sure("low")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startAutoLead("opus");
      yield* orchestrator.sendUserMessage(lead.id, "one");
      yield* waitFor(turnsCompleted(1, lead.id));
      assert.lengthOf(asked, 0);

      // A level picked on Auto is the one it falls back to; Auto stays on.
      const picked = yield* orchestrator.switchModel(lead.id, { model: "opus", effort: "high" });
      assert.deepStrictEqual([picked.effort, picked.autoEffort], ["high", true]);
      const off = yield* orchestrator.switchModel(lead.id, { model: "opus", autoEffort: false });
      assert.deepStrictEqual([off.effort, off.autoEffort], ["high", undefined]);
      const on = yield* orchestrator.switchModel(lead.id, { model: "opus", autoEffort: true });
      assert.deepStrictEqual([on.effort, on.autoEffort], ["high", true]);
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider })), Effect.scoped);
  });

  it.live("puts an Auto lead's children on Auto, or at its level, as the setting says", () => {
    const fake = makeFakeAdapter("claude");
    const { decider } = scripted([sure("low")]);
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* turnRouter(true, "router");
      const { lead } = yield* startAutoLead("opus");
      const routedChild = yield* orchestrator.spawn(lead.id, { role: "a", model: "scout", prompt: "go" });
      const explicit = yield* orchestrator.spawn(lead.id, {
        role: "b",
        model: "scout",
        effort: "high",
        prompt: "go",
      });
      yield* turnRouter(true, "lead");
      const following = yield* orchestrator.spawn(lead.id, { role: "c", model: "scout", prompt: "go" });

      const info = (outcome: typeof routedChild) =>
        orchestrator.agent(outcome._tag === "Spawned" ? outcome.agentId : ("" as AgentId));
      const a = yield* info(routedChild);
      const b = yield* info(explicit);
      const c = yield* info(following);
      assert.deepStrictEqual([a.autoEffort, b.autoEffort, b.effort], [true, undefined, "high"]);
      assert.deepStrictEqual([c.autoEffort, c.effort], [undefined, "medium"]);
    }).pipe(Effect.provide(testLayer([fake.adapter], { models, decider, catalog: [scout] })), Effect.scoped);
  });
});

describe("effort policy replay", () => {
  const question: EffortQuestion = {
    levels,
    state: { turn: { from: "user", text: "Continue implementing the plan" }, recent: [] },
  };
  const answer = (probabilities: number[], extra: Partial<EffortAnswer> = {}): EffortAnswer => ({
    probabilities,
    confidence: 0.7,
    ...extra,
  });

  it("runs at the lowest level likely enough to do, leaning up when the answer is spread", () => {
    expect(selectEffort(question, answer([0.05, 0.1, 0.85]), "low", "medium")).toEqual({ effort: "high" });
    expect(selectEffort(question, answer([0.7, 0.2, 0.1]), "high", "medium")).toEqual({ effort: "low" });
    expect(selectEffort(question, answer([0.45, 0.3, 0.25]), "high", "medium")).toEqual({
      effort: "medium",
    });
  });
  it("comes down from a high level as readily as it goes up to one", () => {
    // Answers the decision model gave live, which v2 kept at Extra high for wanting 80% on one level.
    const five = { ...question, levels: ["low", "medium", "high", "xhigh", "max"] as const };
    const pick = (probabilities: number[]) =>
      selectEffort(five, answer(probabilities, { confidence: 0.6 }), "xhigh", "high").effort;
    expect(pick([0.11, 0.07, 0.75, 0.07, 0])).toBe("high");
    expect(pick([0.64, 0.19, 0.17, 0, 0])).toBe("low");
    expect(pick([0.56, 0.16, 0.26, 0.01, 0])).toBe("medium");
    expect(pick([0.03, 0.01, 0.39, 0.55, 0.02])).toBe("xhigh");
  });
  it.each([{ failed: true }, { stopReason: "error" }, { stopReason: "maxTurns" }])(
    "keeps the level after a failed turn: %j",
    (facts) => {
      const recovery = {
        ...question,
        state: {
          ...question.state,
          previousTurn: { toolCalls: 1, seconds: 1, filesChanged: 0, failed: false, ...facts },
        },
      };
      expect(selectEffort(recovery, answer([0.9, 0.05, 0.05]), "high", "medium")).toEqual({
        effort: "high",
        kept: "recovering",
      });
    },
  );
  it.each([{ toolErrors: 2 }, { stopReason: "steered" }, { stopReason: "interrupted" }])(
    "lowers the level after a turn that didn't fail: %j",
    (facts) => {
      const after = {
        ...question,
        state: {
          ...question.state,
          previousTurn: { toolCalls: 1, seconds: 1, filesChanged: 0, failed: false, ...facts },
        },
      };
      expect(selectEffort(after, answer([0.9, 0.05, 0.05]), "high", "medium").effort).toBe("low");
    },
  );
  it("runs at the fallback when the decision model can't tell", () => {
    expect(
      selectEffort(question, answer([0.95, 0.04, 0.01], { contextSufficient: 0.1 }), "low", "medium"),
    ).toEqual({ effort: "medium", kept: "fallback" });
    expect(selectEffort(question, answer([0.4, 0.3, 0.3], { confidence: 0.2 }), "high", "medium")).toEqual({
      effort: "medium",
      kept: "unsure",
    });
  });
  it("takes the fallback's next level up, or the model's highest", () => {
    expect(supportedLevel(["low", "medium", "high"], "minimal")).toBe("low");
    expect(supportedLevel(["low", "high"], "medium")).toBe("high");
    expect(supportedLevel(["low", "medium", "high"], "max")).toBe("high");
  });
  it("rejects malformed distributions rather than selecting low", () => {
    for (const probabilities of [
      [],
      [0, 0, 0],
      [-1, 1, 1],
      [NaN, 0, 1],
      [Infinity, 0, 0],
      [0.2, 0.2],
      [0.2, 0.2, 0.2],
    ]) {
      expect(validProbabilities(probabilities, 3)).toBe(false);
      expect(selectEffort(question, answer(probabilities), "low", "medium").effort).toBe("medium");
    }
  });
  it("projects difficulty onto sparse supported effort scales without losing mass", () => {
    expect(supportedProbabilities(["low", "high"], [0.1, 0.2, 0.3, 0.2, 0.1, 0.1])).toEqual([
      0.30000000000000004, 0.7,
    ]);
  });
  it("keeps the end of the previous reply and bounds each field", () => {
    const text = `request ${"x".repeat(5000)} next: repair the parser`;
    expect(clipContext(text, 1000).length).toBeLessThanOrEqual(1000);
    expect(
      effortState({ from: "user", text }, [{ sent: text, replied: text }], undefined).recent[0]?.replied,
    ).toContain("next: repair the parser");
  });
});
