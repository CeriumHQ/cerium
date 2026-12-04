import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { vi } from "vite-plus/test";

import { MuseAdapter } from "../src/adapter.ts";
import { completeWithMuse } from "../src/complete.ts";
import { startMuseSession } from "../src/session.ts";

vi.mock("../src/probe.ts", async (importOriginal) => {
  const { Effect } = await import("effect");
  return {
    ...(await importOriginal<typeof import("../src/probe.ts")>()),
    probeMuse: Effect.die("Probe must not run for an isolated session"),
  };
});

const options = {
  cwd: process.cwd(),
  model: "muse",
  access: "readOnly",
  mcpServers: {},
  includeUserMcpServers: false,
} as const;

describe("Muse session MCP isolation", () => {
  it("fails before spawning when user-configured MCP servers must be excluded", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          Effect.scoped(startMuseSession("/definitely/not/a/muse-binary", options)),
        );
        expect(failure).toMatchObject({
          _tag: "HarnessFailure",
          provider: "muse",
          message: "Muse Code cannot exclude user-configured MCP servers",
        });
      }),
    ));

  it("fails through the public adapter before probing the installation", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* MuseAdapter;
        const failure = yield* Effect.flip(Effect.scoped(adapter.startSession(options)));
        expect(failure).toMatchObject({
          _tag: "HarnessFailure",
          provider: "muse",
          message: "Muse Code cannot exclude user-configured MCP servers",
        });
      }).pipe(Effect.provide(MuseAdapter.layer.pipe(Layer.provide(NodeServices.layer)))),
    ));

  it("fails private completions because they require that exclusion", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const failure = yield* Effect.flip(completeWithMuse());
        expect(failure).toMatchObject({
          _tag: "HarnessFailure",
          provider: "muse",
          message: "Muse Code does not support private background completions",
        });
      }),
    ));
});
