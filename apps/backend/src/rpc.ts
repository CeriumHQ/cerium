import { Account, deviceHandlers } from "@cerium/account";
import { newestArtifacts } from "@cerium/artifacts";
import { BrowserHost } from "@cerium/bus";
import { Computer } from "@cerium/computer";
import { previewArtifact } from "@cerium/artifacts/preview";
import type { HarnessAdapter } from "@cerium/harness";
import {
  Adapters,
  Checkpoints,
  Orchestrator,
  ProjectScripts,
  ScriptsError,
  SessionImports,
  UserSettings,
  type EffortDecisionError,
  type OrchestratorError,
  type TeardownFailure,
} from "@cerium/orchestrator";
import {
  LEAD_ROLE,
  REMOVED_IMAGE,
  toolOutputImages,
  withoutImages,
  type AgentEvent,
  type AgentId,
  type HarnessStatus,
  type LiveEventDelivery,
  type ProviderId,
  type SkillInfo,
  type ThreadId,
  type ThreadOverview,
  type ToolImageRef,
} from "@cerium/protocol";
import {
  actionListProblem,
  CeriumError,
  CeriumRpcs,
  HARNESS_PROVIDERS_HEADER,
  MachineRpcs,
  type GitError,
  type GitHubStatus,
  type ListedArtifact,
} from "@cerium/rpc";
import { Store, type StoreError } from "@cerium/store";
import { Cache, Effect, Layer, Option, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";

import { Automations, type AutomationError } from "./automations.ts";
import { OfferedModels } from "./catalog.ts";
import { Repositories, type RepositoryError } from "./clone.ts";
import { watchComputerUse } from "./computerUse.ts";
import { continuations } from "./continuation.ts";
import { parentPort } from "./shell.ts";
import { runDesktopUpdate, watchDesktopUpdates } from "./desktopUpdates.ts";
import { configuredDiscordClientId } from "./discord.ts";
import { Drafts } from "./drafts.ts";
import { EffortRouter } from "./effortRouter.ts";
import { fileDiffOf, Files, resolveInside, type FilesError } from "./files.ts";
import { browseFolders, createFolder, type FolderError } from "./folders.ts";
import { Git } from "./git.ts";
import { parseCheckouts } from "./checkouts.ts";
import { SourceControl } from "./sourceControl.ts";
import { GitBranches, gitBranchHandlers } from "./gitBranches.ts";
import { GitChanges, gitChangesHandlers } from "./gitChanges.ts";
import { GitHub } from "./github.ts";
import { issueHandlers } from "./githubIssues.ts";
import { githubHandlers } from "./githubPulls.ts";
import { History, type HistoryError } from "./history.ts";
import { hubHandlers } from "./hub.ts";
import { Notifications } from "./notify.ts";
import { Projects, type ProjectError } from "./project.ts";
import { Pushes } from "./pushes.ts";
import { Reviews } from "./reviews.ts";
import { newerRelease, Releases } from "./releases.ts";
import { spendReport } from "./spend.ts";
import { Terminals, terminalHandlers } from "./terminal.ts";
import { SCRIPT_LABEL } from "./projectScripts.ts";
import { commandChoice } from "./terminalShell.ts";
import { SubscriptionUsage } from "./usage.ts";
import { Workspace, imageChunks, type WorkspaceError } from "./workspace.ts";

export const RPC_PATH = "/rpc";

const refuse = (
  error:
    | OrchestratorError
    | WorkspaceError
    | ProjectError
    | FilesError
    | FolderError
    | HistoryError
    | RepositoryError
    | GitError
    | StoreError
    | ScriptsError,
) => new CeriumError({ message: error.message });

const refuseDecision = (error: EffortDecisionError) => new CeriumError({ message: error.message });

const refuseAutomation = (error: AutomationError) => new CeriumError({ message: error.message });

/** A snapshot of a folder, as `TurnFilesChanged` names one: a git tree's id. */
const isSnapshot = (id: string) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id);

/** How many matches the `@` list shows. */
const SEARCH_LIMIT = 50;

/** How many commits one page of the History tab lists. */
const COMMIT_PAGE = 50;

/** The tested range viewers before `RPC_VERSION` 20 read in a manifest: one every version is inside. */
const ANY_VERSION = { minimum: "0.0.0", testedMaximum: "99999.0.0" };

/** How many threads the thread search lists. */
const THREAD_SEARCH_LIMIT = 30;

/** How an artifact's fence starts in a message; a longer backtick fence holds the first. */

/** How many messages, and artifacts, the artifacts panel lists for a project. */
const ARTIFACT_MESSAGES = 200;
const ARTIFACT_LIMIT = 120;

