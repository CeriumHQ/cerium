import { HarnessFailure, type CompletionRequest, type CompletionUsage } from "@cerium/harness";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * The flags that keep `muse exec` to one plain answer: an empty tool preset, no reminder agents
 * (which would otherwise treat a short answer as an unfinished coding task), no web tools, writes,
 * shell or foreign personal rules/skills, nothing saved on disk, one model step, and the lowest
 * reasoning effort. The prompt travels in a temporary file so long prompts never hit command-line
 * limits or look like flags.
 */
export const completionArgs = (
  request: Pick<CompletionRequest, "cwd" | "model" | "instructions">,
  promptFile: string,
  options: { readonly provider?: "echo" } = {},
): ReadonlyArray<string> => [
  "exec",
  ...(options.provider
    ? ["--provider", options.provider]
    : ["--model", request.model, "--reasoning-effort", "minimal"]),
  "--workspace",
  request.cwd,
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
  `run.developer_prompt=${JSON.stringify(request.instructions)}`,
  "--prompt-file",
  promptFile,
];

export interface ParsedCompletion {
  readonly text?: string;
  readonly error?: string;
  readonly usage?: CompletionUsage;
}

interface ExecUsageModel {
  readonly input_tokens?: unknown;
  readonly cached_tokens?: unknown;
  readonly output_tokens?: unknown;
}

const nonNegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** Reads the final answer, error reason and token totals from `muse exec --json` JSONL lines. */
export const parseCompletionOutput = (stdout: string): ParsedCompletion => {
  let text: string | undefined;
  let error: string | undefined;
  let usage: CompletionUsage | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let frame: { readonly payload_type?: unknown; readonly payload?: Record<string, unknown> };
    try {
      frame = JSON.parse(trimmed) as {
        readonly payload_type?: unknown;
        readonly payload?: Record<string, unknown>;
      };
    } catch {
      continue;
    }
    const payload = frame.payload;
    if (payload === undefined || typeof payload !== "object") continue;

    if (frame.payload_type === "run.usage" && Array.isArray(payload["models"])) {
      const models = payload["models"] as ReadonlyArray<ExecUsageModel>;
      if (models.length > 0) {
        let inputTokens = 0;
        let cachedInputTokens = 0;
        let outputTokens = 0;
        for (const row of models) {
          const cached = nonNegative(row.cached_tokens);
          inputTokens += Math.max(0, nonNegative(row.input_tokens) - cached);
          cachedInputTokens += cached;
          outputTokens += nonNegative(row.output_tokens);
        }
        usage = { inputTokens, outputTokens, cachedInputTokens };
      }
      continue;
    }

    if (payload["kind"] === "run_terminal") {
      if (payload["terminal"] === "completed" && typeof payload["text"] === "string") {
        text = payload["text"];
      } else {
        const reason = typeof payload["reason"] === "string" ? payload["reason"].trim() : "";
        const terminal = typeof payload["terminal"] === "string" ? payload["terminal"] : "failed";
        error = reason || `Muse Code ended with ${terminal}`;
      }
    }
  }

  return {
    ...(text !== undefined ? { text } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
};

const firstLine = (text: string): string | undefined =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");

/**
 * Runs one headless `muse exec` completion with no tools, no reminders and no saved session log.
 */
export const completeWithMuse = Effect.fn("MuseAdapter.complete")(function* (
  executablePath: string,
  request: CompletionRequest,
  options: { readonly provider?: "echo" } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fail = (message: string) => (cause: unknown) =>
    new HarnessFailure({ provider: "muse", message, cause });

  const promptFile = yield* fs
    .makeTempFileScoped({ prefix: "cerium-muse-prompt-" })
    .pipe(Effect.mapError(fail("Could not prepare a Muse prompt file")));
  yield* fs
    .writeFileString(promptFile, request.prompt)
    .pipe(Effect.mapError(fail("Could not write the Muse prompt")));

  const child = yield* spawner
    .spawn(
      ChildProcess.make(executablePath, completionArgs(request, promptFile, options), {
        cwd: request.cwd,
      }),
    )
    .pipe(Effect.mapError(fail("Could not start `muse exec`")));

  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError(fail("Muse Code could not finish the completion")));

  const parsed = parseCompletionOutput(stdout);
  if (parsed.usage !== undefined) request.onUsage?.(parsed.usage);
  if (exitCode === 0 && parsed.text !== undefined && parsed.text.trim() !== "") return parsed.text;

  const detail = parsed.error ?? firstLine(stderr);
  return yield* new HarnessFailure({
    provider: "muse",
    message: detail
      ? `Muse Code couldn't answer: ${detail}`
      : `Muse Code ended without an answer (exit code ${exitCode})`,
    cause: { exitCode, parsed, stderr },
  });
}, Effect.scoped);
