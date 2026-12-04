import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { completeInSession, type PermissionDecision, type SessionOptions } from "../src/index.ts";
import { makeFakeAdapter } from "../src/testing.ts";

describe("completeInSession", () => {
  it.effect("answers in a throwaway session that opens with the instructions and denies every tool", () =>
    Effect.gen(function* () {
      const fake = makeFakeAdapter("devin", { askPermission: true, reply: () => '"Run the tests."' });
      const decisions: Array<PermissionDecision> = [];
      const start = (options: SessionOptions) =>
        fake.adapter.startSession(options).pipe(
          Effect.map((session) => ({
            ...session,
            respondToPermission: (requestId: string, decision: PermissionDecision) => {
              decisions.push(decision);
              return session.respondToPermission(requestId, decision);
            },
          })),
        );

      const reply = yield* completeInSession(
        "devin",
        start,
        {
          model: "quick",
          cwd: "/empty",
          instructions: "Predict the next message.",
          prompt: "[conversation]",
        },
        { access: "ask", includeUserMcpServers: false, effort: "minimal" },
      );

      assert.strictEqual(reply, '"Run the tests."');
      assert.deepStrictEqual(
        decisions.map(({ decision }) => decision),
        ["deny"],
      );
      const [session] = fake.sessions;
      assert.deepStrictEqual(session?.sent, ["Predict the next message.\n\n[conversation]"]);
      assert.deepInclude(session?.options, {
        cwd: "/empty",
        model: "quick",
        access: "ask",
        effort: "minimal",
        mcpServers: {},
        includeUserMcpServers: false,
      });
    }),
  );
});
