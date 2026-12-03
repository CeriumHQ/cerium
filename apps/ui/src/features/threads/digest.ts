import type { AgentEvent } from "@cerium/protocol";
import type { PushRecord, ReviewRecord } from "@cerium/rpc";

import { runStats } from "./runs.ts";

// What an inbox card says of its thread under its title, by where the thread stands: the request it
// waits on, the step it's on and for how long, or what it left behind.

/** A request an agent waits on the user for. */
export interface CardRequest {
  readonly text: string;
  /** A tool the agent asks to run, which the card can allow or deny without opening the thread. */
  readonly permission?: { readonly agentId: string; readonly requestId: string };
}

/** How a thread's last push's CI ended or stands. */
export type CardCi = "running" | "passed" | "failed";

export type CardDigest =
  | ({ readonly kind: "asks" } & CardRequest)
  | { readonly kind: "failed"; readonly text: string }
  | { readonly kind: "working"; readonly step?: string; readonly since?: number }
  | {
      readonly kind: "finished";
      readonly added: number;
      readonly removed: number;
      readonly files: number;
      /** The latest review's findings still open; absent without a finished review. */
      readonly findings?: number;
      readonly ci?: CardCi;
    };

/** The request the thread's agents made of the user most recently that's still open. */
export const openRequest = (events: ReadonlyArray<AgentEvent>): CardRequest | undefined => {
  const open = new Map<string, CardRequest>();
  for (const { agentId, payload } of events) {
    switch (payload._tag) {
      case "PermissionRequested":
        open.set(payload.requestId, {
          text: payload.summary.trim() || payload.toolName,
          permission: { agentId, requestId: payload.requestId },
        });
        break;
      case "QuestionAsked":
        open.set(payload.requestId, { text: payload.questions[0].question });
        break;
      case "SpawnApprovalRequested":
        open.set(payload.requestId, { text: `Start ${payload.role} on ${payload.model}` });
        break;
      case "PermissionResolved":
      case "QuestionResolved":
      case "SpawnApprovalResolved":
        open.delete(payload.requestId);
        break;
    }
  }
  return [...open.values()].at(-1);
};

/** The step of its plan the lead is on, and when its running turn began. */
export const workingOn = (
  events: ReadonlyArray<AgentEvent>,
  leadId: string | undefined,
): { readonly step?: string; readonly since?: number } => {
  let step: string | undefined;
  let since: number | undefined;
  for (const { agentId, at, payload } of events) {
    if (agentId !== leadId) continue;
    if (payload._tag === "TurnInput") since = at;
    else if (payload._tag === "TodosUpdated")
      step = payload.items.find((item) => item.status === "inProgress")?.text;
  }
  return { ...(step === undefined ? {} : { step }), ...(since === undefined ? {} : { since }) };
};

/** What the thread's last failure said. */
export const lastFailure = (events: ReadonlyArray<AgentEvent>): string | undefined => {
  const payload = events.findLast((event) => event.payload._tag === "AgentError")?.payload;
  return payload?._tag === "AgentError" ? payload.message : undefined;
};

const ciOf = (pushes: ReadonlyArray<PushRecord>): CardCi | undefined => {
  const state = pushes.at(-1)?.ci?.state;
  if (state === "passed" || state === "failed") return state;
  return state === "waiting" || state === "running" ? "running" : undefined;
};

/** What a finished thread left: its lines and files, the latest review's open findings, its CI. */
export const outcomeOf = (
  runEvents: ReadonlyArray<AgentEvent>,
  leadId: string | undefined,
  startedAt: number,
  reviews: ReadonlyArray<ReviewRecord>,
  pushes: ReadonlyArray<PushRecord>,
): Extract<CardDigest, { kind: "finished" }> | undefined => {
  const { added, removed, files } = runStats(runEvents, leadId, startedAt);
  const review = reviews.findLast((each) => each.state === "done");
  const ci = ciOf(pushes);
  if (files === 0 && review === undefined && ci === undefined) return undefined;
  return {
    kind: "finished",
    added,
    removed,
    files,
    ...(review === undefined
      ? {}
      : { findings: review.findings.filter((finding) => finding.state === "open").length }),
    ...(ci === undefined ? {} : { ci }),
  };
};
