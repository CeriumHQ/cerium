// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vite-plus/test";

import type { ThreadSummary } from "../src/features/threads/model.ts";
import { NEXT_PILL_TIMEOUT, NextWaitingPill } from "../src/features/threads/NextWaitingPill.tsx";
import { CAUGHT_UP_CLOSE, TriageSheet } from "../src/features/threads/TriageSheet.tsx";

const now = Date.now();
const thread = (id: string, patch: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  title: id,
  mode: "work",
  project: "cerium",
  status: "awaitingApproval",
  providers: ["claude"],
  unread: false,
  updatedAt: now,
  ...patch,
});

const threads = [
  thread("a", { updatedAt: now - 1_000 }),
  thread("b", { updatedAt: now - 2_000 }),
  thread("idle", { status: "idle", updatedAt: now - 3_000 }),
  thread("c", { updatedAt: now - 4_000 }),
];

describe("triage sheet and next waiting pill", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lists the waiting threads and opens the one tapped", async () => {
    const onOpen = vi.fn<(id: string) => void>();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    await act(async () =>
      root.render(element(TriageSheet, { open: true, onOpenChange, threads, current: "a", onOpen })),
    );
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li > button')];
    expect(rows.map((node) => node.querySelector("time")?.dateTime)).toEqual(
      [now - 2_000, now - 4_000, now - 1_000].map((at) => new Date(at).toISOString()),
    );
    expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual([null, null, "page"]);
    await act(async () => rows[1]?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpen).toHaveBeenCalledWith("c");
  });

  it("closes after showing the empty state when nothing waits", async () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const props = { open: true, onOpenChange, current: undefined, onOpen: () => undefined };
    await act(async () => root.render(element(TriageSheet, { ...props, threads })));
    await act(async () => root.render(element(TriageSheet, { ...props, threads: [] })));
    expect(document.querySelector('[role="dialog"] output')).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(CAUGHT_UP_CLOSE));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("opens the next waiting thread and removes offers when they expire or are dismissed", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn<(id: string) => void>();
    const next = { id: "b", title: "Deploy preview", status: "awaitingApproval" as const };
    const render = (status: ThreadSummary["status"], dismissed = false) =>
      act(async () =>
        root.render(element(NextWaitingPill, { current: { id: "a", status }, next, onOpen, dismissed })),
      );
    const pill = () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Open next waiting thread: Deploy preview"]');

    await render("awaitingApproval");
    expect(pill()).toBeNull();
    await render("running");
    expect(pill()?.inert).toBe(false);
    await act(async () => pill()?.click());
    expect(onOpen).toHaveBeenCalledWith("b");

    await act(async () => vi.advanceTimersByTime(NEXT_PILL_TIMEOUT - 1));
    expect(pill()?.inert).toBe(false);
    await act(async () => vi.advanceTimersByTime(1));
    await act(async () => vi.runAllTimersAsync());
    expect(pill()).toBeNull();

    await render("awaitingApproval");
    await render("running");
    expect(pill()).not.toBeNull();
    await render("running", true);
    expect(pill()?.inert ?? true).toBe(true);
  });
});
