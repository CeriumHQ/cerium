import type { SavedPrompt } from "@cerium/protocol";

import type { FeedItem } from "../github/feed.ts";
import type { Task } from "../tasks/tasks.ts";

// What a new thread's empty page offers to start from, under its message box: work Cerium already
// holds, so the first message needn't be written from nothing.

/** One start: what it says, and what it writes into the message box. */
export interface Start {
  readonly key: string;
  readonly kind: "task" | "prompt" | "pull";
  readonly label: string;
  readonly text: string;
  /** The project the thread starts in, when the start belongs to one. */
  readonly folder?: string;
  /** The task linked to the thread once it starts. */
  readonly taskId?: string;
}

/** Where a start belongs and how new it is, for ordering them. */
interface Ranked {
  readonly at: string | undefined;
  readonly time: number;
}

/** Most starts a page offers, and most of each kind. */
const MOST = 5;
const EACH = 2;

/**
 * The starts for a new thread: open tasks not handed to an agent yet, the saved prompts and, for work,
 * the user's pull requests whose checks fail. A task or pull request takes its own project along, so
 * those of the project picked come first; a prompt saved for another project stays out. Newest first
 * within each; chats take only the prompts that aren't tied to a project.
 */
export const startsFor = ({
  mode,
  folder,
  tasks,
  prompts,
  pulls,
}: {
  readonly mode: "work" | "chat";
  readonly folder: string | undefined;
  readonly tasks: ReadonlyArray<Task>;
  readonly prompts: ReadonlyArray<SavedPrompt>;
  readonly pulls: ReadonlyArray<FeedItem>;
}): ReadonlyArray<Start> => {
  const here = (at: string | undefined) => at === undefined || folder === undefined || at === folder;
  /** Those of the project picked first, then the newest. */
  const nearest = (a: Ranked, b: Ranked) => Number(here(b.at)) - Number(here(a.at)) || b.time - a.time;
  const fromTasks: ReadonlyArray<Start> =
    mode === "chat"
      ? []
      : tasks
          .filter((task) => task.doneAt === undefined && (task.threadIds?.length ?? 0) === 0)
          .toSorted((a, b) =>
            nearest({ at: a.folder, time: a.createdAt }, { at: b.folder, time: b.createdAt }),
          )
          .slice(0, EACH)
          .map((task) => ({
            key: `task:${task.id}`,
            kind: "task",
            label: task.title,
            text: task.note ? `${task.title}\n\n${task.note}` : task.title,
            ...(task.folder === undefined ? {} : { folder: task.folder }),
            taskId: task.id,
          }));
  const fromPrompts: ReadonlyArray<Start> = prompts
    .filter((prompt) => (mode === "chat" ? prompt.folder === undefined : here(prompt.folder)))
    .slice(0, EACH)
    .map((prompt) => ({ key: `prompt:${prompt.id}`, kind: "prompt", label: prompt.name, text: prompt.text }));
  const fromPulls: ReadonlyArray<Start> =
    mode === "chat"
      ? []
      : pulls
          .flatMap((item) => (item.kind === "pr" && item.pull.checks === "failing" ? [item] : []))
          .toSorted((a, b) =>
            nearest({ at: a.root, time: a.pull.updatedAt }, { at: b.root, time: b.pull.updatedAt }),
          )
          .slice(0, EACH)
          .map(({ root, repo, pull }) => ({
            key: `pull:${repo}#${pull.number}`,
            kind: "pull",
            label: `Fix checks on #${pull.number}`,
            text: `The checks on ${repo}#${pull.number} (“${pull.title}”, branch ${pull.head}) are failing. Read the failed logs, fix the break and push again.`,
            folder: root,
          }));
  return [...fromPulls, ...fromTasks, ...fromPrompts].slice(0, MOST);
};
