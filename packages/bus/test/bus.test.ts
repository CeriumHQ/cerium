import { Computer } from "@cerium/computer";
import type { McpServerSpec } from "@cerium/harness";
import {
  Adapters,
  Catalog,
  Orchestrator,
  OrchestratorConfig,
  ProjectScripts,
  UserSettings,
  Worktrees,
  Checkpoints,
} from "@cerium/orchestrator";
import type { AgentId } from "@cerium/protocol";
import { Store } from "@cerium/store";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Layer, Stream } from "effect";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeFakeAdapter } from "@cerium/harness/testing";
import {
  BROWSER_UNAVAILABLE,
  BrowserHost,
  BusHttpServer,
  BusRegistryLive,
  BusServer,
  PushHost,
  SourceControlHost,
} from "../src/index.ts";
import type { SourceControlCommand } from "@cerium/protocol";

const stack = (fake: ReturnType<typeof makeFakeAdapter>) =>
  BusServer.pipe(
    Layer.provideMerge(Orchestrator.layer),
    Layer.provideMerge(BusRegistryLive),
    Layer.provideMerge(BrowserHost.layer),
    Layer.provideMerge(PushHost.unavailable),
    Layer.provideMerge(Computer.unavailable),
    Layer.provideMerge(UserSettings.layer),
    Layer.provide(
      Layer.mergeAll(
        Store.layer({
          filename: ":memory:",
          migrationsFolder: join(import.meta.dirname, "../../store/migrations"),
        }),
        Adapters.fromList([fake.adapter]),
        Worktrees.unavailable,
        Checkpoints.unavailable,
        ProjectScripts.unavailable,
        Catalog.fromEntries([
          {
            approved: true,
            alias: "scout",
            provider: "claude",
            model: "haiku",
            speed: "fast",
            description: "Quick lookups",
            priority: 1,
          },
        ]),
        OrchestratorConfig.layer({
          chatDirectory: mkdtempSync(join(tmpdir(), "cerium-chat-")),
          batchWindow: Duration.millis(20),
        }),
      ),
    ),
    Layer.provideMerge(BusHttpServer),
  );

