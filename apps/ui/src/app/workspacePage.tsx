import { lazy, Suspense, type ComponentProps } from "react";

import { ScrollArea } from "../components/ui/ScrollArea.tsx";
import type { HandOff } from "../features/tasks/TasksPage.tsx";
import { taskFromIssue } from "../features/tasks/tasks.ts";
import { githubKey, type GitHubTab } from "../features/github/model.ts";
import { AppFrame } from "./AppFrame.tsx";
import { paneClass } from "../components/ui/Pane.tsx";

import type { WorkspaceThreads } from "./useWorkspaceThreads.ts";
import type { WorkspaceTabs } from "./useWorkspaceTabs.ts";
import type { WorkspaceTools } from "./useWorkspaceTools.tsx";
import type { WorkspacePlaces } from "./useWorkspacePlaces.ts";

const AutomationDetail = lazy(() =>
  import("../features/automations/AutomationsPage.tsx").then((m) => ({ default: m.AutomationDetail })),
);
const AutomationList = lazy(() =>
  import("../features/automations/AutomationsPage.tsx").then((m) => ({ default: m.AutomationList })),
);
const AutomationsPage = lazy(() =>
  import("../features/automations/AutomationsPage.tsx").then((m) => ({ default: m.AutomationsPage })),
);
const TaskDetail = lazy(() =>
  import("../features/tasks/TasksPage.tsx").then((m) => ({ default: m.TaskDetail })),
);
const TaskList = lazy(() => import("../features/tasks/TasksPage.tsx").then((m) => ({ default: m.TaskList })));
const TasksPage = lazy(() =>
  import("../features/tasks/TasksPage.tsx").then((m) => ({ default: m.TasksPage })),
);
const GitHubPageEmpty = lazy(() =>
  import("../features/github/GitHubPage.tsx").then((m) => ({ default: m.GitHubPageEmpty })),
);
const GitHubPageList = lazy(() =>
  import("../features/github/GitHubPage.tsx").then((m) => ({ default: m.GitHubPageList })),
);
const GitHubTabView = lazy(() =>
  import("../features/github/GitHubTab.tsx").then((m) => ({ default: m.GitHubTabView })),
);
const IssueViewer = lazy(() =>
  import("../features/issues/IssueViewer.tsx").then((m) => ({ default: m.IssueViewer })),
);

