import { OrchestratorError } from "@cerium/orchestrator";
import {
  CheckoutInfo,
  SourceControlCommand,
  SourceControlResult,
  SourceControlSnapshot,
  WorkspaceChoice,
  type AgentId,
} from "@cerium/protocol";
import { Context, Effect, Schema } from "effect";
import { Tool } from "effect/ai";

import { annotateTool } from "./shared.ts";

export class SourceControlHost extends Context.Service<
  SourceControlHost,
  {
    readonly run: (
      agentId: AgentId,
      command: SourceControlCommand,
    ) => Effect.Effect<SourceControlResult, OrchestratorError>;
  }
>()("cerium/bus/SourceControlHost") {}

export const WorkspaceStatus = annotateTool(
  Tool.make("workspace_status", {
    description:
      "Inspect this thread's checkout: branch, HEAD, base, staged/unstaged/conflicted counts, ahead/behind, related threads, linked PRs/issues, and next action.",
    success: Schema.Struct({
      snapshot: SourceControlSnapshot,
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "Workspace status", readOnly: true },
);

export const ListWorkspaces = annotateTool(
  Tool.make("list_workspaces", {
    description: "List this repository's Git checkouts/worktrees and the threads using each one.",
    success: Schema.Struct({
      checkouts: Schema.Array(CheckoutInfo),
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "List workspaces", readOnly: true },
);

export const ReviewChanges = annotateTool(
  Tool.make("review_changes", {
    description:
      "Read a unified diff for this checkout and its reviewed HEAD revision. Large diffs are truncated.",
    parameters: Schema.Struct({
      scope: Schema.optionalKey(Schema.Literals(["uncommitted", "branch", "turn", "thread"])).annotate({
        description:
          "Diff scope: uncommitted (default, tracked working-tree changes vs HEAD), branch (HEAD vs base), turn (latest completed turn), or thread (all recorded turns).",
      }),
    }),
    success: Schema.Struct({
      diff: Schema.String,
      revision: Schema.String,
      truncated: Schema.optionalKey(Schema.Boolean),
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "Review changes", readOnly: true },
);

export const MoveToWorkspace = annotateTool(
  Tool.make("move_to_workspace", {
    description:
      "Move this thread to a new or existing checkout. End your turn after calling: the move runs once the turn finishes. Uncommitted edits stay in the source checkout; transcript history is kept.",
    parameters: Schema.Struct({
      workspace: WorkspaceChoice.annotate({
        description:
          "Destination checkout: set path to reuse an existing checkout, or baseRef/branch/existingBranch/sourceThreadId/pullRequestUrl to create one.",
      }),
    }),
    success: Schema.Struct({
      queued: Schema.Boolean,
      branch: Schema.optionalKey(Schema.String),
      root: Schema.optionalKey(Schema.String),
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "Move to workspace", readOnly: false, destructive: false, idempotent: false },
);

export const WorkspaceLink = annotateTool(
  Tool.make("workspace_link", {
    description:
      "Link or unlink a GitHub PR or issue on this thread, or watch/unwatch an open PR for checks, reviews, and conflicts. Watching also links the PR and delivers updates later (end your turn; never merges).",
    parameters: Schema.Struct({
      action: Schema.Literals(["link", "unlink", "watch", "unwatch"]).annotate({
        description:
          "link: attach PR or issue URL; unlink: remove it from this thread; watch: link and monitor an open PR; unwatch: stop monitoring while keeping the link.",
      }),
      url: Schema.NonEmptyString.annotate({
        description: "Full GitHub pull request or issue URL in this checkout's repository.",
      }),
    }),
    success: Schema.Struct({
      url: Schema.String,
      kind: Schema.Literals(["pull", "issue"]),
      state: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      watching: Schema.optionalKey(Schema.Boolean),
      checks: Schema.optionalKey(Schema.String),
      review: Schema.optionalKey(Schema.String),
      note: Schema.String,
    }),
    failure: OrchestratorError,
  }),
  { title: "Manage GitHub link", readOnly: false, destructive: false, idempotent: true, openWorld: true },
);

const ISSUE_URL = /^\/[^/]+\/[^/]+\/issues\/\d+\/?$/;

/** Detects whether a GitHub URL points to an issue or a pull request. */
export const githubLinkKind = (url: string): "pull" | "issue" => {
  try {
    return ISSUE_URL.test(new URL(url).pathname) ? "issue" : "pull";
  } catch {
    return "pull";
  }
};