/** A minimal MCP client speaking JSON-RPC over the session's own URL and bearer token. */
const mcpClient = (spec: McpServerSpec | undefined) => {
  if (spec?.type !== "http") throw new Error("Expected an HTTP bus endpoint");
  let sessionId: string | undefined;
  let id = 0;
  const post = (body: object, headers: Record<string, string> = spec.headers ?? {}) =>
    Effect.promise(async () => {
      const response = await fetch(spec.url, {
        method: "POST",
        headers: {
          ...headers,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-protocol-version": "2025-06-18",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      });
      sessionId = response.headers.get("mcp-session-id") ?? sessionId;
      const text = await response.text();
      const data = response.headers.get("content-type")?.includes("text/event-stream")
        ? text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5))
            .join("")
        : text;
      return data === "" ? undefined : (JSON.parse(data) as { result?: any; error?: any });
    });
  const request = (method: string, params: object, headers?: Record<string, string>) =>
    post({ id: ++id, method, params }, headers);
  return {
    initialize: Effect.gen(function* () {
      yield* request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      yield* post({ method: "notifications/initialized" });
    }),
    request,
    callTool: (name: string, args: object = {}, headers?: Record<string, string>) =>
      request("tools/call", { name, arguments: args }, headers),
  };
};

/** The bus endpoint of the fake's `index`th session, once that session starts behind its thread. */
const busOf = (fake: ReturnType<typeof makeFakeAdapter>, index: number) =>
  Effect.gen(function* () {
    while (fake.sessions[index] === undefined) yield* Effect.sleep(Duration.millis(20));
    return fake.sessions[index].options.mcpServers["cerium"];
  });

describe("Cerium MCP bus", () => {
  it.live("serves the bus tools to each session under its own identity", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* orchestrator.createThread({
        title: "Bus",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "ask" },
      });
      const leadClient = mcpClient(yield* busOf(fake, 0));
      yield* leadClient.initialize;

      const models = yield* leadClient.callTool("list_models");
      assert.deepStrictEqual(models?.result?.structuredContent?.models, [
        {
          alias: "scout",
          provider: "claude",
          model: "haiku",
          speed: "fast",
          description: "Quick lookups",
          priority: 1,
        },
      ]);

      const spawned = yield* leadClient.callTool("spawn_agent", {
        role: "scout",
        model: "scout",
        prompt: "Capital of France?",
      });
      assert.strictEqual(spawned?.result?.structuredContent?.status, "spawned");
      const childId = spawned?.result?.structuredContent?.agentId as AgentId;
      assert.strictEqual((yield* orchestrator.agent(childId)).parentId, lead.id);
      const workerClient = mcpClient(yield* busOf(fake, 1));
      yield* workerClient.initialize;
      const workerTools = yield* workerClient.request("tools/list", {});
      const names = (workerTools?.result?.tools ?? []).map((t: { name: string }) => t.name);
      assert.notInclude(names, "spawn_agent");
      assert.notInclude(names, "create_thread");
      assert.notInclude(names, "answer_permission");
      assert.notInclude(names, "workspace_link");
      assert.notInclude(names, "move_to_workspace");
      assert.includeMembers(names, ["workspace_status", "list_workspaces", "review_changes"]);
      assert.includeMembers(names, ["browser_act", "browser_screenshot"]);
      for (const name of ["list_agents", "send_message", "continue_agent"]) assert.notInclude(names, name);
      const followUp = { agentId: childId, prompt: "Check the population." };
      const continued = yield* leadClient.callTool("continue_agent", followUp);
      assert.deepEqual(continued?.result?.structuredContent, { status: "continued", agentId: childId });
      assert.isDefined((yield* workerClient.callTool("continue_agent", followUp))?.error);

      const agents = yield* leadClient.callTool("list_agents");
      assert.deepStrictEqual(
        agents?.result?.structuredContent?.agents?.map((agent: { you: boolean }) => agent.you),
        [true, false],
      );

      // The project's scripts are the backend's: without them the tool says so, and it takes only its actions.
      const run = yield* leadClient.callTool("project_run", { action: "status" });
      assert.isTrue(run?.result?.isError);
      assert.include(JSON.stringify(run?.result?.content), "Scripts aren't available here.");
      const launched = yield* leadClient.callTool("project_run", { action: "launch" });
      assert.include(launched?.error?.message, "Invalid parameters for tool 'project_run'");

      const refused = yield* workerClient.callTool("spawn_agent", {
        role: "x",
        model: "scout",
        prompt: "no",
      });
      assert.isDefined(refused?.error);
      assert.include(JSON.stringify(refused?.error), "spawn_agent");

      const unasked = yield* leadClient.callTool("answer_permission", {
        agentId: childId,
        requestId: "p9",
        decision: "allowForSession",
      });
      assert.isTrue(unasked?.result?.isError);
      assert.include(JSON.stringify(unasked?.result?.content), "isn't waiting on request p9");

      // Threads whose lead can't take messages are left out of the list.
      const thread = (title: string) =>
        orchestrator.createThread({
          title,
          mode: "work",
          cwd: ".",
          lead: { provider: "claude", model: "opus", access: "ask" },
        });
      yield* thread("Working");
      yield* orchestrator.stopAgent((yield* thread("Stopped")).lead.id);
      const threads = yield* leadClient.callTool("list_threads");
      assert.sameMembers(
        threads?.result?.structuredContent?.threads?.map((listed: { title: string }) => listed.title),
        ["Bus", "Working"],
      );

      const anonymous = yield* leadClient.callTool("list_agents", {}, { authorization: "Bearer forged" });
      assert.isTrue(anonymous?.result?.isError);
      assert.include(JSON.stringify(anonymous?.result?.content), "Unknown Cerium agent.");
      const anonModels = yield* leadClient.callTool("list_models", {}, { authorization: "Bearer forged" });
      assert.isTrue(anonModels?.result?.isError);
      assert.include(JSON.stringify(anonModels?.result?.content), "Unknown Cerium agent.");
      const anonGuide = yield* leadClient.callTool("artifact_guide", {}, { authorization: "Bearer forged" });
      assert.isTrue(anonGuide?.result?.isError);
      assert.include(JSON.stringify(anonGuide?.result?.content), "Unknown Cerium agent.");

      // Strict access validation: typos are rejected instead of silently falling back to "ask".
      const badAccess = yield* leadClient.callTool("spawn_agent", {
        role: "scout",
        model: "scout",
        access: "read-only",
        prompt: "Check README",
      });
      assert.isDefined(badAccess?.error);
      assert.include(badAccess?.error?.message, "Invalid parameters for tool 'spawn_agent'");
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });

  it.live("exposes accurate annotations, documented parameters, and scoped profiles", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* orchestrator.createThread({
        title: "Work with project",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "auto" },
      });
      const leadClient = mcpClient(yield* busOf(fake, 0));
      yield* leadClient.initialize;
      const listed = yield* leadClient.request("tools/list", {});
      const tools = (listed?.result?.tools ?? []) as ReadonlyArray<{
        name: string;
        inputSchema: { properties?: Record<string, { description?: string }> };
        annotations?: {
          title?: string;
          readOnlyHint?: boolean;
          destructiveHint?: boolean;
          idempotentHint?: boolean;
        };
      }>;
      const byName = new Map(tools.map((tool) => [tool.name, tool]));

      // Every parameter across all tools carries a description for the model.
      for (const tool of tools) {
        assert.isString(tool.annotations?.title, `${tool.name} should have annotations.title`);
        for (const [param, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
          assert.isString(schema.description, `${tool.name}.${param} is missing a description`);
        }
      }
      // Read-only tools are never mislabelled as destructive.
      for (const name of [
        "workspace_status",
        "list_workspaces",
        "review_changes",
        "list_models",
        "list_agents",
        "list_threads",
        "list_tasks",
        "list_projects",
        "list_pull_requests",
        "list_issues",
        "read_thread",
        "artifact_guide",
        "browser_read",
        "browser_screenshot",
        "browser_logs",
      ]) {
        const tool = byName.get(name);
        assert.isDefined(tool, `expected tool ${name}`);
        assert.isTrue(tool?.annotations?.readOnlyHint, `${name} should be readOnlyHint: true`);
        assert.isFalse(tool?.annotations?.destructiveHint, `${name} should be destructiveHint: false`);
      }
      assert.isFalse(byName.get("browser_logs")?.annotations?.idempotentHint);
      assert.isTrue(byName.get("kill_agent")?.annotations?.destructiveHint);
      assert.isTrue(byName.get("remove_task")?.annotations?.destructiveHint);
      assert.isUndefined(byName.get("send_message")?.inputSchema.properties?.["reply"]);
      assert.deepStrictEqual(Object.keys(byName.get("workspace_status")?.inputSchema.properties ?? {}), []);
      assert.deepStrictEqual(Object.keys(byName.get("list_workspaces")?.inputSchema.properties ?? {}), []);

      // Work lead without a project omits repo/git/project-script tools.
      yield* orchestrator.createThread({
        title: "No project",
        mode: "work",
        lead: { provider: "claude", model: "opus", access: "auto" },
      });
      const generalClient = mcpClient(yield* busOf(fake, 1));
      yield* generalClient.initialize;
      const generalNames = ((yield* generalClient.request("tools/list", {}))?.result?.tools ?? []).map(
        (t: { name: string }) => t.name,
      );
      for (const omitted of [
        "workspace_status",
        "list_workspaces",
        "review_changes",
        "move_to_workspace",
        "workspace_link",
        "project_run",
        "push",
      ]) {
        assert.notInclude(generalNames, omitted);
      }
      assert.includeMembers(generalNames, ["list_projects", "list_threads", "spawn_agent", "ask_user"]);

      // Chat child omits repo/git/project tools as well.
      yield* orchestrator.createThread({
        title: "Chat",
        mode: "chat",
        lead: { provider: "claude", model: "opus", access: "readOnly" },
      });
      const chatClient = mcpClient(yield* busOf(fake, 2));
      yield* chatClient.initialize;
      const spawned = yield* chatClient.callTool("spawn_agent", {
        role: "researcher",
        model: "scout",
        prompt: "Look into options.",
      });
      assert.strictEqual(spawned?.result?.structuredContent?.status, "spawned");
      const chatChildClient = mcpClient(yield* busOf(fake, 3));
      yield* chatChildClient.initialize;
      const chatChildNames = ((yield* chatChildClient.request("tools/list", {}))?.result?.tools ?? []).map(
        (t: { name: string }) => t.name,
      );
      assert.includeMembers(chatChildNames, ["ask_user", "ask_advisor", "artifact_guide", "browser_read"]);
      for (const omitted of ["workspace_status", "review_changes", "project_run", "push"]) {
        assert.notInclude(chatChildNames, omitted);
      }
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });

  it.live("routes workspace_link across PRs and issues and infers send_message reply kind", () => {
    const fake = makeFakeAdapter("claude");
    const commands: Array<SourceControlCommand> = [];
    const scLayer = Layer.succeed(
      SourceControlHost,
      SourceControlHost.of({
        run: (_agentId, command) => {
          commands.push(command);
          const url = command.url ?? "";
          return Effect.succeed({
            snapshot: {
              id: "chk_1",
              root: "/repo",
              branch: "main",
              head: "abc",
              baseRef: "origin/main",
              baseCommit: "abc",
              staged: 0,
              unstaged: 0,
              conflicted: 0,
              ahead: 0,
              behind: 0,
              nextAction: "Review pull request",
              threads: [],
              pulls:
                command.action === "link" || command.action === "watch" || command.action === "unwatch"
                  ? [
                      {
                        url,
                        title: "Fix bug",
                        state: "OPEN",
                        head: "abc",
                        watching: command.action === "watch",
                        threadIds: [],
                        checks: "passed",
                        review: "none",
                      },
                    ]
                  : [],
              issues:
                command.action === "link_issue"
                  ? [{ url, title: "Bug report", state: "OPEN", threadIds: [] }]
                  : [],
              preparation: "Ready",
              baseMoved: false,
            },
            note: "Updated.",
          });
        },
      }),
    );
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* orchestrator.createThread({
        title: "One",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "auto" },
      });
      const { lead: second } = yield* orchestrator.createThread({
        title: "Two",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "auto" },
      });
      const firstClient = mcpClient(yield* busOf(fake, 0));
      yield* firstClient.initialize;
      const secondClient = mcpClient(yield* busOf(fake, 1));
      yield* secondClient.initialize;

      // workspace_link auto-detects PR vs issue URLs and rejects watching issues.
      const prWatch = yield* firstClient.callTool("workspace_link", {
        action: "watch",
        url: "https://github.com/org/repo/pull/42",
      });
      assert.deepStrictEqual(prWatch?.result?.structuredContent, {
        url: "https://github.com/org/repo/pull/42",
        kind: "pull",
        state: "OPEN",
        title: "Fix bug",
        watching: true,
        checks: "passed",
        review: "none",
        note: "Updated.",
      });
      const issueLink = yield* firstClient.callTool("workspace_link", {
        action: "link",
        url: "https://github.com/org/repo/issues/99",
      });
      assert.strictEqual(issueLink?.result?.structuredContent?.kind, "issue");
      assert.strictEqual(issueLink?.result?.structuredContent?.title, "Bug report");
      const issueUnlink = yield* firstClient.callTool("workspace_link", {
        action: "unlink",
        url: "https://github.com/org/repo/issues/99",
      });
      assert.strictEqual(issueUnlink?.result?.structuredContent?.kind, "issue");
      const issueWatch = yield* firstClient.callTool("workspace_link", {
        action: "watch",
        url: "https://github.com/org/repo/issues/99",
      });
      assert.isTrue(issueWatch?.result?.isError);
      assert.include(JSON.stringify(issueWatch?.result?.content), "Only open pull requests can be watched");
      assert.deepStrictEqual(
        commands.map((c) => c.action),
        ["watch", "link_issue", "unlink_issue"],
      );

      // send_message infers kind="reply" when requestId is passed without kind.
      const req = yield* firstClient.callTool("send_message", {
        to: second.id,
        kind: "request",
        text: "Need schema?",
      });
      const requestId = req?.result?.structuredContent?.requestId as string;
      assert.isString(requestId);
      const firstAgentId = (yield* orchestrator.listAgents((yield* orchestrator.agent(second.id)).threadId))
        ? (yield* firstClient.callTool("list_agents"))?.result?.structuredContent?.agents?.[0]?.agentId
        : undefined;
      const missingId = yield* secondClient.callTool("send_message", {
        to: firstAgentId,
        kind: "reply",
        text: "Missing id",
      });
      assert.isTrue(missingId?.result?.isError);
      const inferredReply = yield* secondClient.callTool("send_message", {
        to: firstAgentId,
        requestId,
        text: "All set.",
      });
      assert.isNotTrue(inferredReply?.result?.isError);
      assert.strictEqual(inferredReply?.result?.structuredContent?.delivered, true);
      assert.strictEqual(inferredReply?.result?.structuredContent?.waits, false);
    }).pipe(Effect.provide(stack(fake).pipe(Layer.provide(scLayer))), Effect.scoped);
  });

  it.live("drives the thread's browser through the window hosting it, and says when none does", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const browser = yield* BrowserHost;
      const { lead } = yield* orchestrator.createThread({
        title: "Browser",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "ask" },
      });
      const client = mcpClient(yield* busOf(fake, 0));
      yield* client.initialize;

      const alone = yield* client.callTool("browser_open", { url: "localhost:5173" });
      assert.isTrue(alone?.result?.isError);
      assert.include(JSON.stringify(alone?.result?.content), BROWSER_UNAVAILABLE);

      // A window hosts it: each call reaches it for the agent's own thread, and its answer comes back.
      const seen: Array<unknown> = [];
      yield* browser.host.pipe(
        Stream.runForEach((call) => {
          if (call === undefined) return Effect.void;
          seen.push(call);
          return browser.answer(call.requestId, { _tag: "Done", text: "Page: Todo", image: "iVBORw0KGgo=" });
        }),
        Effect.forkScoped,
      );
      yield* Effect.sleep(Duration.millis(20));
      const shot = yield* client.callTool("browser_screenshot", { fullPage: true });
      assert.deepStrictEqual(shot?.result?.content, [
        { type: "text", text: "Page: Todo" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ]);
      assert.deepInclude(seen[0] as object, {
        threadId: lead.threadId,
        command: { _tag: "Screenshot", fullPage: true, review: { session: lead.id } },
      });

      const bad = yield* client.callTool("browser_act", { steps: [{ action: "teleport" }] });
      assert.isTrue(bad?.result?.isError);
      assert.include(JSON.stringify(bad?.result?.content), "Invalid arguments:");
      assert.include(JSON.stringify(bad?.result?.content), "Give `steps`");

      const both = yield* client.callTool("browser_open", { url: "localhost:5173", go: "reload" });
      assert.isTrue(both?.result?.isError);
      assert.include(JSON.stringify(both?.result?.content), "not both");
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });

  it.live("puts questions to the user's advisor once they turn it on", () => {
    const fake = makeFakeAdapter("claude", {
      reply: (text, session) => (session.access === "readOnly" ? "Check the lockfile." : `lead saw: ${text}`),
    });
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const settings = yield* UserSettings;
      const { lead } = yield* orchestrator.createThread({
        title: "Advice",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "auto" },
      });
      const client = mcpClient(yield* busOf(fake, 0));
      yield* client.initialize;

      const off = yield* client.callTool("ask_advisor", { question: "Why won't it install?" });
      assert.isTrue(off?.result?.isError);
      assert.include(JSON.stringify(off?.result?.content), "hasn't turned on an advisor");

      yield* settings.update({ advisor: { enabled: true, model: { provider: "claude", model: "opus" } } });
      const asked = yield* client.callTool("ask_advisor", { question: "Why won't it install?" });
      assert.strictEqual(asked?.result?.structuredContent?.status, "asked");
      const advisorId = asked?.result?.structuredContent?.advisorId as AgentId;
      assert.strictEqual((yield* orchestrator.agent(advisorId)).access, "readOnly");
      while (!fake.sessions[0]!.sent.some((sent) => sent.includes("Check the lockfile."))) {
        yield* Effect.sleep(Duration.millis(20));
      }
      assert.include(
        fake.sessions[0]!.sent.join("\n"),
        `[Cerium] Message from agent ${advisorId} (thread ${lead.threadId}):\nCheck the lockfile.`,
      );
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });

  it.live("puts an agent's questions to the user and hands the answer back as its next turn", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      const { lead } = yield* orchestrator.createThread({
        title: "Questions",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "ask" },
      });
      const client = mcpClient(yield* busOf(fake, 0));
      yield* client.initialize;

      const asked = yield* client.callTool("ask_user", {
        questions: [
          {
            header: " Database ",
            question: "Which database should the cache use?",
            options: [
              { label: "SQLite (Recommended)", description: "Already a dependency" },
              { label: "Redis" },
            ],
          },
        ],
      });
      assert.strictEqual(asked?.result?.structuredContent?.status, "asked");
      const requestId = asked?.result?.structuredContent?.requestId as string;
      const history = yield* orchestrator.threadEvents(lead.threadId);
      assert.deepStrictEqual(history.find((event) => event.payload._tag === "QuestionAsked")?.payload, {
        _tag: "QuestionAsked",
        requestId,
        questions: [
          {
            header: "Database",
            question: "Which database should the cache use?",
            options: [
              { label: "SQLite (Recommended)", description: "Already a dependency" },
              { label: "Redis" },
            ],
            multiSelect: false,
            allowOther: true,
          },
        ],
      });

      // Asking nothing breaks the tool's schema, so the call itself is refused.
      const empty = yield* client.callTool("ask_user", { questions: [] });
      assert.isUndefined(empty?.result?.structuredContent);
      assert.isTrue(empty?.error !== undefined || empty?.result?.isError === true);

      yield* orchestrator.answerQuestion(lead.id, requestId, {
        outcome: "answered",
        answers: [{ choices: ["Redis"], text: "we run it already" }],
      });
      while (!fake.sessions[0]!.sent.some((sent) => sent.includes("Answer: Redis"))) {
        yield* Effect.sleep(Duration.millis(20));
      }
      assert.include(
        fake.sessions[0]!.sent.join("\n"),
        "- Which database should the cache use?\n  Answer: Redis, we run it already",
      );
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });

  it.live("adds a task to the user's list, lists it and takes it off again", () => {
    const fake = makeFakeAdapter("claude");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator;
      yield* orchestrator.createThread({
        title: "Tasks",
        mode: "work",
        cwd: ".",
        lead: { provider: "claude", model: "opus", access: "ask" },
      });
      const client = mcpClient(yield* busOf(fake, 0));
      yield* client.initialize;

      const empty = yield* client.callTool("list_tasks");
      assert.deepStrictEqual(empty?.result?.structuredContent?.tasks, []);

      const added = yield* client.callTool("add_task", {
        title: "  Fix the login page  ",
        note: "After the reporting work is reviewed",
      });
      const task = added?.result?.structuredContent?.task;
      assert.isDefined(task?.id);
      assert.isDefined(task?.updatedAt);
      assert.include(task?.task?.title, "Fix the login page");

      const listed = yield* client.callTool("list_tasks");
      assert.deepStrictEqual(listed?.result?.structuredContent?.tasks, [
        {
          id: task?.id,
          title: "Fix the login page",
          note: "After the reporting work is reviewed",
          createdAt: task?.task?.createdAt,
          updatedAt: task?.updatedAt,
        },
      ]);

      const alike = yield* client.callTool("add_task", { title: "fix the LOGIN page" });
      const second = alike?.result?.structuredContent?.task;
      const doubled = yield* client.callTool("remove_task", { title: "Fix the login page" });
      assert.isTrue(doubled?.result?.isError);
      assert.include(JSON.stringify(doubled?.result?.content), task?.id);

      const removed = yield* client.callTool("remove_task", { id: task?.id });
      const gone = removed?.result?.structuredContent?.removed;
      assert.strictEqual(gone?.id, task?.id);
      assert.isTrue(gone?.task === undefined);

      const missing = yield* client.callTool("remove_task", { title: "Never was" });
      assert.isTrue(missing?.result?.isError);
      assert.include(JSON.stringify(missing?.result?.content), "list_tasks");

      const rest = yield* client.callTool("list_tasks");
      assert.deepStrictEqual(
        rest?.result?.structuredContent?.tasks?.map((kept: { id: string }) => kept.id),
        [second?.id],
      );
    }).pipe(Effect.provide(stack(fake)), Effect.scoped);
  });
});
