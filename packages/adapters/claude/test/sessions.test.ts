import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "@effect/vitest";

import { promptText, toPastHistory } from "../src/sessions.ts";

const message = (uuid: string, type: SessionMessage["type"], body: unknown): SessionMessage => ({
  type,
  uuid,
  session_id: "s",
  message: body,
  parent_tool_use_id: null,
  parent_agent_id: null,
});

const user = (uuid: string, content: unknown) => message(uuid, "user", { role: "user", content });
const assistant = (uuid: string, content: unknown) =>
  message(uuid, "assistant", { id: `api-${uuid}`, model: "claude-opus-5-5", role: "assistant", content });

describe("Claude past sessions", () => {
  it("reads what the user typed, a slash command as typed, and skips what Claude Code wrote itself", () => {
    expect(promptText(user("1", "fix the build"))).toBe("fix the build");
    expect(
      promptText(user("2", "<command-name>/review</command-name><command-args> main </command-args>")),
    ).toBe("/review main");
    expect(promptText(user("3", "<local-command-stdout>done</local-command-stdout>"))).toBeUndefined();
    expect(promptText(user("4", [{ type: "image" }]))).toBe("(image)");
  });

  it("ignores malformed transcript entries without losing valid content or raw envelopes", () => {
    const malformedBodies = [
      user("null", null),
      user("scalar", 42),
      user("wrong-shape", { content: [{ type: "text", text: "nested" }] }),
      assistant("bad-body", null),
    ];
    const prompt = user("prompt", [
      null,
      "scalar",
      { type: "text", text: 42 },
      { type: "image" },
      { type: "text", text: "write the answer" },
    ]);
    const answer = assistant("answer", [
      null,
      "scalar",
      { type: "text", text: 42 },
      { type: "thinking", thinking: 42 },
      { type: "thinking", thinking: "" },
      { type: "text", text: "I will write it." },
      { type: "tool_use", id: "", name: "Write", input: { file_path: "/work/out.txt" } },
      { type: "tool_use", id: "bad", name: "", input: {} },
      { type: "tool_use", id: "write-1", name: "Write", input: { file_path: "/work/out.txt" } },
    ]);
    const result = user("result", [
      null,
      { type: "tool_result" },
      { type: "tool_result", tool_use_id: "", content: "bad" },
      { type: "tool_result", tool_use_id: "write-1", content: "written" },
    ]);
    const history = toPastHistory([prompt, ...malformedBodies, answer, result]);

    expect(history.turns).toHaveLength(1);
    expect(history.turns[0]?.prompt).toBe("write the answer");
    expect(history.turns[0]?.events.map((event) => event.payload)).toEqual([
      { _tag: "MessageCompleted", messageId: "api-answer:t0", text: "I will write it." },
      {
        _tag: "ToolCallStarted",
        callId: "write-1",
        toolName: "Write",
        input: { file_path: "/work/out.txt" },
      },
      { _tag: "ToolCallCompleted", callId: "write-1", output: "written", isError: false },
    ]);
    expect(history.turns[0]?.events.some((event) => event.payload._tag === "FileChanged")).toBe(false);
    expect(history.turns[0]?.events[0]?.raw).toBe(answer);
    expect(history.turns[0]?.events[2]?.raw).toBe(result);
  });

  it("splits a transcript into turns translated like a live session", () => {
    const history = toPastHistory([
      user("p1", "list the files"),
      assistant("a1", [{ type: "tool_use", id: "t1", name: "Glob", input: { pattern: "*" } }]),
      user("r1", [{ type: "tool_result", tool_use_id: "t1", content: "a.ts" }]),
      assistant("a2", [{ type: "text", text: "One file." }]),
      user("p2", [{ type: "text", text: "thanks" }]),
      assistant("a3", [{ type: "text", text: "Welcome." }]),
    ]);
    expect(history.model).toBe("claude-opus-5-5");
    expect(history.turns.map((turn) => turn.prompt)).toEqual(["list the files", "thanks"]);
    expect(history.turns[0]?.events.map((event) => event.payload._tag)).toEqual([
      "ToolCallStarted",
      "ToolCallCompleted",
      "MessageCompleted",
    ]);
    expect(history.turns[1]?.events.map((event) => event.payload)).toEqual([
      { _tag: "MessageCompleted", messageId: "api-a3:t0", text: "Welcome." },
    ]);
  });
});
