import { makeFakeAdapter } from "@cerium/harness/testing";
import type { AgentEvent, AgentId, EventPayload } from "@cerium/protocol";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Stream } from "effect";
import { TestClock } from "effect/testing";

import { Orchestrator, type CatalogEntry } from "../src/index.ts";
import { recordActivity, recordEvents, testLayer } from "./fakes.ts";

const startThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator;
  return yield* orchestrator.createThread({
    title: "Test",
    mode: "chat",
    lead: { provider: "claude", model: "opus", access: "ask" },
  });
});

/** Two tool calls, one after the other, for the first message only. */
const twoCalls = (text: string): ReadonlyArray<EventPayload> =>
  text === "go"
    ? [
        { _tag: "ToolCallStarted", callId: "c1", toolName: "Bash", input: {} },
        { _tag: "ToolCallCompleted", callId: "c1", output: "ok", isError: false },
        { _tag: "ToolCallStarted", callId: "c2", toolName: "Bash", input: {} },
        { _tag: "ToolCallCompleted", callId: "c2", output: "ok", isError: false },
      ]
    : [];

const find =
  (agentId: AgentId, test: (payload: EventPayload) => boolean) => (events: ReadonlyArray<AgentEvent>) =>
    events.find((event) => event.agentId === agentId && test(event.payload));

const turnEnd = (stopReason: string) => (payload: EventPayload) =>
  payload._tag === "TurnCompleted" && payload.stopReason === stopReason;

