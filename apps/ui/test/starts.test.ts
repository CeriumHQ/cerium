import { describe, expect, it } from "@effect/vitest";

import { startsFor } from "../src/features/composer/starts.ts";
import type { FeedItem } from "../src/features/github/feed.ts";
import type { Task } from "../src/features/tasks/tasks.ts";

const task = (id: string, fields: Partial<Task> = {}): Task => ({ id, title: id, createdAt: 1, ...fields });
const prompt = (id: string, folder?: string) => ({
  id,
  name: id,
  text: `${id} text`,
  createdAt: 1,
  ...(folder === undefined ? {} : { folder }),
});
const pull = (number: number, checks: "failing" | "passing", root = "/q"): FeedItem =>
  ({
    kind: "pr",
    root,
    repo: "me/q",
    pull: { number, title: `PR ${number}`, head: "fix", checks, updatedAt: number },
  }) as unknown as FeedItem;

describe("startsFor", () => {
  it("offers failing pull requests, open tasks no agent has, then prompts, the project picked's first", () => {
    const starts = startsFor({
      mode: "work",
      folder: "/q",
      tasks: [
        task("new", { createdAt: 3, folder: "/q" }),
        task("handed", { threadIds: ["thr"] }),
        task("done", { doneAt: 2 }),
        task("elsewhere", { folder: "/other" }),
        task("anywhere", { createdAt: 2 }),
      ],
      prompts: [prompt("review"), prompt("other", "/other")],
      pulls: [pull(7, "failing"), pull(8, "passing")],
    });
    expect(starts.map((start) => start.key)).toEqual([
      "pull:me/q#7",
      "task:new",
      "task:anywhere",
      "prompt:review",
    ]);
    expect(starts[0]).toMatchObject({ folder: "/q", label: "Fix checks on #7" });
    expect(starts[1]).toMatchObject({ taskId: "new", folder: "/q" });
  });

  it("offers a chat only the prompts tied to no project", () => {
    const starts = startsFor({
      mode: "chat",
      folder: undefined,
      tasks: [task("t")],
      prompts: [prompt("global"), prompt("scoped", "/q")],
      pulls: [pull(7, "failing")],
    });
    expect(starts.map((start) => start.key)).toEqual(["prompt:global"]);
  });
});
