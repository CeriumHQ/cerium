import { makeFakeAdapter } from "@cerium/harness/testing";
import type { AgentEvent, AgentId, EventPayload, LimitPolicy, ModelInfo } from "@cerium/protocol";
import { Store } from "@cerium/store";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Scope } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Orchestrator, UserSettings, type CatalogEntry } from "../src/index.ts";
import type { OrchestratorContext } from "../src/context.ts";
import { OrchestratorError } from "../src/errors.ts";
import type { LeadSwitching } from "../src/leadSwitching.ts";
import { makeLimitPauses } from "../src/limitPauses.ts";
import { makeRuntime } from "../src/runtime.ts";
import { failoverTarget, limitEpisode, openPause, pauseEnd } from "../src/limits.ts";
import { recordActivity, recordEvents, testLayer, testStore } from "./fakes.ts";

const codexEntry: CatalogEntry = {
  alias: "luna",
  provider: "codex",
  model: "gpt-6-luna",
  description: "Quick coding",
};

const startThread = (onLimit?: LimitPolicy) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator;
    return yield* orchestrator.createThread({
      title: "Test",
      mode: "work",
      cwd: ".",
      ...(onLimit ? { onLimit } : {}),
      lead: { provider: "claude", model: "opus", effort: "high", access: "auto" },
    });
  });

const tags = (events: ReadonlyArray<AgentEvent>, tag: EventPayload["_tag"]) =>
  events.filter((event) => event.payload._tag === tag);

const idle = (agentId: AgentId) => (events: ReadonlyArray<AgentEvent>) =>
  events.find(
    (event) =>
      event.agentId === agentId &&
      event.payload._tag === "AgentStateChanged" &&
      event.payload.state === "idle",
  );

const turnsCompleted = (count: number, agentId: AgentId) => (events: ReadonlyArray<AgentEvent>) => {
  const done = events.filter(
    (event) =>
      event.agentId === agentId &&
      event.payload._tag === "TurnCompleted" &&
      event.payload.stopReason === "completed",
  );
  return done.length >= count ? done : undefined;
};