describe("Orchestrator steering", () => {
  it.live("hands a message sent mid-turn to the agent once its tool call finishes", () => {
    const fake = makeFakeAdapter("claude", { work: twoCalls, workPause: Duration.millis(300) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "ToolCallStarted"));
      yield* orchestrator.sendUserMessage(lead.id, "change course");

      yield* waitFor(find(lead.id, turnEnd("steered")));
      yield* waitFor(find(lead.id, turnEnd("completed")));
      assert.deepStrictEqual(fake.sessions[0]?.sent.length, 2);
      assert.include(fake.sessions[0]?.sent[1], "change course");
      assert.isFalse(
        seen.some((event) => event.payload._tag === "ToolCallStarted" && event.payload.callId === "c2"),
        "the turn stopped before its next tool call",
      );
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("leaves a turn with nothing waiting to finish its tool calls", () => {
    const fake = makeFakeAdapter("claude", { work: twoCalls, workPause: Duration.millis(50) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor(find(lead.id, turnEnd("completed")));
      assert.isTrue(
        seen.some((event) => event.payload._tag === "ToolCallCompleted" && event.payload.callId === "c2"),
      );
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("steers at once when the user asks, without waiting for the tool call", () => {
    const fake = makeFakeAdapter("claude", { work: twoCalls, workPause: Duration.seconds(30) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "ToolCallStarted"));
      // Nothing waits yet: steering leaves the turn alone.
      yield* orchestrator.steerAgent(lead.id);
      yield* orchestrator.sendUserMessage(lead.id, "now");
      yield* orchestrator.steerAgent(lead.id);

      yield* waitFor(find(lead.id, turnEnd("steered")));
      yield* waitFor(find(lead.id, turnEnd("completed")));
      assert.deepStrictEqual(fake.sessions[0]?.sent.length, 2);
      assert.include(fake.sessions[0]?.sent[1], "now");
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });
});

/** One slow tool call for the first message only, so a message sent meanwhile waits behind it. */
const oneCall = (text: string): ReadonlyArray<EventPayload> =>
  text === "go"
    ? [
        { _tag: "ToolCallStarted", callId: "c1", toolName: "Bash", input: {} },
        { _tag: "ToolCallCompleted", callId: "c1", output: "ok", isError: false },
      ]
    : [];

/** The id Cerium gave the user's message with this text. */
const queuedId = (events: ReadonlyArray<AgentEvent>, text: string) => {
  for (const { payload } of events) {
    if (payload._tag === "MessageQueued" && payload.message.text === text) return payload.message.id ?? "";
  }
  return "";
};

describe("Orchestrator withdrawing a queued message", () => {
  it.live("takes back a message waiting behind a tool call, so no turn delivers it", () => {
    const fake = makeFakeAdapter("claude", { work: oneCall, workPause: Duration.millis(400) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "ToolCallStarted"));
      yield* orchestrator.sendUserMessage(lead.id, "never mind");
      const id = queuedId(seen, "never mind");

      assert.isTrue(yield* orchestrator.withdrawMessage(lead.id, id));
      assert.isFalse(yield* orchestrator.withdrawMessage(lead.id, id), "it was taken back already");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "TurnCompleted"));
      assert.isTrue(
        seen.some((event) => event.payload._tag === "MessageWithdrawn" && event.payload.messageId === id),
      );
      assert.isFalse(
        seen.some(
          (event) => event.payload._tag === "TurnCompleted" && event.payload.stopReason === "steered",
        ),
        "nothing was left to steer the turn for",
      );
      assert.deepStrictEqual(fake.sessions[0]?.sent.length, 1);
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("won't take back a message a turn already delivered", () => {
    const fake = makeFakeAdapter("claude", {});
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "hello");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "TurnCompleted"));

      assert.isFalse(yield* orchestrator.withdrawMessage(lead.id, queuedId(seen, "hello")));
      assert.isFalse(seen.some((event) => event.payload._tag === "MessageWithdrawn"));
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });

  it.live("takes back a stopped lead's waiting message, which its next session never hears", () => {
    const fake = makeFakeAdapter("claude", { work: oneCall, workPause: Duration.seconds(30) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { lead } = yield* startThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor(find(lead.id, (payload) => payload._tag === "ToolCallStarted"));
      yield* orchestrator.sendUserMessage(lead.id, "drop this");
      yield* orchestrator.stopAgent(lead.id);

      assert.isTrue(yield* orchestrator.withdrawMessage(lead.id, queuedId(seen, "drop this")));
      yield* orchestrator.sendUserMessage(lead.id, "carry on");
      yield* waitFor(
        find(
          lead.id,
          (payload) =>
            payload._tag === "TurnInput" &&
            payload.items.some((item) => item._tag === "FromUser" && item.text === "carry on"),
        ),
      );
      const resumed = fake.sessions.at(-1)?.sent ?? [];
      assert.isTrue(resumed.some((sent) => sent.includes("carry on")));
      assert.isFalse(resumed.some((sent) => sent.includes("drop this")));
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });
});

const scout: CatalogEntry = { alias: "scout", provider: "claude", model: "haiku", description: "Lookups" };

const startWorkThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator;
  return yield* orchestrator.createThread({
    title: "Test",
    mode: "work",
    cwd: ".",
    lead: { provider: "claude", model: "opus", access: "ask" },
  });
});

const idleOf = (events: ReadonlyArray<AgentEvent>, agentId: AgentId) =>
  events.find(
    (event) =>
      event.agentId === agentId &&
      event.payload._tag === "AgentStateChanged" &&
      event.payload.state === "idle",
  );

describe("Orchestrator.stopThread", () => {
  it.effect("denies what waits on the user, ends every turn and wakes nobody", () => {
    const fake = makeFakeAdapter("claude", { askPermission: true });
    const adapter = {
      ...fake.adapter,
      startSession: (options: Parameters<typeof fake.adapter.startSession>[0]) =>
        fake.adapter.startSession(options).pipe(
          Effect.map((session) => {
            if (options.model !== scout.model) return session;
            // The child's permission event is hidden. A subsequent event from the same
            // harness stream proves the orchestrator has routed the request to the lead.
            return {
              ...session,
              events: session.events.pipe(
                Stream.flatMap((event) =>
                  event.payload._tag === "PermissionRequested"
                    ? Stream.make(event, { payload: { _tag: "TodosUpdated", items: [] } as const })
                    : Stream.succeed(event),
                ),
              ),
            };
          }),
        ),
    };
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordActivity;
      const { thread, lead } = yield* startWorkThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor((events) =>
        events.find((event) => event.agentId === lead.id && event.payload._tag === "PermissionRequested"),
      );
      const outcome = yield* orchestrator.spawn(lead.id, { role: "scout", model: "scout", prompt: "look" });
      assert(outcome._tag === "Spawned");
      const childId = outcome.agentId;
      yield* TestClock.adjust("20 millis");
      yield* waitFor(find(childId, (payload) => payload._tag === "TodosUpdated"));
      assert.strictEqual(fake.sessions[1]?.sent.length, 1, "the child is mid-turn");
      yield* orchestrator.spawn(lead.id, {
        role: "reviewer",
        model: "sonnet",
        provider: "claude",
        prompt: "Review",
      });
      assert.isTrue(orchestrator.awaitingApproval(thread.id));

      const stopped = yield* orchestrator.stopThread(thread.id);
      assert.deepStrictEqual(stopped, { agents: 2, approvals: 3 });

      yield* waitFor((events) => idleOf(events, lead.id));
      yield* waitFor((events) => idleOf(events, childId));
      assert.isFalse(orchestrator.awaitingApproval(thread.id));
      assert.isTrue(
        seen.some(
          (event) => event.payload._tag === "SpawnApprovalResolved" && event.payload.decision === "deny",
        ),
      );
      assert.isTrue(
        seen.some(
          (event) =>
            event.agentId === lead.id &&
            event.payload._tag === "PermissionResolved" &&
            event.payload.decision === "deny",
        ),
      );

      // The child's finished turn doesn't report back, and the notice about its request is dropped.
      yield* TestClock.adjust("150 millis");
      assert.deepStrictEqual(fake.sessions[0]?.sent, ["go"], "the lead starts no turn of its own accord");

      const nothing = yield* orchestrator.stopThread(thread.id);
      assert.deepStrictEqual(nothing, { agents: 0, approvals: 0 });
    }).pipe(Effect.provide(testLayer([adapter], { catalog: [scout] })), Effect.scoped);
  });

  it.live("interrupts a turn whose session is still starting, without sending it later", () => {
    const gate = Deferred.makeUnsafe<void>();
    const base = makeFakeAdapter("claude");
    const gated = {
      ...base.adapter,
      startSession: (options: Parameters<typeof base.adapter.startSession>[0]) =>
        Deferred.await(gate).pipe(Effect.andThen(base.adapter.startSession(options))),
    };
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startWorkThread;

      yield* orchestrator.sendUserMessage(lead.id, "first");
      yield* waitFor((events) =>
        events.find(
          (event) => event.payload._tag === "AgentStateChanged" && event.payload.state === "queued",
        ),
      );
      yield* orchestrator.interruptAgent(lead.id);

      yield* waitFor((events) =>
        events.find(
          (event) =>
            event.agentId === lead.id &&
            event.payload._tag === "TurnCompleted" &&
            event.payload.stopReason === "interrupted",
        ),
      );
      assert.strictEqual((yield* orchestrator.agent(lead.id)).state, "idle");
      assert.lengthOf(base.sessions, 0, "the harness session is still behind its gate");

      yield* Deferred.succeed(gate, undefined);
      yield* orchestrator.sendUserMessage(lead.id, "next");
      yield* waitFor(() => (base.sessions[0]?.sent.includes("next") ? true : undefined));
      assert.deepStrictEqual(base.sessions[0]?.sent, ["next"], "the interrupted first turn is never sent");
    }).pipe(Effect.provide(testLayer([gated])), Effect.scoped);
  });

  it.live("stops a turn whose session is still starting, without sending it later", () => {
    const gate = Deferred.makeUnsafe<void>();
    const base = makeFakeAdapter("claude");
    const gated = {
      ...base.adapter,
      startSession: (options: Parameters<typeof base.adapter.startSession>[0]) =>
        Deferred.await(gate).pipe(Effect.andThen(base.adapter.startSession(options))),
    };
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { thread, lead } = yield* startWorkThread;

      yield* orchestrator.sendUserMessage(lead.id, "first");
      yield* waitFor((events) =>
        events.find(
          (event) => event.payload._tag === "AgentStateChanged" && event.payload.state === "queued",
        ),
      );
      assert.deepStrictEqual(yield* orchestrator.stopThread(thread.id), { agents: 1, approvals: 0 });

      yield* waitFor((events) =>
        events.find(
          (event) =>
            event.agentId === lead.id &&
            event.payload._tag === "TurnCompleted" &&
            event.payload.stopReason === "interrupted",
        ),
      );
      assert.strictEqual((yield* orchestrator.agent(lead.id)).state, "idle");
      assert.lengthOf(base.sessions, 0, "the harness session is still behind its gate");

      yield* Deferred.succeed(gate, undefined);
      yield* orchestrator.sendUserMessage(lead.id, "next");
      yield* waitFor(() => (base.sessions[0]?.sent.includes("next") ? true : undefined));
      assert.deepStrictEqual(base.sessions[0]?.sent, ["next"], "the interrupted first turn is never sent");
    }).pipe(Effect.provide(testLayer([gated])), Effect.scoped);
  });

  it.live("reports sibling tasks interrupted while their sessions start together", () => {
    const gate = Deferred.makeUnsafe<void>();
    const base = makeFakeAdapter("claude", { turnDuration: Duration.seconds(30) });
    const gated = {
      ...base.adapter,
      startSession: (options: Parameters<typeof base.adapter.startSession>[0]) =>
        options.model === "haiku"
          ? Deferred.await(gate).pipe(Effect.andThen(base.adapter.startSession(options)))
          : base.adapter.startSession(options),
    };
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { waitFor } = yield* recordEvents;
      const { lead } = yield* startWorkThread;
      yield* orchestrator.sendUserMessage(lead.id, "lead work");
      yield* waitFor((events) =>
        events.find(
          (event) =>
            event.agentId === lead.id &&
            event.payload._tag === "AgentStateChanged" &&
            event.payload.state === "running",
        ),
      );

      const first = yield* orchestrator.spawn(lead.id, { role: "one", model: "scout", prompt: "one" });
      const second = yield* orchestrator.spawn(lead.id, { role: "two", model: "scout", prompt: "two" });
      const firstId = first._tag === "Spawned" ? first.agentId : lead.id;
      const secondId = second._tag === "Spawned" ? second.agentId : lead.id;
      yield* waitFor((events) =>
        [firstId, secondId].every((agentId) =>
          events.some(
            (event) =>
              event.agentId === agentId &&
              event.payload._tag === "AgentStateChanged" &&
              event.payload.state === "queued",
          ),
        )
          ? true
          : undefined,
      );

      yield* orchestrator.interruptAgent(lead.id, { includeChildren: true });
      const input = yield* waitFor((events) =>
        events
          .flatMap((event) =>
            event.agentId === lead.id && event.payload._tag === "TurnInput" ? [event.payload.items] : [],
          )
          .find(
            (items) =>
              items.filter(
                (item) => item._tag === "ChildFinishedTurn" && item.text.includes("Interrupted before"),
              ).length === 2,
          ),
      );
      assert.deepStrictEqual(
        input
          .filter((item) => item._tag === "ChildFinishedTurn")
          .map((item) => (item._tag === "ChildFinishedTurn" ? item.agentId : lead.id))
          .sort(),
        [firstId, secondId].sort(),
        "both sibling results reach the lead's one next turn",
      );
      assert.isFalse(
        base.sessions.some((session) => session.options.model === "haiku"),
        "both child harness sessions are still behind their gate",
      );

      yield* Deferred.succeed(gate, undefined);
      yield* waitFor((events) =>
        [firstId, secondId].every((agentId) =>
          events.some((event) => event.agentId === agentId && event.payload._tag === "SessionStarted"),
        )
          ? true
          : undefined,
      );
      for (const session of base.sessions.filter((session) => session.options.model === "haiku")) {
        assert.deepStrictEqual(session.sent, [], "a cancelled assignment is never sent");
      }
    }).pipe(Effect.provide(testLayer([gated], { catalog: [scout] })), Effect.scoped);
  });

  it.live("interrupts a turn that is still working and leaves the session for the next message", () => {
    const fake = makeFakeAdapter("claude", { turnDuration: Duration.seconds(30) });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { seen, waitFor } = yield* recordEvents;
      const { thread, lead } = yield* startWorkThread;

      yield* orchestrator.sendUserMessage(lead.id, "go");
      yield* waitFor((events) =>
        events.find(
          (event) => event.payload._tag === "AgentStateChanged" && event.payload.state === "running",
        ),
      );
      assert.deepStrictEqual(yield* orchestrator.stopThread(thread.id), { agents: 1, approvals: 0 });

      yield* waitFor((events) => idleOf(events, lead.id));
      assert.isTrue(
        seen.some(
          (event) => event.payload._tag === "TurnCompleted" && event.payload.stopReason === "interrupted",
        ),
      );
      assert.strictEqual((yield* orchestrator.agent(lead.id)).state, "idle");
    }).pipe(Effect.provide(testLayer([fake.adapter])), Effect.scoped);
  });
});
