import { OrchestratorError } from "@cerium/orchestrator";
import type { AgentId } from "@cerium/protocol";
import { Context, Effect, Layer, Schema } from "effect";
import { Tool } from "effect/ai";

import { annotateTool } from "./shared.ts";

// `push`: git push through Cerium, so the user follows the push and its CI checks in the thread
// instead of on GitHub. The backend runs it (apps/backend/src/pushes.ts); the bus only carries it.

export const PushRequest = Schema.Struct({
  expectedHead: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "Refuse if HEAD moved since this reviewed commit SHA (from workspace_status).",
  }),
  followCi: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Follow this pushed commit's CI checks (default false). For PR monitoring, use workspace_link (action: 'watch').",
  }),
  remote: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "Remote name (defaults to upstream remote, else origin).",
  }),
  branch: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "Local branch to push to the same name on remote (defaults to current branch).",
  }),
});
export type PushRequest = typeof PushRequest.Type;

export const PushAnswer = Schema.Struct({
  /**
   * `pushed`, `rejected` (the remote moved: rebase and push again), `failed` (the pre-push checks or
   * git), `checking` (the checks still run: the outcome arrives as a message), or `denied`.
   */
  status: Schema.Literals(["pushed", "rejected", "failed", "checking", "denied"]),
  pushId: Schema.optionalKey(Schema.String),
  note: Schema.String,
});
export type PushAnswer = typeof PushAnswer.Type;

export const Push = annotateTool(
  Tool.make("push", {
    description:
      "Push commits via git (pre-push hooks always run; no force pushes) and show progress in the thread. Returns promptly with pushId; the outcome arrives as a message. Inspect workspace_status first and pass expectedHead to bind the push to your reviewed revision.",
    parameters: PushRequest,
    success: PushAnswer,
    failure: OrchestratorError,
  }),
  { title: "Push commits", readOnly: false, destructive: false, idempotent: false, openWorld: true },
);

/** What runs an agent's push: the backend, with git and GitHub behind it. */
export class PushHost extends Context.Service<
  PushHost,
  {
    readonly push: (agentId: AgentId, request: PushRequest) => Effect.Effect<PushAnswer, OrchestratorError>;
  }
>()("cerium/bus/PushHost") {
  /** For a bus with no backend behind it, such as in tests. */
  static readonly unavailable = Layer.succeed(
    PushHost,
    PushHost.of({
      push: () =>
        Effect.fail(
          new OrchestratorError({ reason: "unavailable", message: "Pushing isn't available here." }),
        ),
    }),
  );
}