/** The artifacts in completed messages given newest first (each once), newest first. */
const listedArtifacts = (messages: ReadonlyArray<AgentEvent>): Array<ListedArtifact> => {
  const completed = new Map<
    string,
    { threadId: AgentEvent["threadId"]; at: number; messageId: string; text: string }
  >();
  for (const { id, threadId, at, payload } of messages) {
    if (payload._tag === "MessageCompleted" && !completed.has(id)) {
      completed.set(id, { threadId, at, messageId: payload.messageId, text: payload.text });
    }
  }
  return newestArtifacts(completed.values(), ARTIFACT_LIMIT).map(({ message, code }) => ({
    threadId: message.threadId,
    messageId: message.messageId,
    at: message.at,
    code,
  }));
};

/** What this machine serves its own UI and, through the relay, other devices. */
export const Handlers = MachineRpcs.toLayer(
  Effect.gen(function* () {
    const account = yield* Account;
    const orchestrator = yield* Orchestrator;
    const adapters = yield* Adapters;
    const settings = yield* UserSettings;
    const workspace = yield* Workspace;
    const files = yield* Files;
    const github = yield* GitHub;
    const gitBranches = yield* GitBranches;
    const gitChanges = yield* GitChanges;
    const drafts = yield* Drafts;
    const history = yield* History;
    const checkpoints = yield* Checkpoints;
    const repositories = yield* Repositories;
    const projects = yield* Projects;
    const terminals = yield* Terminals;
    const scripts = yield* ProjectScripts;
    const store = yield* Store;
    const usage = yield* SubscriptionUsage;
    const releases = yield* Releases;
    const effortRouter = yield* EffortRouter;
    const computer = yield* Computer;
    const computerUse = yield* watchComputerUse(computer, settings);
    const offered = yield* OfferedModels;
    const imports = yield* SessionImports;
    const pushes = yield* Pushes;
    const reviews = yield* Reviews;
    const automations = yield* Automations;
    const hub = yield* hubHandlers;
    const continued = continuations(store, yield* Git, github);
    const checkoutGit = yield* Git;
    const sourceControl = yield* SourceControl;
    const runSync = Effect.runSyncWith(yield* Effect.context<never>());

    /**
     * A harness's status as Settings shows it: with its newest release when that's newer, the command
     * that updates it, and the version verdict viewers before `RPC_VERSION` 20 expect.
     */
    const described = (adapter: HarnessAdapter) => {
      const source = adapter.manifest.releases;
      return Effect.all(
        [
          adapter.probe.pipe(Effect.tap((status) => offered.observe(status))),
          source === undefined ? Effect.succeedNone : releases.latest({ npm: source.npmPackage }),
        ],
        { concurrency: 2 },
      ).pipe(
        Effect.map(([status, latest]): HarnessStatus => {
          if (status._tag === "HarnessMissing") return status;
          const newer = newerRelease(status.version, Option.getOrUndefined(latest));
          return {
            ...status,
            versionStatus: status.versionStatus ?? "supported",
            ...(newer === undefined ? {} : { latestVersion: newer }),
            ...(source?.updateCommand === undefined ? {} : { updateCommand: source.updateCommand }),
          };
        }),
      );
    };

    // Claude only lists its skills from inside a session, which takes a few seconds to start; the
    // list barely changes, so each folder's is kept for a minute. Keyed `provider:cwd`.
    const skills = yield* Cache.make({
      capacity: 32,
      timeToLive: "1 minute",
      lookup: (key: string) => {
        const split = key.indexOf(":");
        const provider = key.slice(0, split) as ProviderId;
        const cwd = key.slice(split + 1);
        const adapter = adapters.get(provider);
        return adapter?.listSkills === undefined
          ? Effect.succeed<ReadonlyArray<SkillInfo>>([])
          : adapter
              .listSkills(cwd)
              .pipe(Effect.mapError((error) => new CeriumError({ message: error.message })));
      },
    });

    const toolImage = ({ threadId, callId, index }: ToolImageRef) =>
      store.findToolCompletion(threadId, callId).pipe(
        Effect.mapError(refuse),
        Effect.flatMap((found) => {
          const payload = Option.getOrUndefined(found)?.payload;
          const image =
            payload?._tag === "ToolCallCompleted" ? toolOutputImages(payload.output)[index] : undefined;
          return image === undefined || image.data === REMOVED_IMAGE
            ? Effect.fail(new CeriumError({ message: "That image isn't in the thread anymore." }))
            : Effect.succeed(image);
        }),
      );

    return MachineRpcs.of({
      WatchDesktopUpdates: () => watchDesktopUpdates(parentPort),
      RunDesktopUpdate: ({ deviceId, command }) =>
        runDesktopUpdate(account.changes, parentPort, deviceId, command),
      SourceControl: ({ threadId, command, refreshCheckout }) =>
        sourceControl.run(threadId, command, refreshCheckout).pipe(Effect.mapError(refuse)),
      RelatedWorkThreads: ({ url }) => sourceControl.related(url).pipe(Effect.mapError(refuse)),
      ListCheckouts: ({ root }) =>
        Effect.gen(function* () {
          const result = yield* checkoutGit.run(root, ["worktree", "list", "--porcelain", "-z"], {
            look: true,
          });
          if (result.code !== 0)
            return yield* new CeriumError({
              message: result.stderr || "Couldn't list the repository's checkouts.",
            });
          return parseCheckouts(result.stdout, yield* orchestrator.listThreads);
        }).pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      ListThreads: () => orchestrator.threadOverviews.pipe(Effect.mapError(refuse)),
      WatchThreadOverviews: () => orchestrator.watchThreadOverviews,
      ThreadState: ({ threadId, view }) => store.threadState(threadId, view).pipe(Effect.mapError(refuse)),
      ThreadHistory: ({ threadId, page }) =>
        orchestrator.threadHistory(threadId, page).pipe(Effect.mapError(refuse)),
      ThreadMessagePage: ({ agentId, before }) =>
        store.messagePage(agentId, before).pipe(Effect.mapError(refuse)),
      ThreadEvents: ({ threadId, withoutImages: lean, streamed }) =>
        orchestrator
          .threadEvents(threadId, { streamed: streamed === true, withoutImages: lean === true })
          .pipe(
            Effect.map((events) => (lean === true ? events.map(withoutImages) : events)),
            Effect.mapError(refuse),
          ),
      ToolImage: toolImage,
      ImageChunks: (source) =>
        "path" in source
          ? workspace.readImageChunks(source.path).pipe(Stream.mapError(refuse))
          : Stream.unwrap(toolImage(source).pipe(Effect.map(imageChunks))),
      WatchEvents: () => orchestrator.events.pipe(Stream.map(withoutImages)),
      WatchActivity: (_, { headers }) =>
        (headers["cerium-activity"] === "without-tools"
          ? orchestrator.watchActivityWithoutTools
          : orchestrator.watchActivity
        ).pipe(Stream.map(leanDelivery)),
      WatchThreadEvents: ({ threadId }) =>
        orchestrator.watchThreadEvents(threadId).pipe(Stream.mapArray(coalesceLeanDeliveries)),
      ListPastSessions: () => imports.list.pipe(Effect.mapError(refuse)),
      // The folders of the work threads that come in to the inbox join the projects the composer offers.
      ImportSessions: ({ sessions, access, archiveBefore }) =>
        imports
          .importSessions(sessions, { access, ...(archiveBefore === undefined ? {} : { archiveBefore }) })
          .pipe(
            Effect.tap((threads) =>
              Effect.forEach(
                new Set(
                  threads.flatMap((thread) =>
                    thread.mode === "work" && thread.cwd !== undefined && thread.archivedAt === undefined
                      ? [thread.cwd]
                      : [],
                  ),
                ),
                (folder) => projects.save(folder).pipe(Effect.ignore),
                { discard: true },
              ),
            ),
            Effect.mapError(refuse),
          ),
      // A work thread's folder joins the projects the composer offers, as the one used last: the
      // project's own, for a thread in a worktree.
      CreateThread: (payload) =>
        orchestrator.createThread(payload).pipe(
          Effect.tap(({ thread }) => {
            const folder = thread.worktree?.project ?? thread.cwd;
            return thread.mode === "work" && folder !== undefined
              ? projects.save(folder).pipe(Effect.ignore)
              : Effect.void;
          }),
          Effect.mapError(refuse),
        ),
      PreviewForkThread: (payload) => orchestrator.previewForkThread(payload).pipe(Effect.mapError(refuse)),
      ForkThread: (payload) => orchestrator.forkThread(payload).pipe(Effect.mapError(refuse)),
      MoveChatToWork: (payload) => orchestrator.moveChatToWork(payload).pipe(Effect.mapError(refuse)),
      SendMessage: ({ agentId, text, attachments, mentions }) =>
        orchestrator
          .sendUserMessage(agentId, text, {
            ...(attachments ? { attachments } : {}),
            ...(mentions ? { mentions } : {}),
          })
          .pipe(Effect.mapError(refuse)),
      EditMessage: ({ agentId, messageId, text, attachments, mentions }) =>
        orchestrator
          .editMessage(agentId, messageId, text, {
            ...(attachments ? { attachments } : {}),
            ...(mentions ? { mentions } : {}),
          })
          .pipe(Effect.mapError(refuse)),
      PreviewRestore: ({ agentId, messageId }) =>
        orchestrator.previewRestore(agentId, messageId).pipe(Effect.mapError(refuse)),
      RevertTurnFiles: ({ agentId, turnId, direction, paths }) =>
        orchestrator.revertTurn(agentId, turnId, direction, paths).pipe(Effect.mapError(refuse)),
      RestoreBefore: ({ agentId, messageId }) =>
        orchestrator.restoreBefore(agentId, messageId).pipe(Effect.mapError(refuse)),
      SwitchModel: ({ agentId, model, effort, autoEffort, speed }) =>
        orchestrator
          .switchModel(agentId, {
            model,
            ...(effort ? { effort } : {}),
            ...(autoEffort === undefined ? {} : { autoEffort }),
            ...(speed ? { speed } : {}),
          })
          .pipe(Effect.mapError(refuse)),
      HandOffLead: ({ agentId, provider, model, effort, autoEffort, speed }) =>
        orchestrator
          .handOffLead(agentId, {
            provider,
            model,
            ...(effort ? { effort } : {}),
            ...(autoEffort ? { autoEffort } : {}),
            ...(speed ? { speed } : {}),
          })
          .pipe(Effect.mapError(refuse)),
      // A mirror of the window's tasks (the rail's Tasks) for the agents' tools to read and match.
      SyncUserTasks: ({ tasks }) => orchestrator.syncUserTasks(tasks).pipe(Effect.mapError(refuse)),
      RespondToPermission: ({ agentId, requestId, decision, scope }) =>
        orchestrator
          .respondToPermission(agentId, requestId, { decision, scope })
          .pipe(Effect.mapError(refuse)),
      AnswerQuestion: ({ agentId, requestId, response }) =>
        orchestrator.answerQuestion(agentId, requestId, response).pipe(Effect.mapError(refuse)),
      ResolveSpawnApproval: ({ requestId, decision, replacement }) =>
        orchestrator
          .resolveSpawnApproval(requestId, { decision, ...(replacement ? { replacement } : {}) })
          .pipe(Effect.mapError(refuse)),
      InterruptAgent: ({ agentId, includeChildren }) =>
        orchestrator
          .interruptAgent(agentId, includeChildren === undefined ? {} : { includeChildren })
          .pipe(Effect.mapError(refuse)),
      SteerAgent: ({ agentId }) => orchestrator.steerAgent(agentId).pipe(Effect.mapError(refuse)),
      CompactAgent: ({ agentId }) => orchestrator.compactAgent(agentId).pipe(Effect.mapError(refuse)),
      StopBackgroundTask: ({ agentId, taskId }) =>
        orchestrator.stopBackgroundTask(agentId, taskId).pipe(Effect.mapError(refuse)),
      SuggestFollowup: ({ threadId, agentId, afterSeq }) =>
        orchestrator.suggestFollowup(threadId, agentId, afterSeq).pipe(Effect.mapError(refuse)),
      AskSideQuestion: ({ agentId, question, earlier }) =>
        orchestrator.askSideQuestion(agentId, question, earlier ?? []).pipe(Effect.mapError(refuse)),
      WithdrawMessage: ({ agentId, messageId }) =>
        orchestrator.withdrawMessage(agentId, messageId).pipe(Effect.mapError(refuse)),
      StopAgent: ({ agentId }) => orchestrator.stopAgent(agentId).pipe(Effect.mapError(refuse)),
      StopThread: ({ threadId }) => orchestrator.stopThread(threadId).pipe(Effect.mapError(refuse)),
      RenameThread: ({ threadId, title }) =>
        orchestrator.renameThread(threadId, title).pipe(Effect.mapError(refuse)),
      SetThreadArchived: ({ threadId, archived, discardWork }) => {
        // A teardown that failed is told with the thread: the archiving went on without it.
        let teardown: TeardownFailure | undefined;
        return orchestrator
          .setThreadArchived(threadId, archived, {
            ...(discardWork === undefined ? {} : { discardWork }),
            onTeardownFailed: (failure) => {
              teardown = failure;
            },
          })
          .pipe(
            Effect.map((thread) => (teardown === undefined ? thread : { ...thread, teardown })),
            Effect.mapError(refuse),
          );
      },
      // The brief is read before the old thread lets go of its worktree, which changes nothing in it.
      ContinueThread: ({ threadId }) =>
        Effect.gen(function* () {
          const brief = yield* continued.briefFor(threadId);
          const started = yield* orchestrator.continueThread(threadId);
          return { ...started, brief };
        }).pipe(Effect.mapError(refuse)),
      SetThreadLater: ({ threadId, until }) =>
        orchestrator.setThreadLater(threadId, until).pipe(Effect.mapError(refuse)),
      SetThreadOnLimit: ({ threadId, policy }) =>
        orchestrator.setThreadOnLimit(threadId, policy).pipe(Effect.mapError(refuse)),
      // A deleted thread's terminals end with it.
      DeleteThread: ({ threadId, discardWork }) => {
        let teardown: TeardownFailure | undefined;
        return orchestrator
          .deleteThread(threadId, {
            ...(discardWork === undefined ? {} : { discardWork }),
            onTeardownFailed: (failure) => {
              teardown = failure;
            },
          })
          .pipe(
            Effect.tap(() => terminals.closeThread(threadId)),
            Effect.map(() => teardown),
            Effect.mapError(refuse),
          );
      },
      WorktreeChanges: ({ threadId }) => orchestrator.worktreeChanges(threadId).pipe(Effect.mapError(refuse)),
      SearchThreads: ({ query, mode }) =>
        store.searchMessages(query, { mode, limit: THREAD_SEARCH_LIMIT }).pipe(Effect.mapError(refuse)),
      HarnessStatuses: (_, { headers }) => {
        // Earlier viewers decode the entire array strictly and only recognize the original five.
        const known = new Set(
          (headers[HARNESS_PROVIDERS_HEADER] ?? "claude,codex,muse,cursor,opencode").split(","),
        );
        return Effect.forEach(
          [...adapters.values()].filter((adapter) => known.has(adapter.provider)),
          (adapter) => Effect.option(described(adapter)),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((statuses) => statuses.flatMap(Option.toArray)));
      },
      // Viewers before `RPC_VERSION` 20 read a tested range, which no version falls outside.
      HarnessManifests: () =>
        Effect.succeed(
          [...adapters.values()].map((adapter) => ({ ...adapter.manifest, harnessVersion: ANY_VERSION })),
        ),
      WatchSubscriptionUsage: () => usage.watch,
      SpendReport: ({ edges }) =>
        Effect.gen(function* () {
          if (edges.some((edge, index) => index > 0 && edge <= edges[index - 1]!)) {
            return yield* new CeriumError({ message: "The report's edges must ascend." });
          }
          const [events, agents, threads] = yield* Effect.all([
            store.listSpendEvents(edges[0]!, edges.at(-1)!),
            store.listAllAgents,
            store.listThreads,
          ]);
          return spendReport({ events, agents, threads, edges });
        }).pipe(Effect.mapError((error) => (error instanceof CeriumError ? error : refuse(error)))),
      LoginHarness: ({ provider }) =>
        Stream.unwrap(
          Effect.fromNullishOr(adapters.get(provider)?.login).pipe(
            Effect.mapError(
              () => new CeriumError({ message: `${provider} has no sign-in Cerium can start.` }),
            ),
          ),
        ).pipe(
          Stream.tap((step) => (step._tag === "SignedIn" ? offered.invalidate(provider) : Effect.void)),
          Stream.mapError((error) => new CeriumError({ message: error.message })),
        ),
      RunHarnessCommand: ({ provider, action, size }) =>
        Effect.gen(function* () {
          const adapter = adapters.get(provider);
          if (adapter === undefined) {
            return yield* new CeriumError({ message: `No ${provider} adapter is installed.` });
          }
          const status = yield* adapter.probe.pipe(
            Effect.mapError((error) => new CeriumError({ message: error.message })),
          );
          if (status._tag === "HarnessMissing") {
            return yield* new CeriumError({ message: status.installHint });
          }
          const command =
            action === "login"
              ? status.auth._tag === "LoggedOut"
                ? status.auth.loginCommand
                : undefined
              : (status.updateCommand ?? adapter.manifest.releases?.updateCommand);
          if (command === undefined) {
            return yield* new CeriumError({
              message:
                action === "login"
                  ? "That harness is signed in, or signs in another way."
                  : "That harness has no update command Cerium can run.",
            });
          }
          return yield* terminals
            .run(
              `${provider}:${action}`,
              commandChoice(process.platform, status.executablePath, command),
              size,
              () => runSync(offered.invalidate(provider)),
            )
            .pipe(Effect.mapError((error) => new CeriumError({ message: error.message })));
        }),
      ListModels: ({ provider }) =>
        offered.list(provider).pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      SearchWorkspace: ({ cwd, query }) =>
        workspace.search(cwd, query, SEARCH_LIMIT).pipe(Effect.mapError(refuse)),
      ListSkills: ({ provider, cwd }) => Cache.get(skills, `${provider}:${cwd ?? homedir()}`),
      SaveAttachment: ({ name, mediaType, data }) =>
        workspace.saveAttachment(name, mediaType, data).pipe(Effect.mapError(refuse)),
      RenderArtifact: ({ html, width, mode, variables }) =>
        Effect.tryPromise({
          try: () =>
            previewArtifact({ html, width, mode, theme: { mode, variables }, scale: 2, standalone: true }),
          catch: (cause) =>
            new CeriumError({
              message: cause instanceof Error ? cause.message : "Couldn't draw the artifact.",
            }),
        }).pipe(
          Effect.map(({ png }) => ({ mediaType: "image/png", data: Buffer.from(png).toString("base64") })),
        ),
      ListArtifacts: ({ folder }) =>
        Effect.gen(function* () {
          const threadIds: Array<ThreadId> = [];
          const leads: Array<AgentId> = [];
          for (const { thread, agents } of yield* orchestrator.threadOverviews) {
            if (thread.archivedAt !== undefined || (thread.worktree?.project ?? thread.cwd) !== folder)
              continue;
            threadIds.push(thread.id);
            for (const agent of agents) {
              if (agent.role === LEAD_ROLE) leads.push(agent.id);
            }
          }
          const messages = yield* store.listArtifactMessages(threadIds, leads, ARTIFACT_MESSAGES);
          return listedArtifacts(messages);
        }).pipe(Effect.mapError(refuse)),
      ReadImage: ({ path }) => workspace.readImage(path).pipe(Effect.mapError(refuse)),
      ListFiles: ({ root, dir }) => files.list(root, dir).pipe(Effect.mapError(refuse)),
      FileStatuses: ({ root }) => files.statuses(root).pipe(Effect.mapError(refuse)),
      ReadFile: ({ root, path, streamMedia }) =>
        files.read(root, path, streamMedia).pipe(Effect.mapError(refuse)),
      ReadFileBytes: ({ root, path, range }) =>
        files.readBytes(root, path, range).pipe(Stream.mapError(refuse)),
      DiffFile: ({ root, path, from, context }) =>
        files.diff(root, path, from, context).pipe(Effect.mapError(refuse)),
      CommitHistory: ({ root, query, offset, limit }) =>
        history
          .commits(root, {
            ...(query === undefined ? {} : { query }),
            offset: offset ?? 0,
            limit: limit ?? COMMIT_PAGE,
          })
          .pipe(Effect.mapError(refuse)),
      CommitDetail: ({ root, sha }) => history.detail(root, sha).pipe(Effect.mapError(refuse)),
      TurnDiffFile: ({ root, before, after, path, context }) =>
        !isSnapshot(before) || !isSnapshot(after) || resolveInside(root, path) === undefined
          ? Effect.fail(new CeriumError({ message: "That isn't a file a turn changed." }))
          : checkpoints.diff(root, before, after, path, context ?? 3).pipe(
              Effect.map((stdout) => fileDiffOf(stdout, false)),
              Effect.mapError((error) => new CeriumError({ message: error.message })),
            ),
      CommitDiffFile: ({ root, sha, path, from, context }) =>
        history.diff(root, sha, path, from, context).pipe(Effect.mapError(refuse)),
      CloneRepository: ({ url, folder }) => repositories.clone(url, folder).pipe(Stream.mapError(refuse)),
      InitRepository: ({ root }) => repositories.init(root).pipe(Effect.mapError(refuse)),
      WatchFiles: ({ root }) => files.watch(root).pipe(Stream.mapError(refuse)),
      ListProjects: () => projects.list.pipe(Effect.mapError(refuse)),
      SaveProject: ({ path }) => projects.save(path).pipe(Effect.mapError(refuse)),
      RemoveProject: ({ path }) => projects.remove(path).pipe(Effect.mapError(refuse)),
      BrowseFolders: ({ path }) => browseFolders(path).pipe(Effect.mapError(refuse)),
      CreateFolder: ({ parent, name }) => createFolder(parent, name).pipe(Effect.mapError(refuse)),
      ProjectScripts: ({ project }) => scripts.resolve(project).pipe(Effect.mapError(refuse)),
      SetProjectScripts: ({ path, setup, run, teardown, actions }) =>
        Effect.gen(function* () {
          const problem = actions == null ? undefined : actionListProblem(actions);
          if (problem !== undefined) return yield* new CeriumError({ message: problem });
          yield* store
            .writeProjectScripts(path, {
              ...(setup === undefined ? {} : { setup }),
              ...(run === undefined ? {} : { run }),
              ...(teardown === undefined ? {} : { teardown }),
              ...(actions === undefined
                ? {}
                : {
                    actions:
                      actions?.map((each) => ({ name: each.name.trim(), command: each.command.trim() })) ??
                      null,
                  }),
            })
            .pipe(Effect.mapError(refuse));
        }),
      WriteProjectScriptsFile: ({ path, setup, run, teardown, actions }) =>
        scripts
          .writeFile({ project: path, setup, run, ...(teardown === undefined ? {} : { teardown }), actions })
          .pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      RunProjectAction: ({ threadId, name, size }) =>
        Effect.gen(function* () {
          const thread = Option.getOrUndefined(
            yield* store.getThread(threadId).pipe(Effect.mapError(refuse)),
          );
          if (thread === undefined || thread.mode !== "work" || thread.cwd === undefined) {
            return yield* new CeriumError({
              message: "Only a work thread has a project its actions run in.",
            });
          }
          const action = yield* scripts
            .startAction({
              name,
              threadId,
              project: thread.worktree?.project ?? thread.cwd,
              cwd: thread.cwd,
              size,
            })
            .pipe(Effect.mapError((error) => new CeriumError({ message: error.message })));
          const own = (yield* terminals.list).findLast(
            (info) => info.threadId === threadId && info.script === action.name,
          );
          return own === undefined
            ? yield* new CeriumError({ message: "The terminal closed as it opened." })
            : own;
        }),
      RunProjectScript: ({ threadId, kind, size }) =>
        Effect.gen(function* () {
          const thread = Option.getOrUndefined(
            yield* store.getThread(threadId).pipe(Effect.mapError(refuse)),
          );
          if (thread === undefined || thread.mode !== "work" || thread.cwd === undefined) {
            return yield* new CeriumError({
              message: "Only a work thread has a project its scripts run in.",
            });
          }
          const started = yield* scripts
            .start({
              kind,
              threadId,
              project: thread.worktree?.project ?? thread.cwd,
              cwd: thread.cwd,
              size,
            })
            .pipe(Effect.mapError((error) => new CeriumError({ message: error.message })));
          if (started === undefined) {
            return yield* new CeriumError({
              message: `No ${kind} command is set for this project. Set one in Settings → Git & GitHub.`,
            });
          }
          const label = SCRIPT_LABEL[kind];
          const own = (yield* terminals.list).findLast(
            (info) => info.threadId === threadId && info.script === label,
          );
          return own === undefined
            ? yield* new CeriumError({ message: "The terminal closed as it opened." })
            : own;
        }),
      GitBranch: ({ cwd }) => projects.branch(cwd).pipe(Effect.map((branch) => (branch ? { branch } : {}))),
      ProjectIcon: ({ cwd }) => projects.icon(cwd).pipe(Effect.map((icon) => (icon ? { icon } : {}))),
      Settings: () => settings.get,
      UpdateSettings: (patch) => settings.update(patch).pipe(Effect.mapError(refuse)),
      EffortRouterStatus: () => effortRouter.status.pipe(Effect.mapError(refuseDecision)),
      RemoveEffortRouterKey: () => effortRouter.remove.pipe(Effect.mapError(refuseDecision)),
      WatchComputerUse: () => computerUse,
      InstallComputerUse: () =>
        computer.install.pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      OpenComputerPermissions: () =>
        computer.openPermissionGuide.pipe(
          Effect.mapError((error) => new CeriumError({ message: error.message })),
        ),
      StopComputerUse: ({ threadId }) => computer.stop(threadId),
      ...terminalHandlers(terminals),
      WatchAutomations: () => automations.watch,
      SaveAutomation: ({ id, input }) => automations.save(id, input).pipe(Effect.mapError(refuseAutomation)),
      PauseAutomation: ({ id, paused }) =>
        automations.pause(id, paused).pipe(Effect.mapError(refuseAutomation)),
      DeleteAutomation: ({ id }) => automations.remove(id).pipe(Effect.mapError(refuseAutomation)),
      RunAutomation: ({ id }) => automations.runNow(id).pipe(Effect.mapError(refuseAutomation)),
      WatchPushes: ({ threadId }) => pushes.watch(threadId),
      PushAction: ({ pushId, action }) =>
        pushes
          .act(pushId, action)
          .pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      WatchReviews: ({ threadId }) => reviews.watch(threadId),
      StartReview: ({ threadId, target, reviewer }) =>
        reviews
          .start(threadId, target, reviewer)
          .pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      ResolveReviewFinding: ({ reviewId, findingId, state }) =>
        reviews
          .resolve(reviewId, findingId, state)
          .pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      StopReview: ({ reviewId }) =>
        reviews.stop(reviewId).pipe(Effect.mapError((error) => new CeriumError({ message: error.message }))),
      ...gitBranchHandlers(gitBranches),
      ...gitChangesHandlers(gitChanges, drafts),
      ...githubHandlers(github, drafts),
      GitHubStatus: () =>
        github.status.pipe(
          Effect.flatMap((status): Effect.Effect<GitHubStatus> =>
            status._tag === "GhMissing"
              ? Effect.succeed(status)
              : releases.latest({ github: "cli/cli" }).pipe(
                  Effect.map((latest) => {
                    const newer = newerRelease(status.version, Option.getOrUndefined(latest));
                    return {
                      ...status,
                      versionStatus: "supported" as const,
                      ...(newer === undefined ? {} : { latestVersion: newer }),
                    };
                  }),
                ),
          ),
        ),
      ...issueHandlers(github, drafts),
      ...hub,
    });
  }),
);

