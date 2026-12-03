import { MAX_RUN_LINES, OrchestratorError } from "@cerium/orchestrator";
import { ScriptKind } from "@cerium/rpc";
import { Schema } from "effect";
import { Tool } from "effect/ai";

import { annotateTool } from "./shared.ts";

// `project_run`: the project's own commands, run in the thread's terminal where the user watches them.
// The orchestrator runs it (`Orchestrator.projectRun`); the bus only carries it.

export const ProjectRunRequest = Schema.Struct({
  action: Schema.Literals(["start", "stop", "restart", "status"]).annotate({
    description:
      "start (run if not running), restart (stop and start), stop, or status (current state and output).",
  }),
  script: Schema.optionalKey(ScriptKind).annotate({
    description: "Script to target: run (default, dev server/app) or setup.",
  }),
  lines: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_RUN_LINES })),
  ).annotate({ description: `Trailing output lines to return (default 40, max ${MAX_RUN_LINES}).` }),
});
export type ProjectRunRequest = typeof ProjectRunRequest.Type;

export const ProjectRunAnswer = Schema.Struct({
  script: ScriptKind,
  command: Schema.optionalKey(Schema.String).annotate({ description: "The configured command." }),
  state: Schema.Literals(["running", "exited", "stopped", "denied"]).annotate({
    description: "running, exited (see exitCode), stopped, or denied (user refused).",
  }),
  exitCode: Schema.optionalKey(Schema.Int),
  url: Schema.optionalKey(Schema.String).annotate({
    description: "First local URL printed by the process.",
  }),
  output: Schema.String.annotate({ description: "Trailing output lines as plain text." }),
  note: Schema.String,
});
export type ProjectRunAnswer = typeof ProjectRunAnswer.Type;

export const ProjectRun = annotateTool(
  Tool.make("project_run", {
    description:
      "Start, stop, restart, or inspect the project's configured `run` or `setup` script (Settings → Git & GitHub) in this thread's visible terminal. Prefer this over starting a dev server in a shell; start waits up to 15s for a local URL or exit. Open the returned URL with browser_open. Runs only user-confirmed commands.",
    parameters: ProjectRunRequest,
    success: ProjectRunAnswer,
    failure: OrchestratorError,
  }),
  { title: "Run project script", readOnly: false, destructive: false, idempotent: false, openWorld: true },
);
