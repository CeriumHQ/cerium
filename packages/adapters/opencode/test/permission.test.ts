import type { AdapterEvent } from "@cerium/harness";
import { NodeServices } from "@effect/platform-node";
import { OpenCode, type OpenCodeEvent } from "@opencode/client";
import { Effect, Fiber, Queue, Stream } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { openHost } from "../src/host.ts";
import { startOpenCodeSession } from "../src/session.ts";

vi.mock("../src/host.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/host.ts")>()),
  openHost: vi.fn<typeof openHost>(),
}));

const sessionID = "ses_fixture";
const model = {
  id: "fixture",
  providerID: "opencode",
  name: "Fixture",
  variants: [],
  capabilities: { input: ["text"] },
  status: "active",
  enabled: true,
};

const asked = (requestId: string): OpenCodeEvent => ({
  id: `asked_${requestId}`,
  created: 0,
  type: "permission.asked",
  data: { sessionID, id: requestId, action: "shell", resources: ["echo fixture"] },
});

const replied = (requestId: string, reply: "once" | "reject" = "once"): OpenCodeEvent => ({
  id: `replied_${requestId}`,
  created: 0,
  type: "permission.replied",
  data: { sessionID, requestID: requestId, reply },
});

const interrupted: OpenCodeEvent = {
  id: "interrupted",
  created: 0,
  type: "session.execution.interrupted",
  durable: { aggregateID: sessionID, seq: 1, version: 1 },
  data: { sessionID, reason: "user" },
};

const requestId = "per_first";
const allowOnce = { decision: "allow", scope: "once" } as const;
const allowSession = { decision: "allow", scope: "session" } as const;
const accepted = () => new Response(null, { status: 204 });
const refused = (message: string) => Response.json({ _tag: "BadRequest", message }, { status: 400 });

const fixture = Effect.gen(function* () {
  const incoming = yield* Queue.unbounded<OpenCodeEvent>();
  const events = yield* Queue.unbounded<AdapterEvent>();
  const requests = yield* Queue.unbounded<{
    readonly method: string | undefined;
    readonly path: string;
    readonly resolve: (response: Response) => void;
    readonly reject: (cause: unknown) => void;
  }>();
  const client = OpenCode.make({
    baseUrl: "http://fixture.invalid",
    fetch: (input, init) => {
      const path = input instanceof URL ? input.pathname : "";
      if (path === "/api/model") return Promise.resolve(Response.json({ data: [model] }));
      if (path === "/api/model/default") return Promise.resolve(Response.json({ data: model }));
      if (path === "/api/session") return Promise.resolve(Response.json({ data: { id: sessionID } }));
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      Queue.offerUnsafe(requests, { method: init?.method, path, resolve, reject });
      return promise;
    },
  });
  vi.mocked(openHost).mockReturnValue(
    Effect.succeed({
      client: {
        ...client,
        event: { ...client.event, subscribe: () => Stream.toAsyncIterable(Stream.fromQueue(incoming)) },
      },
      get: () => Promise.resolve(new Response(null, { status: 404 })),
      stderr: () => undefined,
      exited: Effect.never,
    }),
  );
  const push = (event: OpenCodeEvent) => Queue.offer(incoming, event);
  yield* push({ id: "connected", type: "server.connected", data: {} });
  const session = yield* startOpenCodeSession("unused", {
    cwd: ".",
    model: "opencode/fixture",
    access: "ask",
    mcpServers: {},
    includeUserMcpServers: true,
  });
  yield* session.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const next = Queue.take(events);
  const nextRequest = Queue.take(requests);
  yield* next; // SessionStarted
  yield* push(asked(requestId));
  yield* next; // PermissionRequested
  return { session, push, next, nextRequest, requests };
});

