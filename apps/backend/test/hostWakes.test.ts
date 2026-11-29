import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vite-plus/test";

import { hostWakes } from "../src/hostWakes.ts";

const monitor = new EventEmitter();
const output = new EventEmitter();
const kill = vi.fn<() => boolean>(() => true);
const port = new EventEmitter();

vi.mock("node:child_process", () => ({
  spawn: () => Object.assign(monitor, { stdout: output, kill }),
}));
vi.mock("../src/shell.ts", () => ({
  // Resolve the port on first registration, after this module has initialized.
  desktopPort: {
    on: (...args: Parameters<EventEmitter["on"]>) => port.on(...args),
    off: (...args: Parameters<EventEmitter["off"]>) => port.off(...args),
  },
}));

describe("host relay wake notifications", () => {
  it("coalesces native network and desktop resume notifications and releases both at sign-out", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => void>();
    const stop = hostWakes(check, () => true);
    try {
      output.emit("data", "network");
      port.emit("message", { data: "check-relay" });
      vi.advanceTimersByTime(250);
      expect(check).toHaveBeenCalledTimes(1);
      port.emit("message", { data: "check-relay" });
    } finally {
      stop();
      try {
        output.emit("data", "late");
        vi.advanceTimersByTime(20_000);
        expect(check).toHaveBeenCalledTimes(1);
        expect(port.listenerCount("message")).toBe(0);
        expect(kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("checks after a short sleep and probes a live socket when native events are unavailable", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => void>();
    let connected = false;
    const stop = hostWakes(check, () => connected);
    try {
      vi.setSystemTime(Date.now() + 5_000);
      vi.advanceTimersByTime(2_250);
      expect(check).toHaveBeenCalledTimes(1);
      monitor.emit("close");
      vi.advanceTimersByTime(10_000);
      expect(check).toHaveBeenCalledTimes(1);
      connected = true;
      vi.advanceTimersByTime(2_250);
      expect(check).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});
