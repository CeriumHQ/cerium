// oxlint-disable vitest/no-conditional-expect -- the fixture and the live CLI support different features
import { portable, type AgentSession, type PastSession, type SessionOptions } from "@cerium/harness";
import { NodeServices } from "@effect/platform-node";
import { Effect, Fiber, FileSystem, Layer, Stream } from "effect";
import { delimiter, join } from "node:path";
import { expect, it } from "vite-plus/test";

import { CopilotAdapter } from "../src/index.ts";
import { fixture, image, liveCli, startModel, turn, withVariables, type ModelRequest } from "./support.ts";

it.skipIf(process.platform === "win32")(
  "drives Copilot through the installed-executable adapter boundary",
  async () => {
    const calls: Array<ModelRequest> = [];
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cerium-copilot-e2e-" });
        const cwd = join(root, "workspace");
        yield* fs.makeDirectory(cwd);
        yield* fs.writeFileString(join(cwd, "AGENTS.md"), "Fixture project instructions");
        yield* fs.symlink(fixture, join(root, "copilot"));
        const modelUrl = liveCli ? yield* startModel(calls) : undefined;
        const trace = process.env["CERIUM_COPILOT_E2E_EVIDENCE"] ?? join(root, "trace.jsonl");
        yield* fs.writeFileString(trace, "");
        const copilotHome = join(root, ".copilot");
        if (modelUrl !== undefined) {
          yield* fs.makeDirectory(copilotHome);
          yield* fs.writeFileString(
            join(copilotHome, "mcp-config.json"),
            JSON.stringify({
              mcpServers: {
                personal: { type: "http", url: modelUrl.replace("/v1", "/mcp"), tools: ["*"] },
              },
            }),
          );
        }
        const variables: Record<string, string | undefined> = {
          PATH: `${root}${delimiter}${process.env["PATH"] ?? ""}`,
          COPILOT_HOME: copilotHome,
          GH_CONFIG_DIR: join(root, ".gh"),
          COPILOT_OFFLINE: "true",
          COPILOT_PROVIDER_BASE_URL: modelUrl,
          COPILOT_MODEL: "gpt-4o",
          COPILOT_ALLOW_ALL: "true",
          COPILOT_GITHUB_TOKEN: undefined,
          GH_TOKEN: undefined,
          GITHUB_TOKEN: undefined,
          CERIUM_COPILOT_E2E_TRACE: trace,
          CERIUM_COPILOT_E2E_MODEL_URL: modelUrl,
          CERIUM_COPILOT_E2E_LOGOUT: "true",
        };
        yield* withVariables(variables);

        const adapter = yield* CopilotAdapter;
        expect(yield* adapter.probe).toMatchObject({
          _tag: "HarnessInstalled",
          executablePath: join(root, "copilot"),
          auth: { _tag: "LoggedOut", loginCommand: "copilot login" },
        });
        expect(yield* adapter.listModels.pipe(Effect.flip)).toMatchObject({ reason: "loggedOut" });
        delete process.env["CERIUM_COPILOT_E2E_LOGOUT"];
        expect(yield* adapter.listModels).toMatchObject([
          { id: "fixture/gpt-4o", efforts: [] },
          {
            id: "fixture/gpt-4.1",
            efforts: ["low", "high"],
            defaultEffort: "high",
            speeds: ["standard", "fast"],
            defaultSpeed: "standard",
          },
        ]);

        const options: SessionOptions = {
          cwd,
          model: "fixture/gpt-4o",
          access: "ask",
          mcpServers: {
            cerium: { type: "http", url: modelUrl?.replace("/v1", "/mcp") ?? "http://127.0.0.1/mcp" },
          },
          trustedMcpServers: ["cerium"],
          includeUserMcpServers: false,
          appendSystemPrompt: "Fixture appended instructions",
        };
        const sessionId = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* adapter.startSession(options);
            const denied = yield* turn(session, "write denied.txt", "deny");
            expect(denied).toContainEqual(
              expect.objectContaining({ _tag: "PermissionResolved", decision: "deny" }),
            );
            expect(yield* fs.exists(join(cwd, "denied.txt"))).toBe(false);
            const allowed = yield* turn(session, "write allowed.txt", "allow", { turnId: "fixture-turn" });
            expect(allowed).toContainEqual(
              expect.objectContaining({ _tag: "PermissionResolved", decision: "allow" }),
            );
            expect(allowed).toContainEqual(
              expect.objectContaining({ _tag: "FileChanged", change: "created" }),
            );
            expect(allowed).toContainEqual(
              expect.objectContaining({ _tag: "MessageDelta", text: "fixture reply" }),
            );
            expect(allowed.filter(({ _tag }) => _tag === "TurnCompleted")).toEqual([
              { _tag: "TurnCompleted", stopReason: "completed" },
            ]);
            expect(allowed).toContainEqual(
              expect.objectContaining({
                _tag: "UsageReported",
                cachedInputTokens: liveCli ? 8 : 4,
                inputTokens: liveCli ? 40 : 20,
              }),
            );
            expect((yield* fs.readFileString(join(cwd, "allowed.txt"))).trim()).toBe("fixture");
            const bus = yield* turn(session, "ping bus", undefined, { images: [image] });
            if (liveCli) {
              expect(bus).toContainEqual(
                expect.objectContaining({ _tag: "ToolCallStarted", toolName: "mcp__cerium__echo" }),
              );
              expect(bus).toContainEqual(
                expect.objectContaining({
                  _tag: "ToolCallCompleted",
                  isError: false,
                  output: expect.stringContaining("fixture MCP reply"),
                }),
              );
            }
            const interrupted = yield* turn(session, "write interrupted.txt", "interrupt");
            expect(interrupted.at(-1)).toEqual({ _tag: "TurnCompleted", stopReason: "interrupted" });
            expect(yield* fs.exists(join(cwd, "interrupted.txt"))).toBe(false);
            const opened = denied.find(({ _tag }) => _tag === "SessionStarted");
            expect(opened?._tag).toBe("SessionStarted");
            return opened?._tag === "SessionStarted" ? opened.providerSessionId : "";
          }),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const resumed = yield* adapter.startSession({
              ...options,
              resume: sessionId,
              access: "readOnly",
            });
            yield* resumed.setModel("fixture/gpt-4.1");
            if (!liveCli) yield* resumed.setEffort("low");
            if (!liveCli && resumed.setSpeed) yield* resumed.setSpeed("fast");
            const events = yield* turn(resumed, "write read-only.txt");
            expect(events).toContainEqual(
              expect.objectContaining({ _tag: "SessionStarted", providerSessionId: sessionId }),
            );
            expect(events).toContainEqual(
              expect.objectContaining({ _tag: "MessageCompleted", text: "fixture reply" }),
            );
            expect(yield* fs.exists(join(cwd, "read-only.txt"))).toBe(false);
          }),
        );

        if (liveCli) {
          const { hub } = adapter;
          if (!adapter.fork || !adapter.readSession || !adapter.sideQuestion || !hub?.status)
            throw new Error("Missing Copilot capability");
          const forked = yield* adapter.fork({ cwd, sessionId, through: { index: 1, id: "fixture-turn" } });
          const history = yield* adapter.readSession({ cwd, id: forked, title: "Fork", updatedAt: 0 });
          expect(history.turns.map(({ prompt }) => prompt)).toEqual([
            "write denied.txt",
            "write allowed.txt",
          ]);
          expect(
            yield* adapter.sideQuestion({
              cwd,
              sessionId,
              model: options.model,
              instructions: "Answer this question without changes.",
              prompt: "What happened?",
            }),
          ).toBe("fixture reply");
          expect(yield* hub.status(cwd)).toContainEqual(
            expect.objectContaining({
              name: "personal",
              connection: "connected",
            }),
          );
          expect(calls[0]?.tools?.map(({ function: tool }) => tool.name)).not.toContain("personal-echo");
          const readOnly =
            calls
              .findLast(({ messages }) =>
                (JSON.stringify(messages.at(-1)?.content) ?? "").includes("write read-only.txt"),
              )
              ?.tools?.map(({ function: tool }) => tool.name) ?? [];
          expect(readOnly.sort()).toEqual(["cerium-echo", "glob", "grep", "view"]);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const withPersonal = yield* adapter.startSession({
                ...options,
                includeUserMcpServers: true,
                access: "acceptEdits",
              });
              yield* turn(withPersonal, "write automatically.txt");
              expect(yield* fs.exists(join(cwd, "automatically.txt"))).toBe(true);
            }),
          );
          expect(calls.at(-1)?.tools?.map(({ function: tool }) => tool.name)).toContain("personal-echo");
        }

        expect(
          yield* (
            adapter.complete?.({
              cwd,
              model: "fixture/gpt-4o",
              instructions: "Fixture helper prompt",
              prompt: "write helper.txt",
            }) ?? Effect.die("Copilot completes")
          ),
        ).toBe("fixture reply");
        expect(yield* fs.exists(join(cwd, "helper.txt"))).toBe(false);

        const requests = (yield* fs.readFileString(trace))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(requests).toContainEqual(
          expect.objectContaining({
            method: "session.send",
            params: expect.objectContaining({ clientTurnId: "fixture-turn" }),
          }),
        );
        // Fast speed runs the model's `-fast` variant.
        if (!liveCli) {
          expect(requests).toContainEqual(
            expect.objectContaining({
              method: "session.model.switchTo",
              params: expect.objectContaining({ modelId: "fixture/gpt-4.1-fast" }),
            }),
          );
        }
        expect(requests).toContainEqual(
          expect.objectContaining({
            method: "session.resume",
            params: expect.objectContaining({
              sessionId,
              continuePendingWork: false,
              tools: expect.objectContaining({
                availableTools: ["builtin:view", "builtin:glob", "builtin:grep", "mcp:*"],
              }),
            }),
          }),
        );
        const helperSession = requests.find(({ method }) => method === "session.delete")?.params?.sessionId;
        expect(helperSession).toEqual(expect.any(String));
        if (liveCli) {
          expect(yield* fs.exists(join(copilotHome, "session-state", helperSession, "events.jsonl"))).toBe(
            false,
          );
          const helper = calls.at(-1);
          expect(helper?.tools ?? []).toEqual([]);
          expect(helper?.messages[0]?.content).toContain("Fixture helper prompt");
          expect(helper?.messages[0]?.content).not.toContain("Fixture project instructions");
          expect(
            calls.flatMap(({ tools }) => tools ?? []).map(({ function: tool }) => tool.name),
          ).not.toContain("task");
          expect(calls.some(({ messages }) => JSON.stringify(messages).includes(image.data))).toBe(true);
          expect(calls[0]?.messages[0]?.content).toContain("Fixture appended instructions");
          expect(calls[0]?.messages[0]?.content).toContain("Fixture project instructions");
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(CopilotAdapter.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
    );
  },
);