const leanDelivery = (delivery: LiveEventDelivery): LiveEventDelivery =>
  delivery._tag === "Event" && delivery.event !== undefined
    ? { _tag: "Event", event: withoutImages(delivery.event) }
    : delivery;

/** Strips large images and coalesces adjacent contiguous streaming deltas queued in one chunk. */
const coalesceLeanDeliveries = (
  chunk: readonly [LiveEventDelivery, ...Array<LiveEventDelivery>],
): readonly [LiveEventDelivery, ...Array<LiveEventDelivery>] => {
  const first = leanDelivery(chunk[0]);
  if (chunk.length === 1) return [first];
  const out: [LiveEventDelivery, ...Array<LiveEventDelivery>] = [first];
  for (let i = 1; i < chunk.length; i++) {
    const next = leanDelivery(chunk[i]!);
    const prev = out[out.length - 1]!;
    if (
      prev._tag === "Event" &&
      prev.event !== undefined &&
      next._tag === "Event" &&
      next.event !== undefined
    ) {
      const pp = prev.event.payload;
      const np = next.event.payload;
      if (
        prev.event.agentId === next.event.agentId &&
        prev.event.threadId === next.event.threadId &&
        (pp._tag === "MessageDelta" || pp._tag === "ReasoningDelta") &&
        np._tag === pp._tag &&
        pp.messageId === np.messageId &&
        pp.offset !== undefined &&
        np.offset !== undefined &&
        pp.offset + pp.text.length === np.offset
      ) {
        out[out.length - 1] = {
          _tag: "Event",
          event: {
            ...next.event,
            payload: { ...pp, text: pp.text + np.text },
          },
        };
        continue;
      }
    }
    out.push(next);
  }
  return out;
};

