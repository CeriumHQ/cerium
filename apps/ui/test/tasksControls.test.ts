// @vitest-environment happy-dom

import { RegistryContext } from "@effect/atom-react";
import { expect, it } from "@effect/vitest";
import { AtomRegistry } from "effect/reactivity";
import { act, createElement as element } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";

import { TaskList, type HandOff } from "../src/features/tasks/TasksPage.tsx";
import { tasksAtom } from "../src/features/tasks/tasks.ts";

it("adds the task to the selected project and hands it off on Tab", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onHandOff = vi.fn<HandOff>();

  try {
    await act(async () =>
      root.render(
        element(
          RegistryContext,
          { value: registry },
          element(TaskList, {
            selected: undefined,
            onSelect: () => undefined,
            project: "/projects/app",
            onProjectChange: () => undefined,
            threads: new Map(),
            onOpenThread: () => undefined,
            onHandOff,
          }),
        ),
      ),
    );
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Add a task"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Review CI");
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    await act(async () => void input.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(true);
    expect(onHandOff).toHaveBeenCalledExactlyOnceWith({
      id: expect.any(String),
      title: "Review CI",
      folder: "/projects/app",
    });
    const id = onHandOff.mock.calls[0]![0].id;
    expect(registry.get(tasksAtom)[id]?.task).toMatchObject({
      id,
      title: "Review CI",
      folder: "/projects/app",
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    registry.dispose();
    vi.unstubAllGlobals();
  }
});
