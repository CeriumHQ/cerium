import type { CanUseTool, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AccessMode } from "@cerium/protocol";
import { assert, describe, expect, it } from "@effect/vitest";

import { lastKept } from "../src/fork.ts";
import { toSdkOptions } from "../src/session.ts";
import { sideQuestionOptions } from "../src/sideQuestion.ts";

const canUseTool: CanUseTool = async (_toolName, input) => ({ behavior: "allow", updatedInput: input });
const optionsFor = (access: AccessMode) =>
  toSdkOptions(
    "claude",
    { cwd: ".", model: "opus", access, mcpServers: {}, includeUserMcpServers: false },
    canUseTool,
  );

describe("access modes", () => {
  it("limits readOnly to reading tools", () => {
    expect(optionsFor("readOnly")).toMatchObject({ permissionMode: "default", tools: expect.any(Array) });
    expect(optionsFor("ask").tools).toBeUndefined();
  });

  it("uses Claude Code's own permission modes", () => {
    expect(optionsFor("ask").permissionMode).toBe("default");
    expect(optionsFor("acceptEdits").permissionMode).toBe("acceptEdits");
    expect(optionsFor("auto").permissionMode).toBe("auto");
  });

  it("bypasses permissions only in fullAccess, with the SDK's explicit opt-in", () => {
    expect(optionsFor("fullAccess")).toMatchObject({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    });
    // Nothing is asked under bypass, so no approval callback is passed.
    expect(optionsFor("fullAccess").canUseTool).toBeUndefined();
    for (const access of ["readOnly", "ask", "acceptEdits", "auto"] as const) {
      expect(optionsFor(access).allowDangerouslySkipPermissions).toBeUndefined();
      expect(optionsFor(access).canUseTool).toBe(canUseTool);
    }
  });

  it("withholds Claude Code's own question tool in every mode", () => {
    for (const access of ["readOnly", "ask", "acceptEdits", "auto", "fullAccess"] as const) {
      expect(optionsFor(access).disallowedTools).toContain("AskUserQuestion");
    }
  });
});

describe("speed", () => {
  const withSpeed = (speed: "standard" | "fast" | undefined) =>
    toSdkOptions(
      "claude",
      {
        cwd: ".",
        model: "opus",
        ...(speed ? { speed } : {}),
        access: "auto",
        mcpServers: {},
        includeUserMcpServers: false,
      },
      canUseTool,
    );

  it("opts the session in to fast mode only when it runs fast", () => {
    expect(withSpeed("fast").settings).toEqual({ fastMode: true });
    expect(withSpeed("standard").settings).toBeUndefined();
    expect(withSpeed(undefined).settings).toBeUndefined();
  });
});

const message = (uuid: string, type: SessionMessage["type"], content: unknown): SessionMessage => ({
  type,
  uuid,
  session_id: "s",
  message: { role: type, content },
  parent_tool_use_id: null,
  parent_agent_id: null,
});

const transcript: ReadonlyArray<SessionMessage> = [
  message("p1", "user", "one"),
  message("a1", "assistant", [{ type: "tool_use", id: "t1" }]),
  message("r1", "user", [{ type: "tool_result", tool_use_id: "t1" }]),
  message("a2", "assistant", [{ type: "text", text: "first" }]),
  message("p2", "user", [{ type: "text", text: "two" }]),
  message("i2", "user", [{ type: "text", text: "[Request interrupted by user]" }]),
  message("p3", "user", [{ type: "image" }, { type: "text", text: "three" }]),
  message("a3", "assistant", [{ type: "text", text: "third" }]),
];

describe("Claude fork points", () => {
  it("keeps what came before the turn Cerium's id names", () => {
    expect(lastKept(transcript, { id: "p3", index: 0 })).toBe("i2");
  });

  it("finds the turn by its place among the prompts when its id is gone", () => {
    // Tool results and the interruption marker aren't turns.
    expect(lastKept(transcript, { id: "remapped", index: 1 })).toBe("a2");
    expect(lastKept(transcript, { index: 2 })).toBe("i2");
  });

  it("finds nothing to keep before the first turn, or past the last", () => {
    expect(lastKept(transcript, { index: 0 })).toBeUndefined();
    expect(lastKept(transcript, { index: 3 })).toBeUndefined();
  });
});

describe("sideQuestionOptions", () => {
  const options = sideQuestionOptions(
    "claude",
    {
      model: "opus",
      cwd: "C:/work",
      sessionId: "session-1",
      instructions: "Answer briefly.",
      prompt: "Why?",
    },
    new AbortController(),
  );

  it("answers in a fork of the session that is never saved", () => {
    assert.strictEqual(options.resume, "session-1");
    assert.isTrue(options.forkSession);
    assert.isFalse(options.persistSession);
  });

  it("can only read, and refuses rather than asks for anything else", () => {
    assert.deepStrictEqual(options.tools, ["Read", "Glob", "Grep"]);
    assert.deepStrictEqual(options.allowedTools, ["Read", "Glob", "Grep"]);
    assert.strictEqual(options.permissionMode, "dontAsk");
    assert.deepStrictEqual(options.mcpServers, {});
    assert.isTrue(options.strictMcpConfig);
  });
});
