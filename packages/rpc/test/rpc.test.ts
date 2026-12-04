import {
  LiveEventDelivery,
  LiveUiEvent,
  type AgentEvent,
  type AgentId,
  type EventId,
  type ThreadId,
} from "@cerium/protocol";
import { assert, describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  MachineRpcs,
  PER_FILE_TURN_REVERT_RPC_VERSION,
  RPC_VERSION,
  UiEvent,
  byteRange,
} from "../src/index.ts";

describe("RevertTurnFiles", () => {
  it("accepts the legacy payload and optional paths, rejecting empty path strings", () => {
    const request = MachineRpcs.requests.get("RevertTurnFiles");
    if (request?._tag !== "RevertTurnFiles") throw new Error("Missing RevertTurnFiles RPC");
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(request.payloadSchema));
    const legacy = { agentId: "agt_1", turnId: "t1", direction: "undone" } as const;
    const decoded = decode(legacy);
    assert.strictEqual(String(decoded.agentId), legacy.agentId);
    assert.strictEqual(decoded.turnId, legacy.turnId);
    assert.strictEqual(decoded.direction, legacy.direction);
    assert.notProperty(decoded, "paths");
    assert.deepStrictEqual(decode({ ...legacy, paths: ["src/a.ts"] }).paths, ["src/a.ts"]);
    assert.throws(() => decode({ ...legacy, paths: [""] }));
    assert.isAtLeast(RPC_VERSION, PER_FILE_TURN_REVERT_RPC_VERSION);
  });
});

describe("UiEvent", () => {
  it("leaves out the provider's original message, even when it isn't strict JSON", () => {
    const event: AgentEvent = {
      id: "agt_1:0" as EventId,
      threadId: "thr_1" as ThreadId,
      agentId: "agt_1" as AgentId,
      sequence: 0,
      at: 1,
      payload: { _tag: "AgentStateChanged", state: "running" },
      raw: { toolName: "Edit", suggestions: undefined },
    };
    const encoded = Schema.encodeUnknownSync(Schema.toCodecJson(UiEvent))(event);
    assert.notProperty(encoded, "raw");
    assert.deepStrictEqual((encoded as { payload: unknown }).payload, event.payload);
  });
});

describe("live deliveries", () => {
  const delta = {
    id: "agt_1:0" as EventId,
    threadId: "thr_1" as ThreadId,
    agentId: "agt_1" as AgentId,
    sequence: 0,
    at: 1,
    payload: { _tag: "MessageDelta", messageId: "m", text: "Hello", offset: 0 },
  } as const satisfies AgentEvent;

  it("keeps the legacy event shape and skips unknown events in the new envelope", () => {
    const legacy = Schema.toCodecJson(LiveUiEvent);
    const delivery = Schema.toCodecJson(LiveEventDelivery);
    const wire = Schema.encodeSync(legacy)(delta);
    const subscribed = { _tag: "Subscribed" } as const;
    assert.deepStrictEqual(wire, delta);
    assert.deepStrictEqual(Schema.decodeSync(legacy)(wire), delta);
    assert.deepStrictEqual(Schema.encodeSync(delivery)(subscribed), subscribed);
    assert.deepStrictEqual(Schema.decodeSync(delivery)({ _tag: "Event", event: wire }), {
      _tag: "Event",
      event: delta,
    });
    assert.deepStrictEqual(
      Schema.decodeSync(delivery)({
        _tag: "Event",
        event: { ...delta, payload: { _tag: "NewEvent" } },
      }),
      { _tag: "Event", event: undefined },
    );
  });
});

describe("byteRange", () => {
  it("is the whole file without a header, or with one it can't read or several ranges", () => {
    expect(byteRange(undefined, 100)).toEqual({ _tag: "Whole" });
    expect(byteRange("items=0-1", 100)).toEqual({ _tag: "Whole" });
    expect(byteRange("bytes=0-1,5-6", 100)).toEqual({ _tag: "Whole" });
    expect(byteRange("bytes=-", 100)).toEqual({ _tag: "Whole" });
  });

  it("reads a start, an end, an open end and a suffix", () => {
    expect(byteRange("bytes=0-", 100)).toEqual({ _tag: "Part", start: 0, end: 99 });
    expect(byteRange("bytes=10-19", 100)).toEqual({ _tag: "Part", start: 10, end: 19 });
    expect(byteRange("bytes=90-500", 100)).toEqual({ _tag: "Part", start: 90, end: 99 });
    expect(byteRange("bytes=-30", 100)).toEqual({ _tag: "Part", start: 70, end: 99 });
    expect(byteRange("bytes=-300", 100)).toEqual({ _tag: "Part", start: 0, end: 99 });
  });

  it("can't serve a range past the end", () => {
    expect(byteRange("bytes=100-", 100)).toEqual({ _tag: "Unsatisfiable" });
    expect(byteRange("bytes=-0", 100)).toEqual({ _tag: "Unsatisfiable" });
    expect(byteRange("bytes=-1", 0)).toEqual({ _tag: "Unsatisfiable" });
    expect(byteRange("bytes=-300", 0)).toEqual({ _tag: "Unsatisfiable" });
  });
});