describe("OpenCode permission replies", () => {
  it("waits for the RPC, shares an in-flight answer, and publishes its exact scope once", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { session, push, next, nextRequest, requests } = yield* fixture;
        const first = yield* session.respondToPermission(requestId, allowSession).pipe(Effect.forkChild);
        const update = yield* nextRequest;
        expect(update.method).toBe("PATCH");
        update.resolve(accepted());
        const answer = yield* nextRequest;
        expect(answer.path).toBe(`/api/session/${sessionID}/permission/${requestId}/reply`);
        const second = yield* session.respondToPermission(requestId, allowSession).pipe(Effect.forkChild);
        const conflicting = yield* Effect.flip(
          session.respondToPermission(requestId, { decision: "deny", scope: "once" }),
        );
        expect(conflicting.message).toContain("already sending a different answer");

        const other = "per_other";
        yield* push(replied(requestId));
        yield* push(asked(other));
        expect((yield* next).payload).toMatchObject({ _tag: "PermissionRequested", requestId: other });
        yield* push(replied(other));
        expect((yield* next).payload).toMatchObject({ _tag: "PermissionResolved", requestId: other });
        yield* push(interrupted);
        expect((yield* next).payload._tag).toBe("TurnCompleted");
        expect(yield* Queue.size(requests)).toBe(0);
        expect(first.pollUnsafe()).toBeUndefined();
        expect(second.pollUnsafe()).toBeUndefined();

        answer.resolve(accepted());
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect((yield* next).payload).toEqual({ _tag: "PermissionResolved", requestId, ...allowSession });
        yield* push(replied(requestId));
        yield* push(asked("per_barrier"));
        expect((yield* next).payload).toMatchObject({
          _tag: "PermissionRequested",
          requestId: "per_barrier",
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("3 seconds")),
    ));

  it("surfaces a declared SDK rejection and leaves an unacknowledged request retryable", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { session, push, next, nextRequest } = yield* fixture;
        const first = yield* Effect.exit(session.respondToPermission(requestId, allowOnce)).pipe(
          Effect.forkChild,
        );
        (yield* nextRequest).resolve(refused("Try again"));
        expect(yield* Fiber.join(first)).toMatchObject({
          _tag: "Failure",
          cause: {
            reasons: [{ error: { message: "OpenCode couldn't answer the permission request: Try again" } }],
          },
        });

        yield* push(asked("per_barrier"));
        expect((yield* next).payload).toMatchObject({
          _tag: "PermissionRequested",
          requestId: "per_barrier",
        });
        const retry = yield* session.respondToPermission(requestId, allowOnce).pipe(Effect.forkChild);
        (yield* nextRequest).resolve(accepted());
        yield* Fiber.join(retry);
        expect((yield* next).payload).toEqual({ _tag: "PermissionResolved", requestId, ...allowOnce });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("3 seconds")),
    ));

  it("replays an actual server acknowledgement if the RPC then fails", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { session, push, next, nextRequest } = yield* fixture;
        const response = yield* Effect.exit(session.respondToPermission(requestId, allowOnce)).pipe(
          Effect.forkChild,
        );
        const answer = yield* nextRequest;
        const confirmation = replied(requestId, "reject");
        yield* push(confirmation);
        yield* push(asked("per_barrier"));
        expect((yield* next).payload).toMatchObject({
          _tag: "PermissionRequested",
          requestId: "per_barrier",
        });
        answer.reject(new Error("The connection closed"));
        expect((yield* Fiber.join(response))._tag).toBe("Failure");
        expect(yield* next).toEqual({
          payload: { _tag: "PermissionResolved", requestId, decision: "deny", scope: "once" },
          raw: confirmation,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("3 seconds")),
    ));

  it("does not send the reply when applying session rules fails, and lets the caller retry", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { session, next, nextRequest, requests } = yield* fixture;
        const first = yield* Effect.exit(session.respondToPermission(requestId, allowSession)).pipe(
          Effect.forkChild,
        );
        const update = yield* nextRequest;
        expect(update.method).toBe("PATCH");
        update.resolve(refused("Rules not updated"));
        expect((yield* Fiber.join(first))._tag).toBe("Failure");
        expect(yield* Queue.size(requests)).toBe(0);

        const retry = yield* Effect.exit(session.respondToPermission(requestId, allowSession)).pipe(
          Effect.forkChild,
        );
        const retryUpdate = yield* nextRequest;
        expect(retryUpdate.method).toBe("PATCH");
        retryUpdate.resolve(accepted());
        const reply = yield* nextRequest;
        expect(reply.method).toBe("POST");
        reply.resolve(refused("Reply not delivered"));
        expect((yield* Fiber.join(retry))._tag).toBe("Failure");

        const last = yield* session.respondToPermission(requestId, allowSession).pipe(Effect.forkChild);
        const lastReply = yield* nextRequest;
        expect(lastReply.method).toBe("POST");
        lastReply.resolve(accepted());
        yield* Fiber.join(last);
        expect((yield* next).payload).toEqual({ _tag: "PermissionResolved", requestId, ...allowSession });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("3 seconds")),
    ));
});
