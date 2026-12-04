// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { RegistryContext } from "@effect/atom-react";
import { Context, Effect } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";

interface Call {
  readonly tag: string;
  readonly payload: unknown;
}

vi.mock("../src/backend/client.ts", () => {
  const calls: Array<Call> = [];
  const state: { handler: ((tag: string, payload: unknown) => unknown) | undefined } = {
    handler: undefined,
  };
  const client = (tag: string, payload: unknown) => {
    calls.push({ tag, payload });
    const outcome = state.handler?.(tag, payload);
    return outcome instanceof Promise ? Effect.promise(() => outcome) : Effect.void;
  };
  const runtime = Atom.make(AsyncResult.success(Context.empty()));
  const service = {
    runtime,
    use: (fn: (client: unknown) => unknown) =>
      Effect.suspend(() => {
        const out = fn(client);
        return Effect.isEffect(out) ? (out as Effect.Effect<void>) : Effect.void;
      }),
  };
  return {
    Backend: service,
    LocalBackend: service,
    connectionAtom: Atom.make("connecting"),
    connectionEpochAtom: Atom.make(0),
    localConnectionAtom: Atom.make("connected"),
    __calls: calls,
    __state: state,
  };
});

vi.mock("../src/backend/atoms.ts", () => ({
  accountAtom: Atom.make(AsyncResult.initial()),
  accountTasksAtom: Atom.make(AsyncResult.initial()),
  agentTaskEventsAtom: Atom.make(AsyncResult.initial()),
}));

vi.mock("../src/backend/machine.ts", () => ({
  machineAtom: Atom.make(undefined),
}));

import { accountAtom, accountTasksAtom } from "../src/backend/atoms.ts";
import { connectionAtom, connectionEpochAtom } from "../src/backend/client.ts";
import { TaskSync } from "../src/features/tasks/TaskSync.ts";
import { addTask, tasksAtom } from "../src/features/tasks/tasks.ts";

// The mock above adds these exports; the real module's types don't know them.
const mock = (await import("../src/backend/client.ts")) as unknown as {
  __calls: Array<Call>;
  __state: { handler: ((tag: string, payload: unknown) => unknown) | undefined };
};
const calls = mock.__calls;
const mockState = mock.__state;

const mirrored = () => calls.filter((call: Call) => call.tag === "SyncUserTasks");
const mirroredIds = (index: number) => {
  const call = mirrored()[index];
  if (call === undefined) throw new Error(`no mirror call ${index}`);
  return (call.payload as { tasks: Array<{ id: string }> }).tasks.map((task) => task.id);
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the task mirror", () => {
  let registry: AtomRegistry.AtomRegistry;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    calls.length = 0;
    mockState.handler = undefined;
    registry = AtomRegistry.make();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    registry.dispose();
    vi.unstubAllGlobals();
  });

  const render = async (signedIn = false) => {
    await act(async () =>
      root.render(element(RegistryContext.Provider, { value: registry }, element(TaskSync, { signedIn }))),
    );
  };

  it("mirrors nothing before the machine connects", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    await render();
    await act(tick);
    expect(mirrored()).toEqual([]);
  });

  it("mirrors the list whole on the first connected epoch, once", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    registry.set(connectionAtom, "connected");
    registry.set(connectionEpochAtom, 1);
    await render();
    await vi.waitFor(() => expect(mirrored()).toHaveLength(1));
    expect(mirroredIds(0)).toEqual(["a"]);
    // A wake without a change doesn't send the same list again on the same connection.
    window.dispatchEvent(new Event("online"));
    await act(tick);
    expect(mirrored()).toHaveLength(1);
  });

  it("mirrors the latest list whole again on a new connected epoch", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    registry.set(connectionAtom, "connected");
    registry.set(connectionEpochAtom, 1);
    await render();
    await vi.waitFor(() => expect(mirrored()).toHaveLength(1));
    await act(async () => {
      registry.set(connectionEpochAtom, 2);
    });
    await vi.waitFor(() => expect(mirrored()).toHaveLength(2));
    expect(mirroredIds(1)).toEqual(["a"]);
  });

  it("mirrors a local edit after writing pauses, not before", async () => {
    registry.set(connectionAtom, "connected");
    registry.set(connectionEpochAtom, 1);
    await render();
    await vi.waitFor(() => expect(mirrored()).toHaveLength(1));
    await act(async () => {
      registry.set(tasksAtom, addTask(registry.get(tasksAtom), "second", 2, "b"));
    });
    expect(mirrored()).toHaveLength(1);
    await vi.waitFor(() => expect(mirrored()).toHaveLength(2), { timeout: 2_000 });
    expect(mirroredIds(1)).toEqual(["b"]);
  });

  const signedInAs = (id: string) =>
    AsyncResult.success({
      _tag: "SignedIn",
      account: { id },
      deviceId: "d1",
      connection: "online",
      devices: [],
    }) as never;

  const cloudWith = (tasks: Array<unknown>) => AsyncResult.success({ ready: true, tasks }) as never;

  const saves = () => calls.filter((call) => call.tag === "SaveTasks");

  it("mirrors while signed in, the worker's owner still being the live account", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    registry.set(accountAtom as never, signedInAs("user_a"));
    registry.set(connectionAtom, "connected");
    registry.set(connectionEpochAtom, 1);
    await render(true);
    await vi.waitFor(() => expect(mirrored()).toHaveLength(1));
    expect(mirroredIds(0)).toEqual(["a"]);
  });

  it("never spends the previous account owner's cloud object across a direct switch", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    registry.set(accountAtom as never, signedInAs("user_a"));
    registry.set(accountTasksAtom as never, cloudWith([]));
    await render(true);
    // Owner A's pass sends the dirty local task.
    await vi.waitFor(() => expect(saves()).toHaveLength(1));
    // The account switches straight to B while the watch still yields A's one object.
    await act(async () => {
      registry.set(accountAtom as never, signedInAs("user_b"));
    });
    await act(async () => {
      registry.set(tasksAtom, addTask(registry.get(tasksAtom), "second", 2, "b"));
    });
    // Well past the debounce nothing went out: B's passes see no ready cloud of their own.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });
    expect(saves()).toHaveLength(1);
    // A replacement object under B is B's own: syncing resumes with the list as it stands.
    await act(async () => {
      registry.set(accountTasksAtom as never, cloudWith([]));
    });
    await vi.waitFor(() => expect(saves()).toHaveLength(2), { timeout: 2_000 });
    const payload = saves()[1]!.payload as { tasks: Array<{ id: string }> };
    expect(payload.tasks.map((task) => task.id).sort()).toEqual(["a", "b"]);
  });

  it("cancels a pass in flight for an owner who signs out before it answers", async () => {
    registry.set(tasksAtom, addTask({}, "first", 1, "a"));
    registry.set(accountAtom as never, signedInAs("user_a"));
    registry.set(accountTasksAtom as never, cloudWith([]));
    let answer!: () => void;
    mockState.handler = (tag) =>
      tag === "SaveTasks"
        ? new Promise<void>((resolve) => {
            answer = resolve;
          })
        : undefined;
    await render(true);
    await vi.waitFor(() => expect(saves()).toHaveLength(1));
    // Signing out stops the worker and aborts the pass while its RPC is still waiting.
    await act(async () => {
      registry.set(accountAtom as never, AsyncResult.initial() as never);
    });
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    // The late answer changes nothing, and a later edit has no live worker to send it.
    await act(async () => {
      registry.set(tasksAtom, addTask(registry.get(tasksAtom), "second", 2, "b"));
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });
    expect(saves()).toHaveLength(1);
  });
});
