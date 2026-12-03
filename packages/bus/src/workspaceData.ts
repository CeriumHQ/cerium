import { OrchestratorError } from "@cerium/orchestrator";
import { ThreadId, ThreadMode } from "@cerium/protocol";
import { Context, Effect, Schema } from "effect";
import { Tool } from "effect/ai";

import { annotateTool } from "./shared.ts";

export const WorkspaceProjectSummary = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  missing: Schema.optionalKey(Schema.Boolean),
  branch: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
});
export type WorkspaceProjectSummary = typeof WorkspaceProjectSummary.Type;

export const WorkspacePullRequest = Schema.Struct({
  project: Schema.String,
  projectPath: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  draft: Schema.Boolean,
  url: Schema.String,
  author: Schema.optionalKey(Schema.String),
  head: Schema.String,
  base: Schema.String,
  updatedAt: Schema.Finite,
  comments: Schema.Int,
  labels: Schema.Array(Schema.String),
  reviewDecision: Schema.optionalKey(Schema.String),
  checks: Schema.optionalKey(Schema.String),
  mergeable: Schema.String,
});
export type WorkspacePullRequest = typeof WorkspacePullRequest.Type;

export const WorkspaceIssue = Schema.Struct({
  project: Schema.String,
  projectPath: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  url: Schema.String,
  author: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Finite,
  comments: Schema.Int,
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(Schema.String),
  milestone: Schema.optionalKey(Schema.String),
});
export type WorkspaceIssue = typeof WorkspaceIssue.Type;

export const WorkspaceQueryError = Schema.Struct({
  project: Schema.String,
  message: Schema.String,
});

export const ThreadMessageExcerpt = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  at: Schema.Finite,
});

export const ReadThreadResult = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  mode: ThreadMode,
  folder: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Finite,
  archived: Schema.Boolean,
  totalMessages: Schema.Int,
  messages: Schema.Array(ThreadMessageExcerpt),
});
export type ReadThreadResult = typeof ReadThreadResult.Type;

export const ListPullRequestsParams = Schema.Struct({
  project: Schema.optionalKey(Schema.String).annotate({
    description: "Project name or folder path; omit to query all saved GitHub projects.",
  }),
  state: Schema.optionalKey(Schema.Literals(["open", "closed", "merged", "all"])).annotate({
    description: "Filter by PR state (default open).",
  }),
  createdByMe: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only PRs authored by the current GitHub user.",
  }),
  reviewRequested: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only PRs requesting review from the current GitHub user.",
  }),
  assignedToMe: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only PRs assigned to the current GitHub user.",
  }),
  search: Schema.optionalKey(Schema.String).annotate({
    description: "GitHub search words narrowing titles, bodies, or branches.",
  }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))).annotate({
    description: "Max pull requests to return (default 20, max 50).",
  }),
});
export type ListPullRequestsParams = typeof ListPullRequestsParams.Type;

export const ListIssuesParams = Schema.Struct({
  project: Schema.optionalKey(Schema.String).annotate({
    description: "Project name or folder path; omit to query all saved GitHub projects.",
  }),
  state: Schema.optionalKey(Schema.Literals(["open", "closed", "all"])).annotate({
    description: "Filter by issue state (default open).",
  }),
  assignedToMe: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only issues assigned to the current GitHub user.",
  }),
  createdByMe: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only issues authored by the current GitHub user.",
  }),
  mentioningMe: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Only issues mentioning the current GitHub user.",
  }),
  labels: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: "Filter by GitHub label names.",
  }),
  search: Schema.optionalKey(Schema.String).annotate({
    description: "GitHub search words narrowing titles, bodies, or comments.",
  }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))).annotate({
    description: "Max issues to return (default 20, max 50).",
  }),
});
export type ListIssuesParams = typeof ListIssuesParams.Type;

export const ReadThreadParams = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The threadId from list_threads." }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))).annotate({
    description: "Max recent user/assistant messages to return (default 12, max 30).",
  }),
});
export type ReadThreadParams = typeof ReadThreadParams.Type;

/** Backend implementation that supplies workspace-wide projects, threads, PRs, and issues to the bus. */
export class WorkspaceDataHost extends Context.Service<
  WorkspaceDataHost,
  {
    readonly listProjects: () => Effect.Effect<ReadonlyArray<WorkspaceProjectSummary>, OrchestratorError>;
    readonly listPullRequests: (params: ListPullRequestsParams) => Effect.Effect<
      {
        readonly pullRequests: ReadonlyArray<WorkspacePullRequest>;
        readonly errors?: ReadonlyArray<typeof WorkspaceQueryError.Type>;
      },
      OrchestratorError
    >;
    readonly listIssues: (params: ListIssuesParams) => Effect.Effect<
      {
        readonly issues: ReadonlyArray<WorkspaceIssue>;
        readonly errors?: ReadonlyArray<typeof WorkspaceQueryError.Type>;
      },
      OrchestratorError
    >;
    readonly readThread: (params: ReadThreadParams) => Effect.Effect<ReadThreadResult, OrchestratorError>;
  }
>()("cerium/bus/WorkspaceDataHost") {}

export const ListProjects = annotateTool(
  Tool.make("list_projects", {
    description:
      "List the user's saved projects on this machine with name, path, current git branch, and GitHub repository.",
    success: Schema.Struct({ projects: Schema.Array(WorkspaceProjectSummary) }),
    failure: OrchestratorError,
  }),
  { title: "List projects", readOnly: true },
);

export const ListPullRequests = annotateTool(
  Tool.make("list_pull_requests", {
    description:
      "List GitHub pull requests for a saved project or across all saved projects, with state, author, checks, review status, and URL.",
    parameters: ListPullRequestsParams,
    success: Schema.Struct({
      pullRequests: Schema.Array(WorkspacePullRequest),
      errors: Schema.optionalKey(Schema.Array(WorkspaceQueryError)),
    }),
    failure: OrchestratorError,
  }),
  { title: "List pull requests", readOnly: true, openWorld: true },
);

export const ListIssues = annotateTool(
  Tool.make("list_issues", {
    description:
      "List GitHub issues for a saved project or across all saved projects, with state, labels, assignees, author, and URL.",
    parameters: ListIssuesParams,
    success: Schema.Struct({
      issues: Schema.Array(WorkspaceIssue),
      errors: Schema.optionalKey(Schema.Array(WorkspaceQueryError)),
    }),
    failure: OrchestratorError,
  }),
  { title: "List issues", readOnly: true, openWorld: true },
);

export const ReadThread = annotateTool(
  Tool.make("read_thread", {
    description:
      "Read recent user and assistant messages from one of the user's threads (work or chat) by threadId.",
    parameters: ReadThreadParams,
    success: ReadThreadResult,
    failure: OrchestratorError,
  }),
  { title: "Read thread", readOnly: true },
);