const collectUntil = (session: AgentSession, tag: string) =>
  session.events.pipe(
    Stream.map(({ payload }) => payload),
    Stream.takeUntil((payload) => payload._tag === tag),
    Stream.runCollect,
    Effect.forkScoped,
  );

it.skipIf(process.platform === "win32")(
  "uses Copilot's config, history, tasks and compaction RPCs",
  async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cerium-copilot-parity-" });
        const home = join(root, "home");
        const cwd = join(root, "project");
        yield* fs.makeDirectory(home);
        yield* fs.makeDirectory(cwd);
        yield* fs.symlink(fixture, join(root, "copilot"));
        yield* withVariables({
          PATH: [root, process.env["PATH"] ?? ""].join(delimiter),
          COPILOT_HOME: home,
          CERIUM_COPILOT_E2E_TRACE: join(root, "trace.jsonl"),
          CERIUM_COPILOT_E2E_CLI: undefined,
          CERIUM_COPILOT_E2E_LOGOUT: undefined,
        });
        yield* fs.writeFileString(
          join(home, "mcp-config.json"),
          JSON.stringify({
            mcpServers: {
              "docs/~index": {
                type: "http",
                url: "https://example.com/mcp",
                headers: { Authorization: "fixture-only" },
              },
            },
          }),
        );

        const adapter = yield* CopilotAdapter;
        const { hub } = adapter;
        if (
          !hub?.addServer ||
          !hub.setSkill ||
          !hub.setServer ||
          !hub.skillsFolder ||
          !hub.status ||
          !adapter.listSkills ||
          !adapter.listSessions ||
          !adapter.readSession ||
          !adapter.fork ||
          !adapter.sideQuestion
        )
          throw new Error("Missing adapter capability");
        const listing = yield* hub.read(cwd);
        const server = listing.servers[0];
        const skill = listing.skills.find(({ name }) => name === "review");
        if (!server || !skill) throw new Error("Fixture did not load");
        expect(server).toMatchObject({ headers: [{ name: "Authorization", set: true }], scope: "user" });
        expect(JSON.stringify(server)).not.toContain("fixture-only");
        expect(yield* hub.status(cwd)).toEqual([
          {
            name: server.name,
            connection: "connected",
            tools: [{ name: "echo", description: "Echo fixture text" }],
          },
        ]);
        const copy = { ...portable(server), name: "copy" };
        const written = yield* hub.addServer(cwd, "project", copy);
        expect(written).toBe(join(cwd, ".mcp.json"));
        expect(JSON.parse(yield* fs.readFileString(written))).toMatchObject({
          mcpServers: { copy: { headers: { Authorization: "" } } },
        });
        expect((yield* hub.addServer(cwd, "project", copy).pipe(Effect.flip))._tag).toBe("HubConflict");
        expect(yield* hub.addServer(cwd, "user", copy)).toBe(join(home, "mcp-config.json"));
        expect(JSON.parse(yield* fs.readFileString(join(home, "mcp-config.json")))).toMatchObject({
          mcpServers: { copy: { headers: { Authorization: "" } } },
        });
        expect(yield* hub.skillsFolder(cwd, "project")).toBe(join(cwd, ".github", "skills"));
        expect(yield* adapter.listSkills(cwd)).toEqual([
          { name: "review", description: "Review a diff", path: "/work/app/.github/skills/review/SKILL.md" },
        ]);
        yield* hub.setSkill(cwd, skill, false);
        expect(yield* adapter.listSkills(cwd)).toEqual([]);
        yield* hub.setSkill(cwd, skill, true);
        yield* hub.setServer(cwd, server, false);
        expect((yield* hub.read(cwd)).servers.find(({ name }) => name === server.name)?.enabled).toBe(false);
        yield* hub.setServer(cwd, server, true);
        expect((yield* hub.read(cwd)).servers.find(({ name }) => name === server.name)?.enabled).toBe(true);

        const imported = (yield* adapter.listSessions).find(({ id }) => id === "user-session");
        if (!imported) throw new Error("Fixture session was not listed");
        expect(imported).toMatchObject({ cwd: "/work/app", title: "Fix the build" });
        const original = yield* adapter.readSession(imported);
        expect(original.model).toBe("gpt-4.1");
        expect(original.turns.map(({ prompt }) => prompt)).toEqual(["run the tests"]);
        expect(original.turns[0]?.events.map(({ payload }) => payload)).toContainEqual(
          expect.objectContaining({ _tag: "MessageCompleted", text: "All green." }),
        );

        const options = {
          cwd,
          model: "fixture/gpt-4o",
          access: "readOnly",
          mcpServers: {},
          includeUserMcpServers: false,
        } as const;
        const source = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* adapter.startSession(options);
            if (!session.stopBackgroundTask || !session.compact)
              throw new Error("Missing session capability");
            const plan = yield* turn(session, "plan", undefined, { turnId: "turn-plan" });
            expect(plan).toContainEqual(
              expect.objectContaining({
                _tag: "TodosUpdated",
                items: [
                  expect.objectContaining({ id: "read", status: "completed" }),
                  expect.objectContaining({ id: "fix", status: "inProgress" }),
                  expect.objectContaining({ id: "ship", status: "pending" }),
                ],
              }),
            );
            expect(yield* turn(session, "background")).toContainEqual(
              expect.objectContaining({
                _tag: "BackgroundTasksChanged",
                tasks: [expect.objectContaining({ id: "shell-1", stoppable: true })],
              }),
            );
            const stopped = yield* collectUntil(session, "BackgroundTasksChanged");
            yield* session.stopBackgroundTask("shell-1");
            expect(yield* Fiber.join(stopped)).toEqual([{ _tag: "BackgroundTasksChanged", tasks: [] }]);
            const compacted = yield* collectUntil(session, "TurnCompleted");
            yield* session.compact;
            expect(yield* Fiber.join(compacted)).toContainEqual(
              expect.objectContaining({
                _tag: "ContextCompacted",
                tokensBefore: 120,
                tokensAfter: 30,
              }),
            );
            yield* turn(session, "Use $review here", undefined, {
              skills: [{ name: "review" }, { name: "missing" }],
            });
            const trace = yield* fs.readFileString(join(root, "trace.jsonl"));
            expect(trace).toContain("Use the review fixture skill.");
            expect(trace).not.toContain('"name":"missing"');
            const started = plan.find((payload) => payload._tag === "SessionStarted");
            if (!started) throw new Error("Copilot did not announce the session");
            return started.providerSessionId;
          }),
        );

        expect((yield* adapter.listSessions).map(({ id }) => id)).toEqual(["user-session"]);
        const copyId = yield* adapter.fork({
          cwd,
          sessionId: source,
          through: { id: "turn-plan", index: 0 },
        });
        const copied: PastSession = { id: copyId, cwd, title: "Fork", updatedAt: 0 };
        expect((yield* adapter.readSession(copied)).turns.map(({ prompt }) => prompt)).toEqual(["plan"]);
        const rewindId = yield* adapter.fork({ cwd, sessionId: source, before: { index: 0 } });
        expect((yield* adapter.readSession({ ...copied, id: rewindId })).turns).toEqual([]);

        const journal = join(home, "fixture-journal.json");
        const sessionsBefore = JSON.parse(yield* fs.readFileString(journal));
        expect(
          yield* adapter.sideQuestion({
            cwd,
            model: options.model,
            sessionId: source,
            instructions: "Answer without changes.",
            prompt: "What happened?",
          }),
        ).toBe("fixture reply");
        expect(JSON.parse(yield* fs.readFileString(journal))).toEqual(sessionsBefore);
      }).pipe(Effect.scoped, Effect.provide(Layer.provideMerge(CopilotAdapter.layer, NodeServices.layer))),
    );
  },
  20_000,
);
