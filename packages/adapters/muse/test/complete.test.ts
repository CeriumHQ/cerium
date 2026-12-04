import { describe, expect, it } from "@effect/vitest";

import { completionArgs, parseCompletionOutput } from "../src/complete.ts";

describe("completionArgs", () => {
  it("runs muse exec without tools, reminders, foreign context or session logs", () => {
    const args = completionArgs(
      { cwd: "/tmp/empty", model: "muse-spark-1.3-contributor", instructions: 'Reply with "ok".' },
      "/tmp/prompt.txt",
    );
    expect(args).toEqual([
      "exec",
      "--model",
      "muse-spark-1.3-contributor",
      "--reasoning-effort",
      "minimal",
      "--workspace",
      "/tmp/empty",
      "--json",
      "--preset",
      "empty",
      "--no-session-log",
      "--disable-reminders",
      "--no-foreign-personal-context",
      "--disable-web-tools",
      "--disable-request-user-input",
      "--disable-write",
      "--disable-shell",
      "--max-model-steps",
      "1",
      "-c",
      'run.subagent_delegation_mode="off"',
      "-c",
      'run.workflow_trigger_mode="off"',
      "-c",
      "agents.execution_capacity=1",
      "-c",
      'run.developer_prompt="Reply with \\"ok\\"."',
      "--prompt-file",
      "/tmp/prompt.txt",
    ]);
  });

  it("drops model and reasoning-effort when running against the offline echo provider", () => {
    const args = completionArgs(
      { cwd: "/tmp/empty", model: "ignored", instructions: "hi" },
      "/tmp/prompt.txt",
      { provider: "echo" },
    );
    expect(args.slice(0, 3)).toEqual(["exec", "--provider", "echo"]);
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--reasoning-effort");
  });
});

describe("parseCompletionOutput", () => {
  it("reads the completed text and uncached/cached token totals from JSONL", () => {
    const stdout = [
      "not json noise",
      JSON.stringify({
        payload_type: "run.usage",
        payload: {
          kind: "run_usage",
          models: [
            {
              model: "muse-spark-1.3-contributor",
              input_tokens: 20_000,
              cached_tokens: 15_000,
              output_tokens: 42,
            },
          ],
        },
      }),
      JSON.stringify({
        payload_type: "run.terminal.completed",
        payload: { kind: "run_terminal", terminal: "completed", text: '"Run the tests."', reason: null },
      }),
    ].join("\n");

    expect(parseCompletionOutput(stdout)).toEqual({
      text: '"Run the tests."',
      usage: { inputTokens: 5_000, cachedInputTokens: 15_000, outputTokens: 42 },
    });
  });

  it("captures the failure reason when the run terminates unsuccessfully", () => {
    const stdout = JSON.stringify({
      payload_type: "run.terminal.failed",
      payload: { kind: "run_terminal", terminal: "failed", text: "", reason: "model not found" },
    });

    expect(parseCompletionOutput(stdout)).toEqual({ error: "model not found" });
  });
});