export function workspacePage({
  compact,
  places,
  threads,
  tabView,
  tools,
}: {
  readonly compact: boolean;
  readonly places: WorkspacePlaces;
  readonly threads: WorkspaceThreads;
  readonly tabView: WorkspaceTabs;
  readonly tools: WorkspaceTools;
}): ComponentProps<typeof AppFrame>["page"] {
  const { place } = places;
  const { issuesOk, automationsOk, githubAutomationsOk } = tools;
  // Early return before sorting threads or constructing JSX when viewing threads.
  if (place === undefined || (place === "automations" && !automationsOk)) return undefined;

  const { summaries, available, projectOf } = threads;
  const { startThreadFrom, openThreadById, openSummary, worktreesOk } = tabView;

  if (place === "github") {
    const { githubPick, setGithubPick, githubPane, setGithubPane, openCapturedTask } = places;
    const githubPageMain =
      githubPick === undefined ? (
        <Suspense fallback={null}>
          <GitHubPageEmpty />
        </Suspense>
      ) : (
        <div
          className={`flex h-full flex-col overflow-hidden ${paneClass} max-md:rounded-none max-md:border-0`}
        >
          <Suspense fallback={null}>
            <GitHubTabView
              onOpenThread={openThreadById}
              key={githubKey(githubPick.root, githubPick.kind, githubPick.number)}
              tab={githubPick}
              worktrees={worktreesOk}
              onStartThread={({ text, worktree, workspace }) =>
                startThreadFrom({
                  folder: githubPick.root,
                  text,
                  worktree,
                  ...(workspace ? { workspace } : {}),
                })
              }
              {...(issuesOk
                ? {
                    issue: (tab: GitHubTab) => (
                      <Suspense fallback={null}>
                        <IssueViewer
                          cwd={tab.root}
                          number={tab.number}
                          onClose={() => setGithubPick(undefined)}
                          onStartThread={(text) => startThreadFrom({ folder: tab.root, text })}
                          onAddTask={(issue) => openCapturedTask(taskFromIssue(issue, projectOf(tab.root)))}
                          onOpenPull={(number) => setGithubPick({ root: tab.root, kind: "pr", number })}
                        />
                      </Suspense>
                    ),
                  }
                : {})}
              onClose={() => {
                setGithubPick(undefined);
                setGithubPane("list");
              }}
            />
          </Suspense>
        </div>
      );
    return {
      title: "GitHub",
      list: (
        <Suspense fallback={null}>
          <GitHubPageList
            selected={
              githubPick === undefined
                ? undefined
                : githubKey(githubPick.root, githubPick.kind, githubPick.number)
            }
            onOpen={(tab) => {
              setGithubPick(tab);
              setGithubPane("main");
            }}
            issues={issuesOk}
          />
        </Suspense>
      ),
      main: githubPageMain,
      pane: githubPane,
      onBackToList: () => setGithubPane("list"),
    };
  }

  if (place === "tasks") {
    const { taskPick, setTaskPick, taskProject, setTaskProject, tasksPane, setTasksPane, closeTaskDetail } =
      places;
    const handOff: HandOff = (task) =>
      startThreadFrom({
        taskId: task.id,
        folder: task.folder,
        text: task.note ? `${task.title}\n\n${task.note}` : task.title,
      });
    const taskThreads = {
      threads: new Map(
        summaries.toSorted((a, b) => b.updatedAt - a.updatedAt).map((thread) => [thread.id, thread]),
      ),
      onOpenThread: openThreadById,
    };
    const taskList = (
      <Suspense fallback={null}>
        <TaskList
          selected={taskPick}
          onSelect={(id) => {
            setTaskPick(id);
            setTasksPane("main");
          }}
          onHandOff={handOff}
          project={taskProject}
          onProjectChange={setTaskProject}
          {...taskThreads}
        />
      </Suspense>
    );
    return compact
      ? {
          title: "Tasks",
          list: <ScrollArea className="h-full">{taskList}</ScrollArea>,
          main:
            taskPick === undefined ? null : (
              <Suspense fallback={null}>
                <TaskDetail
                  id={taskPick}
                  onDeleted={() => setTasksPane("list")}
                  onHandOff={handOff}
                  {...taskThreads}
                />
              </Suspense>
            ),
          pane: tasksPane,
          onBackToList: () => setTasksPane("list"),
        }
      : {
          title: "Tasks",
          main: (
            <Suspense fallback={null}>
              <TasksPage
                list={taskList}
                detail={
                  taskPick === undefined ? null : (
                    <TaskDetail
                      id={taskPick}
                      onClose={closeTaskDetail}
                      onDeleted={closeTaskDetail}
                      onHandOff={handOff}
                      {...taskThreads}
                    />
                  )
                }
              />
            </Suspense>
          ),
          pane: "main" as const,
          onBackToList: closeTaskDetail,
        };
  }

  if (place === "automations") {
    const { automationPick, setAutomationPick, automationsPane, setAutomationsPane } = places;
    const openAutomationThread = (threadId: string) => {
      const summary = summaries.find((candidate) => candidate.id === threadId);
      if (summary) openSummary(summary);
    };
    const automationList = (
      <Suspense fallback={null}>
        <AutomationList
          selected={automationPick}
          onSelect={(id) => {
            setAutomationPick(id);
            setAutomationsPane("main");
          }}
          onNew={() => {
            setAutomationPick("new");
            setAutomationsPane("main");
          }}
        />
      </Suspense>
    );
    const automationDetail = (onClose?: () => void) =>
      automationPick === undefined ? null : (
        <Suspense fallback={null}>
          <AutomationDetail
            key={automationPick}
            id={automationPick === "new" ? undefined : automationPick}
            available={available}
            githubOk={githubAutomationsOk}
            {...(onClose ? { onClose } : {})}
            onCreated={setAutomationPick}
            onDeleted={() => {
              setAutomationPick(undefined);
              setAutomationsPane("list");
            }}
            onOpenThread={openAutomationThread}
          />
        </Suspense>
      );
    return compact
      ? {
          title: "Automations",
          list: <ScrollArea className="h-full">{automationList}</ScrollArea>,
          main: automationDetail(),
          pane: automationsPane,
          onBackToList: () => setAutomationsPane("list"),
        }
      : {
          title: "Automations",
          main: (
            <Suspense fallback={null}>
              <AutomationsPage
                list={automationList}
                detail={automationDetail(() => setAutomationPick(undefined))}
              />
            </Suspense>
          ),
          pane: "main" as const,
          onBackToList: () => setAutomationPick(undefined),
        };
  }

  return undefined;
}