describe("Orchestrator limits", () => {
  it.effect("waits for the reset and goes on in the same session, once", () => {
    const fake = makeFakeAdapter("claude", {
      limit: (turn) => (turn === 1 ? { provider: "claude", resetsAt: 250, message: "out" } : undefined),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordActivity;
      const { lead } = yield* startThread("wait");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      const paused = yield* waitFor((events) => tags(events, "LimitPaused")[0]);
      assert.deepInclude(paused.payload, {
        _tag: "LimitPaused",
        provider: "claude",
        reported: true,
        attempt: 1,
      });
      assert.lengthOf(fake.sessions[0]?.sent ?? [], 1, "nothing is sent while paused");

      yield* TestClock.adjust("250 millis");
      yield* waitFor((events) => tags(events, "LimitResumed")[0]);
      yield* TestClock.adjust("20 millis"); // Batch the reset notice into a turn.
      yield* waitFor(turnsCompleted(1, lead.id));
      const history = yield* store.listEvents(lead.id);
      assert.lengthOf(tags(history, "LimitResumed"), 1);
      assert.deepEqual(tags(history, "LimitResumed")[0]?.payload, { _tag: "LimitResumed", by: "reset" });
      assert.lengthOf(fake.sessions, 1, "the same session");
      assert.lengthOf(fake.sessions[0]?.sent ?? [], 2);
      assert.include(fake.sessions[0]?.sent[1] ?? "", "usage limit has reset");
      // It stays resumed: no second pause, no second resume.
      yield* TestClock.adjust("300 millis");
      const settled = yield* store.listEvents(lead.id);
      assert.lengthOf(tags(settled, "LimitPaused"), 1);
      assert.lengthOf(tags(settled, "LimitResumed"), 1);
      assert.lengthOf(fake.sessions[0]?.sent ?? [], 2);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("sends a message to a paused lead at once and ends the pause", () => {
    const fake = makeFakeAdapter("claude", {
      limit: (turn) =>
        turn === 1 ? { provider: "claude", resetsAt: Date.now() + 3_600_000, message: "out" } : undefined,
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startThread("wait");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor((events) => tags(events, "LimitPaused")[0]);
      yield* orchestrator.sendUserMessage(lead.id, "Try now");
      yield* waitFor(turnsCompleted(1, lead.id));
      const history = yield* store.listEvents(lead.id);
      assert.deepEqual(
        tags(history, "LimitResumed").map((event) => event.payload),
        [{ _tag: "LimitResumed", by: "message" }],
      );
      assert.include(fake.sessions[0]?.sent[1] ?? "", "Try now");
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("keeps a pause across a restart and resumes the lead's session when it ends", () => {
    const fake = makeFakeAdapter("claude", {
      limit: (turn) =>
        turn === 1 ? { provider: "claude", resetsAt: Date.now() + 600, message: "out" } : undefined,
    });
    const database = join(mkdtempSync(join(tmpdir(), "cerium-limit-")), "cerium.db");
    return Effect.gen(function* () {
      const leadId = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const { waitFor } = yield* recordEvents;
        const { lead } = yield* startThread("wait");
        yield* orchestrator.sendUserMessage(lead.id, "Build it");
        yield* waitFor((events) => tags(events, "LimitPaused")[0]);
        return lead.id;
      }).pipe(Effect.provide(testLayer([fake.adapter], { database })), Effect.scoped);

      // The app was closed: the pause is still open in the lead's history.
      const closed = yield* Effect.gen(function* () {
        const store = yield* Store;
        return yield* store.listEvents(leadId);
      }).pipe(Effect.provide(testStore(database)));
      assert.lengthOf(tags(closed, "LimitPaused"), 1);
      assert.lengthOf(tags(closed, "LimitResumed"), 0, "quitting doesn't end a pause");

      yield* Effect.gen(function* () {
        const { waitFor } = yield* recordEvents;
        yield* waitFor((events) => tags(events, "LimitResumed")[0]);
        yield* waitFor(turnsCompleted(1, leadId));
        const store = yield* Store;
        const history = yield* store.listEvents(leadId);
        assert.lengthOf(tags(history, "LimitResumed"), 1);
        assert.strictEqual(fake.sessions[1]?.options.resume, "fake-1");
        assert.include(fake.sessions[1]?.sent[0] ?? "", "usage limit has reset");
      }).pipe(Effect.provide(testLayer([fake.adapter], { database })), Effect.scoped);
    });
  });

  it.effect("resumes at once on start when the reset came while the app was closed", () => {
    const fake = makeFakeAdapter("claude", {
      limit: (turn) => (turn === 1 ? { provider: "claude", resetsAt: 80, message: "out" } : undefined),
    });
    const database = join(mkdtempSync(join(tmpdir(), "cerium-limit-")), "cerium.db");
    return Effect.gen(function* () {
      const leadId = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator;
        const { waitFor } = yield* recordActivity;
        const { lead } = yield* startThread("wait");
        yield* orchestrator.sendUserMessage(lead.id, "Build it");
        yield* waitFor((events) => tags(events, "LimitPaused")[0]);
        return lead.id;
      }).pipe(Effect.provide(testLayer([fake.adapter], { database })), Effect.scoped);
      yield* TestClock.adjust("200 millis");
      yield* Effect.gen(function* () {
        const store = yield* Store;
        const { waitFor } = yield* recordActivity;
        // Startup can publish the resume before the listener subscribes. It must
        // appear without advancing time on the new layer.
        if (tags(yield* store.listEvents(leadId), "LimitResumed").length === 0) {
          yield* waitFor((events) => tags(events, "LimitResumed")[0]);
        }
        yield* TestClock.adjust("20 millis");
        yield* waitFor(turnsCompleted(1, leadId));
        const history = yield* store.listEvents(leadId);
        assert.lengthOf(tags(history, "LimitResumed"), 1);
      }).pipe(Effect.provide(testLayer([fake.adapter], { database })), Effect.scoped);
    });
  });

  it.effect("a stopped lead doesn't resume on its own", () => {
    const fake = makeFakeAdapter("claude", {
      limit: (turn) => (turn === 1 ? { provider: "claude", resetsAt: 200, message: "out" } : undefined),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordActivity;
      const { lead } = yield* startThread("wait");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor((events) => tags(events, "LimitPaused")[0]);
      yield* orchestrator.stopAgent(lead.id);
      yield* TestClock.adjust("400 millis");
      const history = yield* store.listEvents(lead.id);
      assert.deepEqual(
        tags(history, "LimitResumed").map((event) => event.payload),
        [{ _tag: "LimitResumed", by: "stopped" }],
      );
      assert.lengthOf(fake.sessions[0]?.sent ?? [], 1);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("fails over to the next harness with the work so far, and doesn't go back", () => {
    const claude = makeFakeAdapter("claude", {
      work: () => [
        { _tag: "ToolCallStarted", callId: "c1", toolName: "Edit", input: { file_path: "src/a.ts" } },
      ],
      limit: () => ({ provider: "claude", message: "out" }),
    });
    const codex = makeFakeAdapter("codex");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startThread("failover");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor(turnsCompleted(1, lead.id));
      const history = yield* store.listEvents(lead.id);
      const handoff = tags(history, "LeadHandedOff")[0]?.payload;
      assert.deepInclude(handoff, {
        _tag: "LeadHandedOff",
        cause: "limit",
        provider: "codex",
        model: "gpt-6-luna",
      });
      const told = codex.sessions[0]?.sent[0] ?? "";
      assert.include(told, "ran out of usage in the middle of a turn");
      assert.include(told, "[Input]\nBuild it");
      assert.include(told, "What the cut-off turn had done");
      assert.include(told, "- Edit: src/a.ts");
      assert.include(told, "Carry on from where it stopped");
      assert.lengthOf(claude.sessions, 1);
      assert.lengthOf(tags(history, "LimitPaused"), 0);
      assert.lengthOf(tags(history, "LimitReached"), 1);
    }).pipe(
      Effect.provide(testLayer([claude.adapter, codex.adapter], { catalog: [codexEntry] })),
      Effect.scoped,
    );
  });

  it.live("doesn't loop between harnesses that are all out: it waits instead", () => {
    const claude = makeFakeAdapter("claude", { limit: () => ({ provider: "claude", message: "out" }) });
    const codex = makeFakeAdapter("codex", { limit: () => ({ provider: "codex", message: "out" }) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startThread("failover");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor((events) => tags(events, "LimitPaused")[0]);
      const history = yield* store.listEvents(lead.id);
      assert.lengthOf(tags(history, "LeadHandedOff"), 1, "moved once, not back");
      assert.lengthOf(claude.sessions, 1);
      assert.deepInclude(tags(history, "LimitPaused")[0]?.payload, { provider: "codex", reported: false });
    }).pipe(
      Effect.provide(testLayer([claude.adapter, codex.adapter], { catalog: [codexEntry] })),
      Effect.scoped,
    );
  });

  it.live("pauses at an exhausted limit when moving to another harness fails before the handoff", () => {
    const scope = Scope.makeUnsafe();
    const runtimeScope = Scope.makeUnsafe();
    return Effect.gen(function* () {
      const info = {
        id: "agt_limit" as AgentId,
        threadId: "thr_limit" as never,
        role: "lead",
        provider: "claude",
        model: "opus",
        access: "auto",
        state: "idle",
        createdAt: 0,
        updatedAt: 0,
      } as const;
      const rt = yield* makeRuntime(info as never, { scope: runtimeScope, sequence: 0, fresh: false });
      const runtimes = new Map([[info.id, rt]]);
      const emitted: Array<EventPayload> = [];
      let handoffs = 0;
      const ctx = {
        store: { listEvents: () => Effect.succeed([]) },
        adapters: new Map([["codex", {}]]),
        catalog: { entries: Effect.succeed([codexEntry]) },
        config: {
          limitPause: { retry: Duration.millis(10), margin: Duration.zero, maxPauses: 2 },
        },
        settings: { get: Effect.succeed({ limits: { onLimit: "failover" } }) },
        layerScope: scope,
        pauseTimers: new Map(),
        runtimes,
        forAgent: () => (operation: Effect.Effect<never>) => operation,
        emit: (_runtime: unknown, payload: EventPayload) => Effect.sync(() => void emitted.push(payload)),
        emitTo: (_info: unknown, _runtime: unknown, payload: EventPayload) =>
          Effect.sync(() => void emitted.push(payload)),
        cancelPauseTimer: () => Effect.void,
        threadInfo: () => Effect.succeed({ id: info.threadId, onLimit: "failover" }),
      } as unknown as OrchestratorContext;
      const leads = {
        handOff: () => {
          handoffs += 1;
          return Effect.fail(new OrchestratorError({ reason: "unavailable", message: "handoff failed" }));
        },
      } as unknown as LeadSwitching;
      const limits = makeLimitPauses(ctx, {} as never, leads);
      yield* limits.handleLimit(rt, { _tag: "LimitReached", provider: "claude", message: "out" });
      for (
        let attempt = 0;
        attempt < 100 && !emitted.some((payload) => payload._tag === "LimitPaused");
        attempt++
      ) {
        yield* Effect.sleep("5 millis");
      }
      assert.strictEqual(handoffs, 1);
      assert.deepInclude(
        emitted.find((payload) => payload._tag === "LimitPaused"),
        { _tag: "LimitPaused", provider: "claude", attempt: 1 },
      );
    });
  });

  it.live("reports a failed limit handoff whose runtime is already gone", () => {
    const scope = Scope.makeUnsafe();
    const runtimeScope = Scope.makeUnsafe();
    return Effect.gen(function* () {
      const info = {
        id: "agt_limit" as AgentId,
        threadId: "thr_limit" as never,
        role: "lead",
        provider: "claude",
        model: "opus",
        access: "auto",
        state: "idle",
        createdAt: 0,
        updatedAt: 0,
      } as const;
      const rt = yield* makeRuntime(info as never, { scope: runtimeScope, sequence: 0, fresh: false });
      const runtimes = new Map([[info.id, rt]]);
      const emitted: Array<EventPayload> = [];
      let handoffs = 0;
      const ctx = {
        store: { listEvents: () => Effect.succeed([]) },
        adapters: new Map([["codex", {}]]),
        catalog: { entries: Effect.succeed([codexEntry]) },
        config: {
          limitPause: { retry: Duration.millis(10), margin: Duration.zero, maxPauses: 2 },
        },
        settings: { get: Effect.succeed({ limits: { onLimit: "failover" } }) },
        layerScope: scope,
        pauseTimers: new Map(),
        runtimes,
        forAgent: () => (operation: Effect.Effect<never>) => operation,
        emit: (_runtime: unknown, payload: EventPayload) => Effect.sync(() => void emitted.push(payload)),
        emitTo: (_info: unknown, _runtime: unknown, payload: EventPayload) =>
          Effect.sync(() => void emitted.push(payload)),
        cancelPauseTimer: () => Effect.void,
        threadInfo: () => Effect.succeed({ id: info.threadId, onLimit: "failover" }),
      } as unknown as OrchestratorContext;
      const leads = {
        handOff: () => {
          handoffs += 1;
          runtimes.delete(info.id);
          rt.ended = true;
          return Effect.fail(new OrchestratorError({ reason: "unavailable", message: "handoff failed" }));
        },
      } as unknown as LeadSwitching;
      const limits = makeLimitPauses(ctx, {} as never, leads);
      yield* limits.handleLimit(rt, { _tag: "LimitReached", provider: "claude", message: "out" });
      for (
        let attempt = 0;
        attempt < 100 && !emitted.some((payload) => payload._tag === "AgentError");
        attempt++
      ) {
        yield* Effect.sleep("5 millis");
      }
      assert.strictEqual(handoffs, 1);
      assert.isFalse(emitted.some((payload) => payload._tag === "LimitPaused"));
      assert.deepInclude(
        emitted.find((payload) => payload._tag === "AgentError"),
        {
          _tag: "AgentError",
          kind: "unknown",
          retryable: true,
          message: "Couldn't move to codex after reaching the limit: handoff failed",
        },
      );
    });
  });

  it.live("gives up after too many pauses in a row and says so", () => {
    const fake = makeFakeAdapter("claude", { limit: () => ({ provider: "claude", message: "out" }) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startThread("wait");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor((events) =>
        events.find(
          (event) =>
            event.payload._tag === "AgentError" && event.payload.message.startsWith("Still at its limit"),
        ),
      );
      const history = yield* store.listEvents(lead.id);
      assert.lengthOf(tags(history, "LimitPaused"), 2);
      assert.deepEqual(
        tags(history, "LimitPaused").map((event) =>
          event.payload._tag === "LimitPaused" ? event.payload.attempt : 0,
        ),
        [1, 2],
      );
    }).pipe(Effect.provide(testLayer([fake.adapter], { limitPause: { maxPauses: 2 } })), Effect.scoped);
  });

  it.effect("leaves the turn failed when the thread's policy is off, whatever the setting says", () => {
    const fake = makeFakeAdapter("claude", { limit: () => ({ provider: "claude", message: "out" }) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const store = yield* Store;
      const { waitFor } = yield* recordActivity;
      const { lead } = yield* startThread("off");
      yield* orchestrator.sendUserMessage(lead.id, "Build it");
      yield* waitFor(idle(lead.id));
      yield* TestClock.adjust("150 millis");
      const history = yield* store.listEvents(lead.id);
      assert.deepInclude(tags(history, "TurnCompleted")[0]?.payload, { stopReason: "error" });
      assert.lengthOf(tags(history, "LimitReached"), 1);
      assert.lengthOf(tags(history, "LimitPaused"), 0);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.effect("follows the setting for all threads until a thread chooses, and changes with the choice", () => {
    const fake = makeFakeAdapter("claude", { limit: () => ({ provider: "claude", message: "out" }) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const settings = yield* UserSettings;
      const store = yield* Store;
      const { waitFor } = yield* recordActivity;
      yield* settings.update({ limits: { onLimit: "off" } });
      const { lead } = yield* startThread();
      yield* orchestrator.sendUserMessage(lead.id, "one");
      yield* waitFor(idle(lead.id));
      yield* TestClock.adjust("100 millis");
      assert.lengthOf(tags(yield* store.listEvents(lead.id), "LimitPaused"), 0);

      const chosen = yield* orchestrator.setThreadOnLimit(lead.threadId, "wait");
      assert.strictEqual(chosen.onLimit, "wait");
      yield* orchestrator.sendUserMessage(lead.id, "two");
      yield* waitFor((events) => tags(events, "LimitPaused")[0]);
      const cleared = yield* orchestrator.setThreadOnLimit(lead.threadId, undefined);
      assert.isUndefined(cleared.onLimit);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });
});

let sequence = 0;
const event = (payload: EventPayload): AgentEvent =>
  ({
    id: `evt_${sequence}`,
    threadId: "thr_1",
    agentId: "agt_1",
    sequence: sequence++,
    at: sequence,
    payload,
  }) as AgentEvent;

const paused = (resumeAt = 10) =>
  event({ _tag: "LimitPaused", provider: "claude", resumeAt, reported: true, attempt: 1 });

describe("pauseEnd", () => {
  const timing = { retry: 1_000, margin: 30 };

  it("waits past a future reset and backs off when no future reset is reported", () => {
    assert.deepEqual(pauseEnd({ resetsAt: 5_000 }, 1_000, 0, timing), { resumeAt: 5_030, reported: true });
    assert.deepEqual(pauseEnd({}, 1_000, 0, timing), { resumeAt: 2_000, reported: false });
    assert.deepEqual(pauseEnd({}, 1_000, 2, timing), { resumeAt: 4_000, reported: false });
    assert.deepEqual(pauseEnd({ resetsAt: 500 }, 1_000, 0, timing), { resumeAt: 2_000, reported: false });
  });
});

describe("limitEpisode", () => {
  it("collects the harnesses that ran out and the pauses since a turn last completed", () => {
    const episode = limitEpisode([
      event({ _tag: "LimitReached", provider: "codex", message: "old" }),
      event({ _tag: "TurnCompleted", stopReason: "completed" }),
      event({ _tag: "LimitReached", provider: "claude", message: "out" }),
      paused(),
      event({ _tag: "TurnCompleted", stopReason: "error" }),
      event({ _tag: "LimitReached", provider: "cursor", message: "out" }),
    ]);
    assert.deepEqual([...episode.providers].toSorted(), ["claude", "cursor"]);
    assert.strictEqual(episode.pauses, 1);
  });
});

describe("openPause", () => {
  it("is the latest pause nothing has ended", () => {
    const pause = paused(77);
    assert.strictEqual(
      openPause([event({ _tag: "LimitReached", provider: "claude", message: "" }), pause])?.resumeAt,
      77,
    );
  });

  it.each([
    ["a resume", event({ _tag: "LimitResumed", by: "reset" })],
    ["the user's message", event({ _tag: "MessageQueued", message: { _tag: "FromUser", text: "hi" } })],
    ["a new turn", event({ _tag: "TurnInput", items: [{ _tag: "FromUser", text: "hi" }] })],
    [
      "a handoff",
      event({
        _tag: "LeadHandedOff",
        from: { provider: "claude", model: "opus" },
        provider: "codex",
        model: "gpt-6-luna",
      }),
    ],
    ["a rewind", event({ _tag: "ConversationRewound", fromSequence: 0, messageId: "m", via: "fork" })],
  ])("ends with %s", (_name, ending) => {
    assert.isUndefined(openPause([paused(), ending]));
  });
});

describe("failoverTarget", () => {
  const model = (
    provider: ModelInfo["provider"],
    id: string,
    efforts: ModelInfo["efforts"] = [],
  ): ModelInfo => ({
    provider,
    id,
    label: id,
    efforts,
  });
  const offered = [
    model("claude", "opus", ["low", "high"]),
    model("codex", "gpt-6-luna", ["low", "medium", "high"]),
    model("cursor", "composer-2.5"),
  ];
  const installed = () => true;

  it("takes the first harness model that hasn't run out, keeping the effort", () => {
    const target = failoverTarget(
      offered,
      { provider: "claude", effort: "high" },
      new Set(["claude"]),
      installed,
    );
    assert.deepEqual(target, { provider: "codex", model: "gpt-6-luna", effort: "high" });
  });

  it("skips harnesses that ran out or aren't installed, and is none when none is left", () => {
    const next = failoverTarget(offered, { provider: "claude" }, new Set(["claude", "codex"]), installed);
    assert.strictEqual(next?.provider, "cursor");
    assert.isUndefined(
      failoverTarget(offered, { provider: "claude" }, new Set(["claude", "codex", "cursor"]), installed),
    );
    assert.isUndefined(
      failoverTarget(
        offered,
        { provider: "claude" },
        new Set(["claude"]),
        (provider) => provider === "claude",
      ),
    );
  });
});
