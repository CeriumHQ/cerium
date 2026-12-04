import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vite-plus/test";

import { hostWakes } from "../src/hostWakes.ts";

const wakes = (check: () => void, connected: () => boolean) => {
  const monitor = new EventEmitter();
  const port = new EventEmitter();
  const stopMonitoring = vi.fn<() => void>();
  const stop = hostWakes(check, connected, {
    port,
    watch: (changed, closed) => {
      monitor.on("data", changed);
      monitor.once("close", closed);
      return () => {
        monitor.off("data", changed);
        stopMonitoring();
      };
    },
  });
  return { monitor, port, stop, stopMonitoring };
};

describe("host relay wake notifications", () => {
  it("coalesces native network and desktop resume notifications and releases both at sign-out", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => void>();
    const { monitor, port, stop, stopMonitoring } = wakes(check, () => true);
    try {
      monitor.emit("data", "network");
      port.emit("message", { data: "check-relay" });
      vi.advanceTimersByTime(250);
      expect(check).toHaveBeenCalledTimes(1);
      port.emit("message", { data: "check-relay" });
    } finally {
      stop();
      try {
        monitor.emit("data", "late");
        vi.advanceTimersByTime(20_000);
        expect(check).toHaveBeenCalledTimes(1);
        expect(port.listenerCount("message")).toBe(0);
        expect(stopMonitoring).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("checks after a short sleep and probes a live socket when native events are unavailable", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => void>();
    let connected = false;
    const { monitor, stop } = wakes(check, () => connected);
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
