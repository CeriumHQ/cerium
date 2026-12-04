import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { syncWork, RETRY_DELAYS } from "../src/features/composer/syncWork.ts";

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("syncWork", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs one pass per wake and never overlaps passes", async () => {
    let running = 0;
    let peak = 0;
    let passes = 0;
    const worker = syncWork(async () => {
      running += 1;
      peak = Math.max(peak, running);
      passes += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      running -= 1;
    }, "test");
    worker.wake();
    worker.wake();
    await vi.advanceTimersByTimeAsync(50);
    expect(passes).toBe(1);
    worker.wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(peak).toBe(1);
    expect(passes).toBe(2);
    worker.stop();
  });

  it("coalesces wakes that arrive while a pass is held into one more pass", async () => {
    let passes = 0;
    let release!: () => void;
    const worker = syncWork(async () => {
      passes += 1;
      if (passes === 1) await new Promise<void>((resolve) => (release = resolve));
    }, "test");
    worker.wake();
    await flush();
    expect(passes).toBe(1);
    worker.wake();
    worker.wake();
    worker.wake();
    release();
    await flush();
    expect(passes).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(passes).toBe(2);
    worker.stop();
  });

  it("reads newer state at the retry, not what the failed pass saw", async () => {
    const seen: Array<string> = [];
    let latest = "first";
    let runs = 0;
    const worker = syncWork(async () => {
      runs += 1;
      seen.push(latest);
      if (runs === 1) throw new Error("offline");
    }, "test");
    worker.wake();
    await flush();
    expect(seen).toEqual(["first"]);
    latest = "second";
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
    expect(seen).toEqual(["first", "second"]);
    worker.stop();
  });

  it("runs the initial pass and three retries, then idles until an explicit wake", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let passes = 0;
    const worker = syncWork(async () => {
      passes += 1;
      throw new Error("offline");
    }, "sync test");
    worker.wake();
    await flush();
    expect(passes).toBe(1);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]!);
    expect(passes).toBe(2);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS[1]!);
    expect(passes).toBe(3);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS[2]!);
    expect(passes).toBe(4);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toBe("sync test");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(passes).toBe(4);
    worker.wake();
    await flush();
    expect(passes).toBe(5);
    worker.stop();
  });

  it("clears a pending retry's wait when a wake arrives and runs at once", async () => {
    let passes = 0;
    const worker = syncWork(async () => {
      passes += 1;
      if (passes === 1) throw new Error("offline");
    }, "test");
    worker.wake();
    await flush();
    expect(passes).toBe(1);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]! - 100);
    expect(passes).toBe(1);
    worker.wake();
    await flush();
    expect(passes).toBe(2);
    worker.stop();
  });

  it("aborts the signal on stop and never retries after it", async () => {
    const signals: Array<AbortSignal> = [];
    let passes = 0;
    const worker = syncWork(async (signal) => {
      passes += 1;
      signals.push(signal);
      throw new Error("offline");
    }, "test");
    worker.wake();
    await flush();
    expect(passes).toBe(1);
    worker.stop();
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(passes).toBe(1);
    worker.wake();
    await flush();
    expect(passes).toBe(1);
  });

  it("prohibits a late retry when stopped mid-pass", async () => {
    let passes = 0;
    let release!: () => void;
    const worker = syncWork(async () => {
      passes += 1;
      await new Promise<void>((resolve) => (release = resolve));
      throw new Error("late failure");
    }, "test");
    worker.wake();
    await flush();
    worker.stop();
    release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(passes).toBe(1);
  });
});
