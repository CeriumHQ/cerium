import { type ReactNode } from "react";

import { WEB } from "../backend/target.ts";
import { leadOf, modelLabel } from "../backend/view.ts";
import { reachOf } from "../features/account/model.ts";
import { draftModeOf, isNewDraftKey } from "../features/composer/drafts.ts";
import { taskFromIssue } from "../features/tasks/tasks.ts";
import type { PaletteCommand } from "../features/palette/palette.ts";
import { GitHubTabView } from "../features/github/GitHubTab.tsx";
import { githubOfKey, type GitHubTab } from "../features/github/model.ts";
import { IssueViewer } from "../features/issues/IssueViewer.tsx";
import { CloudThreadBar, LoadingThreadBar, NoComputerBar } from "../features/threads/CloudThread.tsx";
import { PreviewDock } from "../features/preview/PreviewDock.tsx";
import { ThreadMark } from "../features/threads/StatusIndicator.tsx";
import { type PaneLeaf } from "../features/split/model.ts";
import { type PaneChrome, type PaneLabel } from "../features/split/SplitView.tsx";
import { FileViewer } from "../features/viewer/FileViewer.tsx";
import { commitFileOfKey, fileOfKey, turnFileOfKey } from "../features/viewer/model.ts";
import { TurnFileView } from "../features/viewer/TurnFileView.tsx";
import { CommitFileView } from "../features/git/history/CommitFileView.tsx";
import { ProviderLogo } from "../components/ProviderLogo.tsx";
import { CrashGuard } from "../features/crash/CrashGuard.tsx";
import { PaneCrash } from "../features/crash/CrashViews.tsx";
import { ThreadPane, type ThreadPaneActions, type ThreadPaneCloud } from "./ThreadPane.tsx";