/** Whether this machine's agents are working, tracked incrementally from overview updates. */
const working = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator;
  const busyThreads = new Set<ThreadId>();
  const isBusyOverview = (overview: ThreadOverview) =>
    overview.agents.some((agent) => agent.state === "running" || agent.state === "queued");
  return orchestrator.watchThreadOverviews.pipe(
    Stream.map((update) => {
      if (update._tag === "Reset") {
        busyThreads.clear();
        for (const overview of update.threads) {
          if (isBusyOverview(overview)) busyThreads.add(overview.thread.id);
        }
      } else {
        for (const id of update.removed) busyThreads.delete(id);
        for (const overview of update.threads) {
          if (isBusyOverview(overview)) busyThreads.add(overview.thread.id);
          else busyThreads.delete(overview.thread.id);
        }
      }
      return busyThreads.size > 0;
    }),
    Stream.changes,
  );
});

/**
 * What this machine answers its own UI about itself: its account, the account's threads, its work
 * and what its threads need the user for.
 */
const DeviceHandlers = deviceHandlers({
  discordPresenceAvailable: configuredDiscordClientId() !== undefined,
  overviews: Effect.map(Orchestrator, (orchestrator) => orchestrator.watchThreadOverviews),
  working,
  notifications: Effect.gen(function* () {
    return (yield* Notifications).told;
  }),
  saveEffortRouterKey: Effect.gen(function* () {
    const router = yield* EffortRouter;
    return (key: string) => router.save(key).pipe(Effect.mapError(refuseDecision));
  }),
  // The desktop shell hosts the browser its threads' agents drive through the bus.
  browser: Effect.service(BrowserHost),
});

