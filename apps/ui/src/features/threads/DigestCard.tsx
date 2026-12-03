import type { AgentEvent, AgentId, ThreadId } from "@cerium/protocol";
import type { PushRecord } from "@cerium/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { respondToPermission, runEventsAtom, summaryEventsAtom } from "../../backend/atoms.ts";
import { pushesAtom } from "../../backend/pushes.ts";
import { useReviewsOffered, useThreadReviews } from "../review/hooks.ts";
import { lastFailure, openRequest, outcomeOf, workingOn, type CardDigest } from "./digest.ts";
import { InboxCard, type InboxCardProps } from "./InboxCard.tsx";

// An inbox card that reads what its second line says from its thread: the events behind its agents'
// summaries while it works or waits, and its changes, review and CI once it's finished.

const none: ReadonlyArray<AgentEvent> = [];

/** An inbox card with its thread's digest: the request, the step it's on, or what it left. */
export function DigestCard(props: InboxCardProps) {
  return props.thread.status === "idle" ? <FinishedCard {...props} /> : <LiveCard {...props} />;
}

function LiveCard(props: InboxCardProps) {
  const { thread } = props;
  const events = AsyncResult.getOrElse(useAtomValue(summaryEventsAtom(thread.id as ThreadId)), () => none);
  const respond = useAtomSet(respondToPermission, { mode: "promise" });
  let digest: CardDigest | undefined;
  if (thread.status === "awaitingApproval") {
    const request = openRequest(events);
    digest = request && { kind: "asks", ...request };
  } else if (thread.status === "failed") {
    const text = lastFailure(events);
    digest = text === undefined ? undefined : { kind: "failed", text };
  } else {
    digest = { kind: "working", ...workingOn(events, thread.lead?.id) };
  }
  const permission = digest?.kind === "asks" ? digest.permission : undefined;
  return (
    <InboxCard
      {...props}
      {...(digest ? { digest } : {})}
      {...(permission
        ? {
            onAnswer: (decision: "allow" | "deny") =>
              void respond({
                payload: {
                  agentId: permission.agentId as AgentId,
                  requestId: permission.requestId,
                  decision,
                  scope: "once",
                },
              }).catch(() => undefined),
          }
        : {})}
    />
  );
}

function FinishedCard(props: InboxCardProps) {
  const { thread } = props;
  const id = thread.id as ThreadId;
  const run = AsyncResult.getOrElse(useAtomValue(runEventsAtom(id)), () => none);
  const reviews = useThreadReviews((useReviewsOffered() ? id : "") as ThreadId);
  const pushes = AsyncResult.getOrElse(useAtomValue(pushesAtom(id)), (): ReadonlyArray<PushRecord> => []);
  const digest = outcomeOf(run, thread.lead?.id, thread.createdAt ?? 0, reviews, pushes);
  return <InboxCard {...props} {...(digest ? { digest } : {})} />;
}
