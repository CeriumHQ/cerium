import type { ProviderId } from "@cerium/protocol";
import { Effect, Stream, type Scope } from "effect";

import {
  HarnessFailure,
  type AgentSession,
  type CompletionRequest,
  type CompletionUsage,
  type HarnessUnavailable,
  type SessionOptions,
} from "./adapter.ts";

/** What a reply's turn has said so far: its last completed message, or why it failed. */
interface Reply {
  readonly text?: string;
  readonly error?: string;
}

/**
 * Sends one turn and resolves with its last completed message, for harnesses whose quickest answer is
 * still a session's. Every tool request is denied, so the turn can only answer, even in a session that
 * asks before it acts. Fails when the turn ends without a message.
 */
export const replyTo = (
  session: AgentSession,
  provider: ProviderId,
  text: string,
  onUsage?: (usage: CompletionUsage) => void,
) =>
  Effect.gen(function* () {
    yield* session.send(text);
    const reply = yield* session.events.pipe(
      Stream.takeUntil((event) => event.payload._tag === "TurnCompleted"),
      Stream.tap(({ payload }) =>
        payload._tag === "PermissionRequested"
          ? session.respondToPermission(payload.requestId, {
              decision: "deny",
              scope: "session",
              message: "Answer from the conversation alone; no tools are available.",
            })
          : Effect.void,
      ),
      Stream.runFold(
        (): Reply => ({}),
        (current, { payload }): Reply => {
          if (payload._tag === "UsageReported") onUsage?.(payload);
          return payload._tag === "MessageCompleted" && payload.text.trim() !== ""
            ? { ...current, text: payload.text }
            : payload._tag === "AgentError"
              ? { ...current, error: payload.message }
              : current;
        },
      ),
    );
    if (reply.text !== undefined) return reply.text;
    return yield* new HarnessFailure({
      provider,
      message: reply.error ?? "The reply ended without a message",
      cause: reply,
    });
  });

/**
 * `complete` for a harness that answers only inside a session: a throwaway session in the request's
 * empty folder with none of Cerium's MCP servers, whose one turn opens with the request's
 * instructions. `options` say what the harness can enforce: read-only access where it has it, else
 * asking, which `replyTo` answers with a denial; and the lowest effort it takes. The session ends with
 * the answer, though a harness that saves sessions keeps it in its history.
 */
export const completeInSession = (
  provider: ProviderId,
  start: (
    options: SessionOptions,
  ) => Effect.Effect<AgentSession, HarnessUnavailable | HarnessFailure, Scope.Scope>,
  request: CompletionRequest,
  options: Pick<SessionOptions, "access" | "includeUserMcpServers" | "effort">,
) =>
  Effect.gen(function* () {
    const session = yield* start({ cwd: request.cwd, model: request.model, mcpServers: {}, ...options });
    return yield* replyTo(session, provider, `${request.instructions}\n\n${request.prompt}`, request.onUsage);
  }).pipe(Effect.scoped);