const sameSecret = (given: string, expected: string) =>
  given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));

/**
 * Only the UI holding this launch's token may connect. Browsers can't set WebSocket headers, so the
 * token travels in the query string; the check happens before the upgrade.
 */
export const requireToken = (token: string) =>
  HttpRouter.middleware((httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const given = new URL(request.url, "http://localhost").searchParams.get("token") ?? "";
      if (!sameSecret(given, token)) return HttpServerResponse.empty({ status: 401 });
      return yield* httpEffect;
    }),
  ).layer;

/**
 * The UI's RPC endpoint. Requires the Orchestrator, Adapters, UserSettings, Workspace, Files, Projects,
 * Account, CloudThreads and an HttpRouter.
 */
export const rpcRoutes = (token: string) =>
  RpcServer.layer(CeriumRpcs).pipe(
    Layer.provide(Layer.merge(Handlers, DeviceHandlers)),
    Layer.provide(
      RpcServer.layerProtocolWebsocket({ path: RPC_PATH }).pipe(Layer.provide(requireToken(token))),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );

/**
 * The RPC server for tunnelled channels: the machine's RPCs, never the
 * device's own, which only its own UI may call. Requires what the handlers do and a `SocketServer`.
 */
export const tunnelRpcServer = RpcServer.layer(MachineRpcs).pipe(
  Layer.provide(Handlers),
  Layer.provide(RpcServer.layerProtocolSocketServer),
  Layer.provide(RpcSerialization.layerJson),
);