import type { DrivenMachine } from "../backend/machine.ts";
import type { SoloThread } from "./threadWindow.ts";
import type { WorkspaceSession } from "./useWorkspaceSession.ts";
import type { WorkspaceThreads } from "./useWorkspaceThreads.ts";
import type { WorkspaceTabs } from "./useWorkspaceTabs.ts";
import type { WorkspaceComposer } from "./useWorkspaceComposer.ts";
import type { WorkspacePanels } from "./useWorkspacePanels.ts";
import type { WorkspaceTools } from "./useWorkspaceTools.tsx";
import type { WorkspacePlaces } from "./useWorkspacePlaces.ts";
import type { WorkspacePreview } from "./useWorkspacePreview.tsx";

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function workspacePaneViews({
  driven,
  solo,
  sessionState,
  threads,
  tabView,
  composer,
  panels,
  places,
  tools,
  preview,
  paneActions,
  slashCommands,
  notices,
  aboveComposer,
  onOpenConnection,
}: {
  readonly driven: DrivenMachine | undefined;
  readonly solo: SoloThread | undefined;
  readonly sessionState: WorkspaceSession;
  readonly threads: WorkspaceThreads;
  readonly tabView: WorkspaceTabs;
  readonly composer: WorkspaceComposer;
  readonly panels: WorkspacePanels;
  readonly places: WorkspacePlaces;
  readonly tools: WorkspaceTools;
  readonly preview: WorkspacePreview;
  readonly paneActions: ThreadPaneActions;
  readonly slashCommands: ReadonlyArray<PaletteCommand>;
  readonly notices: ReactNode;
  /** Over the open thread's message box, such as the pill to the next thread waiting. */
  readonly aboveComposer?: ReactNode;
  /** Opens what the window knows of the open thread's connection, from its box's machine chip. */
  readonly onOpenConnection?: (() => void) | undefined;
}) {
  const { current, mode, openDraft, defaultFolder, projects } = sessionState;
  const { resolve, drivenId, nameOf, deviceOf, available, models, projectOf } = threads;
  const { tabs, openOn, startNew, startThreadFrom, openThreadById, worktreesOk } = tabView;
  const { messageBox, routedDraftKey, onPaneHandles } = composer;
  const { inspectedAgent, setInspectedAgent } = panels;
  const { openTask, openCapturedTask } = places;
  const { terminal, setupRun, issuesOk, githubOk, openGitHubIn, openerIn } = tools;
  /**
   * Where a thread can't take messages here, what shows in place of its message box: only where
   * nothing sent could ever arrive. A machine that's only away keeps the box, whose messages wait.
   */
  const barFor = ({ cloud, loading }: ReturnType<typeof resolve>, lead: boolean): ReactNode => {
    if (WEB && driven === undefined && !cloud) return <NoComputerBar />;
    if (loading) return <LoadingThreadBar />;
    if (cloud === undefined) return undefined;
    const device = deviceOf(cloud.machine);
    if (device !== undefined && reachOf(device).kind === "outdated") {
      return <CloudThreadBar machine={nameOf(cloud.machine)} onStartNew={startNew} />;
    }
    return lead ? undefined : <LoadingThreadBar />;
  };
  /** A thread read from the cloud copy, with how its machine stands. */
  const cloudOf = (cloud: NonNullable<ReturnType<typeof resolve>["cloud"]>): ThreadPaneCloud => {
    const device = deviceOf(cloud.machine);
    const reachable = device !== undefined && reachOf(device).kind === "reachable";
    const own = cloud.machine === drivenId;
    return {
      machine: cloud.machine,
      name: nameOf(cloud.machine),
      overview: cloud.overview,
      driven: own,
      local: !WEB && cloud.machine === threads.thisComputer,
      state: own ? (reachable ? "reconnecting" : "offline") : "cloud",
      // Another machine that answers can open its live thread here.
      ...(device !== undefined && !own && reachable
        ? { onOpen: () => openOn(device, cloud.overview.thread.id) }
        : {}),
    };
  };
  /** A pane showing the thread, or the thread not started yet, `key`. */
  const threadPane = (key: string, focused: boolean, resolved: ReturnType<typeof resolve>) => {
    const lead = resolved.shown ? leadOf(resolved.shown.agents) !== undefined : false;
    // A thread's own window keeps them with its thread, whichever pane has the focus.
    const opened = key === (solo?.id ?? current);
    const paneDraftKey = isNewDraftKey(key) ? key : opened ? openDraft : key;
    const paneMode = resolved.shown?.thread.mode ?? (isNewDraftKey(key) ? draftModeOf(key) : mode);
    return (
      <ThreadPane
        inspectedAgent={inspectedAgent}
        onLeaveAgent={() => setInspectedAgent(undefined)}
        onOpenTask={openTask}
        onAddTask={openCapturedTask}
        mode={paneMode}
        selected={resolved.listed}
        cloud={resolved.cloud ? cloudOf(resolved.cloud) : undefined}
        loading={resolved.loading}
        draftKey={paneDraftKey}
        folder={defaultFolder}
        projects={projects}
        available={available}
        worktrees={worktreesOk}
        github={githubOk}
        bar={barFor(resolved, lead)}
        // The window's notices and its terminal go with the open thread.
        {...(opened ? { notices, drawer: terminal.drawer, aboveComposer, onOpenConnection } : {})}
        {...(opened && setupRun !== undefined ? { setup: setupRun } : {})}
        focused={focused}
        paneKey={key}
        onHandles={onPaneHandles}
        actions={paneActions}
        slashCommands={slashCommands}
      />
    );
  };
  /**
   * What a pane shows, which takes only its own pane down if it throws while drawing. The guard isn't
   * keyed by the tab, so a thread pane stays mounted, with the threads it keeps drawn, as tabs switch.
   */
  const paneContent = (key: string, focused: boolean, chrome?: PaneChrome) => {
    const resolved = resolve(key);
    return (
      <CrashGuard resetKey={key} fallback={PaneCrash}>
        <PreviewDock preview={preview.paneFor(resolved)}>
          {paneView(key, focused, resolved, chrome)}
        </PreviewDock>
      </CrashGuard>
    );
  };
  const paneView = (
    key: string,
    focused: boolean,
    resolved: ReturnType<typeof resolve>,
    chrome?: PaneChrome,
  ) => {
    const github = githubOfKey(key);
    if (github !== undefined) {
      return (
        <GitHubTabView
          onOpenThread={openThreadById}
          key={key}
          tab={github}
          worktrees={worktreesOk}
          onStartThread={({ text, worktree, workspace }) =>
            startThreadFrom({ folder: github.root, text, worktree, ...(workspace ? { workspace } : {}) })
          }
          {...(issuesOk
            ? {
                issue: (tab: GitHubTab, pane: PaneChrome | undefined) => (
                  <IssueViewer
                    cwd={tab.root}
                    number={tab.number}
                    onClose={() => tabs.actions.onClose([key])}
                    onStartThread={(text) => startThreadFrom({ folder: tab.root, text })}
                    onAddTask={(issue) => openCapturedTask(taskFromIssue(issue, projectOf(tab.root)))}
                    onOpenPull={(number) => openGitHubIn(tab.root, "pr", number)}
                    pane={pane}
                  />
                ),
              }
            : {})}
          onClose={() => tabs.actions.onClose([key])}
          pane={chrome}
        />
      );
    }
    const commit = commitFileOfKey(key);
    if (commit !== undefined) {
      return (
        <CommitFileView
          key={key}
          root={commit.root}
          sha={commit.sha}
          path={commit.path}
          from={commit.from}
          onClose={() => tabs.actions.onClose([key])}
          pane={chrome}
        />
      );
    }
    const turn = turnFileOfKey(key);
    if (turn !== undefined) {
      return (
        <TurnFileView
          key={key}
          tab={turn}
          onClose={() => tabs.actions.onClose([key])}
          pane={chrome}
          messageBox={messageBox}
          draftKey={routedDraftKey}
        />
      );
    }
    const file = fileOfKey(key);
    if (file === undefined) return threadPane(key, focused, resolved);
    return (
      <FileViewer
        key={key}
        root={file.root}
        path={file.path}
        messageBox={messageBox}
        draftKey={routedDraftKey}
        onOpenFile={openerIn(file.root)}
        onClose={() => tabs.actions.onClose([key])}
        pane={chrome}
      />
    );
  };

  /** What a pane's header calls what it shows. */
  const paneLabel = (leaf: PaneLeaf): PaneLabel => {
    const tab = tabs.tabs.find((each) => each.key === leaf.key);
    const file = fileOfKey(leaf.key) ?? commitFileOfKey(leaf.key) ?? turnFileOfKey(leaf.key);
    if (file !== undefined) {
      // The viewer's own header names the file, and is the pane's.
      return { title: baseName(file.path), detail: tab?.project ?? file.path, ownHeader: true };
    }
    const github = githubOfKey(leaf.key);
    if (github !== undefined) {
      // The viewer's own header names the pull request or issue, and is the pane's.
      return {
        title: tab?.title ?? `#${github.number}`,
        ...(tab?.project ? { detail: tab.project } : {}),
        ownHeader: true,
      };
    }
    const newTitle = isNewDraftKey(leaf.key)
      ? draftModeOf(leaf.key) === "work"
        ? "New thread"
        : "New chat"
      : mode === "work"
        ? "New thread"
        : "New chat";
    if (tab === undefined) return { title: newTitle };
    // Threads side by side often differ only in their model (multi agent), so it leads the detail.
    const shownLead = resolve(leaf.key).shown;
    const lead = shownLead ? leadOf(shownLead.agents) : undefined;
    const detail = [lead ? modelLabel(models, lead.provider, lead.model) : undefined, tab.project]
      .filter((part) => part !== undefined && part !== "")
      .join(" · ");
    return {
      title: tab.title || newTitle,
      ...(detail ? { detail } : {}),
      icon: tab.draft ? undefined : tab.thread ? (
        <ThreadMark thread={tab.thread} unread={tab.unread === true} size="small" />
      ) : tab.provider ? (
        <ProviderLogo provider={tab.provider} size={12} />
      ) : undefined,
    };
  };

  return { paneContent, paneLabel };
}
