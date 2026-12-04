import type { CompletionRequest } from "@cerium/harness";
import { makeFakeAdapter } from "@cerium/harness/testing";
import type { ProviderId } from "@cerium/protocol";
import { Store } from "@cerium/store";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { parseSuggestion } from "../src/followup.ts";
import { Orchestrator, UserSettings, type CatalogEntry } from "../src/index.ts";
import { recordEvents, testLayer } from "./fakes.ts";

const entry = (provider: ProviderId, model: string): CatalogEntry => ({
  alias: model,
  provider,
  model,
  description: "",
  approved: true,
});

/** A follow-up request, as opposed to the thread's title, which the same quick models are asked for. */
const forFollowup = ({ instructions }: CompletionRequest) => instructions.startsWith("Predict");

/** Sends one message to a new thread led by `provider` and resolves with the reply's completed turn. */
const firstTurn = (provider: ProviderId, model: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator;
    const { waitFor } = yield* recordEvents;
    const { lead } = yield* orchestrator.createThread({
      title: "Migration",
      mode: "chat",
      lead: { provider, model, access: "readOnly" },
    });
    yield* orchestrator.sendUserMessage(lead.id, "Check the migration.");
    const done = yield* waitFor((events) =>
      events.find((event) => event.agentId === lead.id && event.payload._tag === "TurnCompleted"),
    );
    return { lead, done };
  });

describe("parseSuggestion", () => {
  it("reads a JSON string, also fenced or wrapped in one item or field", () => {
    for (const reply of [
      '"Push the branch."',
      ' "Push the branch." \n',
      '["Push the branch."]',
      '{"next_message": "Push the branch."}',
      '```json\n"Push the branch."\n```',
      '```\n["Push the branch."]\n```',
    ]) {
      assert.strictEqual(parseSuggestion(reply), "Push the branch.", reply);
    }
  });

  it("reads abstentions, prose and anything ambiguous as no suggestion", () => {
    for (const reply of [
      "null",
      "```json\nnull\n```",
      "[null]",
      '{"suggestion": null}',
      "Push the branch.",
      "Sure! Next you could push the branch.",
      '["Push the branch.", "Open the PR."]',
      '{"a": "Push.", "b": "Open."}',
      "[]",
      '""',
      '"Line one\\nline two"',
      JSON.stringify("x".repeat(241)),
    ]) {
      assert.isNull(parseSuggestion(reply), reply);
    }
  });
});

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
  it.live("asks another harness's quick model when the lead's harness can't answer", () => {
    const suggestion = "Run the compatibility check.";
    // Without `complete`, the fake fails every completion as a signed-out harness does.
    const devin = makeFakeAdapter("devin", { reply: () => "Only the check remains." });
    const codex = makeFakeAdapter("codex", {
      complete: (request) => (forFollowup(request) ? JSON.stringify(suggestion) : "Migration check"),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead, done } = yield* firstTurn("devin", "fake-model");
      assert.strictEqual(
        yield* orchestrator.suggestFollowup(lead.threadId, lead.id, done.sequence),
        suggestion,
      );
      assert.deepStrictEqual(
        devin.completions.filter(forFollowup).map(({ model }) => model),
        ["fake-model"],
      );
      const calls = codex.completions.filter(forFollowup);
      assert.deepStrictEqual(
        calls.map(({ model }) => model),
        ["gpt-6-luna"],
      );
      assert.include(calls[0]?.prompt ?? "", "Only the check remains.");
      const started = yield* (yield* Store).listEvents(lead.id, { tags: ["HelperCallStarted"] });
      assert.deepStrictEqual(
        started.flatMap(({ payload }) =>
          payload._tag === "HelperCallStarted" && payload.purpose === "followup" ? [payload.provider] : [],
        ),
        ["devin", "codex"],
      );
    }).pipe(
      Effect.provide(testLayer([devin.adapter, codex.adapter], { catalog: [entry("codex", "gpt-6-luna")] })),
    );
  });

  it.live("keeps the conversation on the lead's harness when other harnesses are turned off", () => {
    const devin = makeFakeAdapter("devin", { reply: () => "Only the check remains." });
    const codex = makeFakeAdapter("codex", {
      complete: (request) => (forFollowup(request) ? JSON.stringify("Run the check.") : "Migration check"),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* (yield* UserSettings).update({ followups: { otherHarnesses: false } });
      const { lead, done } = yield* firstTurn("devin", "fake-model");
      assert.isNull(yield* orchestrator.suggestFollowup(lead.threadId, lead.id, done.sequence));
      assert.lengthOf(devin.completions.filter(forFollowup), 1);
      assert.lengthOf(codex.completions.filter(forFollowup), 0);
    }).pipe(
      Effect.provide(testLayer([devin.adapter, codex.adapter], { catalog: [entry("codex", "gpt-6-luna")] })),
    );
  });

  it.live("passes over models that can't answer and stops at the first that abstains", () => {
    const claude = makeFakeAdapter("claude", { reply: () => "Only the check remains." });
    const codex = makeFakeAdapter("codex", {
      complete: (request) => (forFollowup(request) ? "null" : "Migration check"),
    });
    const cursor = makeFakeAdapter("cursor", { complete: () => JSON.stringify("Invented step.") });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead, done } = yield* firstTurn("claude", "opus");
      assert.isNull(yield* orchestrator.suggestFollowup(lead.threadId, lead.id, done.sequence));
      // The lead and Haiku are logged out; Codex answers that there is nothing to suggest.
      assert.deepStrictEqual(
        claude.completions.filter(forFollowup).map(({ model }) => model),
        ["opus", "haiku"],
      );
      assert.lengthOf(codex.completions.filter(forFollowup), 1);
      assert.lengthOf(cursor.completions.filter(forFollowup), 0);
    }).pipe(
      Effect.provide(
        testLayer([claude.adapter, codex.adapter, cursor.adapter], {
          catalog: [entry("claude", "haiku"), entry("codex", "gpt-6-luna"), entry("cursor", "composer-2.5")],
        }),
      ),
    );
  });
});
