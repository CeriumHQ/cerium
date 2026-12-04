// @vitest-environment happy-dom

import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  beginClock,
  connectionStatusOf,
  FLASH_MS,
  GRACE_MS,
  HOLD_MS,
  LIVE,
  observe,
  useConnectionStatus,
  type ConnectionStatus,
  type StatusClock,
} from "../src/app/connectionStatus.ts";
import { launchProgress, skipsLaunchScreen, type LaunchState } from "../src/app/launch.ts";

const reconnecting: ConnectionStatus = { kind: "reconnecting" };
const offline: ConnectionStatus = {
  kind: "offline",
  machine: "studio-mac",
  presence: "Last seen 3 hours ago",
};

/** Drives a clock through `steps` of [time, raw status], returning what shows after each. */
const play = (start: ConnectionStatus, steps: ReadonlyArray<readonly [number, ConnectionStatus]>) => {
  let clock: StatusClock = beginClock(start, 0);
  return steps.map(([now, raw]) => {
    const next = observe(clock, raw, now);
    clock = next.clock;
    return { kind: clock.shown.kind, wake: next.wake };
  });
};

describe("connection status timing", () => {
  it("lets a line that's back within the grace go unsaid", () => {
    expect(
      play(LIVE, [
        [0, reconnecting],
        [GRACE_MS - 1, reconnecting],
        [GRACE_MS - 1, LIVE],
      ]),
    ).toEqual([
      { kind: "live", wake: GRACE_MS },
      { kind: "live", wake: GRACE_MS },
      { kind: "live", wake: undefined },
    ]);
  });

  it("says it's reconnecting once the grace runs out", () => {
    expect(
      play(LIVE, [
        [0, reconnecting],
        [GRACE_MS, reconnecting],
      ]).map((step) => step.kind),
    ).toEqual(["live", "reconnecting"]);
  });

  it("holds a degraded state, then flashes connected before going live", () => {
    const shown = GRACE_MS;
    const steps = play(LIVE, [
      [0, reconnecting],
      [shown, reconnecting],
      [shown + 10, LIVE],
      [shown + HOLD_MS, LIVE],
      [shown + HOLD_MS + FLASH_MS - 1, LIVE],
      [shown + HOLD_MS + FLASH_MS, LIVE],
    ]);
    expect(steps).toEqual([
      { kind: "live", wake: GRACE_MS },
      { kind: "reconnecting", wake: undefined },
      { kind: "reconnecting", wake: shown + HOLD_MS },
      { kind: "connected", wake: shown + HOLD_MS + FLASH_MS },
      { kind: "connected", wake: shown + HOLD_MS + FLASH_MS },
      { kind: "live", wake: undefined },
    ]);
  });

  it("shows an offline computer at once, and holds it before the next degraded state", () => {
    const steps = play(LIVE, [
      [0, offline],
      [100, reconnecting],
      [HOLD_MS, reconnecting],
    ]);
    expect(steps.map((step) => step.kind)).toEqual(["offline", "offline", "reconnecting"]);
  });

  it("updates a state's details in place without resetting its hold", () => {
    let clock = beginClock(offline, 0);
    clock = observe(clock, { ...offline, presence: "Last seen 4 hours ago" }, 300).clock;
    expect(clock.shown).toEqual({ ...offline, presence: "Last seen 4 hours ago" });
    expect(clock.shownAt).toBe(0);
    expect(observe(clock, LIVE, 400).wake).toBe(HOLD_MS);
  });

  it("ends the flash on time when the line drops again during it", () => {
    const back = HOLD_MS;
    const steps = play(offline, [
      [back, LIVE],
      [back + 100, reconnecting],
      [back + FLASH_MS, reconnecting],
      [back + 100 + GRACE_MS, reconnecting],
    ]);
    expect(steps.map((step) => step.kind)).toEqual(["connected", "connected", "live", "reconnecting"]);
  });

  it("returns the same clock when nothing changed", () => {
    const clock = beginClock(LIVE, 0);
    expect(observe(clock, { kind: "live" }, 50).clock).toBe(clock);
  });
});

describe("connectionStatusOf", () => {
  it("reads the raw status from the window's line and machines", () => {
    expect(connectionStatusOf({ connection: "connected" })).toEqual(LIVE);
    expect(connectionStatusOf({ connection: "reconnecting" })).toEqual(reconnecting);
    expect(connectionStatusOf({ connection: "unreachable" })).toEqual(reconnecting);
    expect(connectionStatusOf({ connection: "unreachable", web: true })).toEqual(LIVE);
    expect(
      connectionStatusOf({
        connection: "unreachable",
        driven: { name: "studio-mac" },
        presence: offline.presence,
      }),
    ).toEqual(offline);
    expect(
      connectionStatusOf({
        connection: "connected",
        cloud: { machine: "laptop", reach: { kind: "offline" } },
      }),
    ).toEqual({ kind: "cloud", machine: "laptop" });
    expect(
      connectionStatusOf({
        connection: "connected",
        cloud: { machine: "laptop", reach: { kind: "outdated" } },
      }),
    ).toEqual({ kind: "outdated", machine: "laptop" });
  });
});

describe("useConnectionStatus", () => {
  let container: HTMLDivElement;
  let root: Root;
  const shown: Array<string> = [];

  function Probe({ raw }: { raw: ConnectionStatus }) {
    shown.push(useConnectionStatus(raw).kind);
    return null;
  }

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });
  beforeEach(() => {
    vi.useFakeTimers();
    shown.length = 0;
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  const last = () => shown.at(-1);

  it("follows the timing rules on its own timers", () => {
    act(() => root.render(element(Probe, { raw: LIVE })));
    act(() => root.render(element(Probe, { raw: reconnecting })));
    expect(last()).toBe("live");
    act(() => {
      vi.advanceTimersByTime(GRACE_MS);
    });
    expect(last()).toBe("reconnecting");
    act(() => root.render(element(Probe, { raw: LIVE })));
    expect(last()).toBe("reconnecting");
    act(() => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(last()).toBe("connected");
    act(() => {
      vi.advanceTimersByTime(FLASH_MS);
    });
    expect(last()).toBe("live");
  });
});

const starting: LaunchState = { backend: false, account: false, machine: undefined, ready: false };

describe("launchProgress", () => {
  it("grows with each step and is full once the window is ready", () => {
    const backend = launchProgress({ ...starting, backend: true });
    const account = launchProgress({ ...starting, backend: true, account: true });
    expect(backend.done).toBeGreaterThan(launchProgress(starting).done);
    expect(account.done).toBeGreaterThan(backend.done);
    expect(account.done + account.next).toBeCloseTo(1);
    expect(launchProgress({ ...starting, ready: true })).toEqual({ done: 1, next: 0 });
  });

  it("counts a later step only once the earlier ones are done", () => {
    expect(launchProgress({ ...starting, account: true })).toEqual(launchProgress(starting));
  });

  it("makes room for reaching another machine", () => {
    const local = launchProgress({ ...starting, backend: true, account: true });
    const driven = launchProgress({ ...starting, backend: true, account: true, machine: false });
    expect(driven.done).toBeLessThan(local.done);
    expect(launchProgress({ ...starting, backend: true, account: true, machine: true }).done).toBeGreaterThan(
      driven.done,
    );
  });
});

describe("skipsLaunchScreen", () => {
  it("is skipped by a web client with threads kept from last time", () => {
    expect(skipsLaunchScreen({ web: true, cached: true })).toBe(true);
    expect(skipsLaunchScreen({ web: true, cached: false })).toBe(false);
    expect(skipsLaunchScreen({ web: false, cached: true })).toBe(false);
  });
});
