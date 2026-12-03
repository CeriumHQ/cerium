import type { AgentEvent } from "@cerium/protocol";
import type { PushRecord, ReviewRecord } from "@cerium/rpc";
import { describe, expect, it } from "@effect/vitest";

import { lastFailure, openRequest, outcomeOf, workingOn } from "../src/features/threads/digest.ts";

const event = (agentId: string, at: number, payload: Record<string, unknown>) =>
  ({ id: `${agentId}:${at}`, threadId: "t", agentId, sequence: at, at, payload }) as unknown as AgentEvent;

describe("openRequest", () => {
  it("names the newest request still open, and lets a tool request be answered from the card", () => {
    const events = [
      event("a", 1, {
        _tag: "PermissionRequested",
        requestId: "p1",
        toolName: "Bash",
        summary: "Run tests",
        input: {},
      }),
      event("a", 2, { _tag: "PermissionResolved", requestId: "p1", decision: "allow", scope: "once" }),
      event("a", 3, {
        _tag: "PermissionRequested",
        requestId: "p2",
        toolName: "push",
        summary: "Push the branch",
        input: {},
      }),
    ];
    expect(openRequest(events)).toEqual({
      text: "Push the branch",
      permission: { agentId: "a", requestId: "p2" },
    });
    expect(openRequest(events.slice(0, 2))).toBeUndefined();
  });

  it("names a question by its first question", () => {
    const asked = event("a", 1, {
      _tag: "QuestionAsked",
      requestId: "q1",
      questions: [{ question: "Which branch?", options: [], multiSelect: false, allowOther: true }],
    });
    expect(openRequest([asked])).toEqual({ text: "Which branch?" });
  });
});

describe("workingOn", () => {
  it("reads the lead's step in progress and when its turn began", () => {
    const events = [
      event("lead", 10, { _tag: "TurnInput", items: [] }),
      event("lead", 11, {
        _tag: "TodosUpdated",
        items: [
          { text: "Read", status: "completed" },
          { text: "Wire retries", status: "inProgress" },
        ],
      }),
      event("child", 12, { _tag: "TurnInput", items: [] }),
    ];
    expect(workingOn(events, "lead")).toEqual({ step: "Wire retries", since: 10 });
  });
});

describe("lastFailure", () => {
  it("says what the last failure said", () => {
    const failed = event("a", 1, {
      _tag: "AgentError",
      kind: "crash",
      message: "it crashed",
      retryable: false,
    });
    expect(lastFailure([failed])).toBe("it crashed");
  });
});

describe("outcomeOf", () => {
  const files = event("lead", 5, {
    _tag: "TurnFilesChanged",
    turnId: "t1",
    before: "a",
    after: "b",
    files: [
      { path: "a.ts", change: "modified", added: 40, removed: 10, via: "edit" },
      { path: "b.ts", change: "modified", added: 25, removed: 20, via: "edit" },
    ],
  });

  it("sums the changes and adds the review's open findings and the last push's CI", () => {
    const review = {
      state: "done",
      findings: [{ state: "open" }, { state: "dismissed" }],
    } as unknown as ReviewRecord;
    const push = { ci: { state: "failed" } } as unknown as PushRecord;
    expect(outcomeOf([files], "lead", 0, [review], [push])).toEqual({
      kind: "finished",
      added: 65,
      removed: 30,
      files: 2,
      findings: 1,
      ci: "failed",
    });
  });

  it("has nothing to say of a thread that changed nothing", () => {
    expect(outcomeOf([], "lead", 0, [], [])).toBeUndefined();
  });
});
