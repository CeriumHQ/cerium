import type { UpdateStatus } from "@cerium/rpc";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { updateDownload } from "../src/updateDownload.ts";

const version = "2.0.0";
const make = () => {
  let status: UpdateStatus = { kind: "available", version };
  let working = false;
  let next = Promise.withResolvers<UpdateStatus>();
  const file = Promise.withResolvers<void>();
  const fetch = vi.fn<(version: string) => Promise<void>>(() => file.promise);
  const failed = vi.fn<(error: unknown) => boolean>(() => true);
  const startInstall = vi.fn<() => void>();
  const coordinator = updateDownload({
    status: () => status,
    set: (value) => {
      status = value;
      const published = next;
      next = Promise.withResolvers<UpdateStatus>();
      published.resolve(value);
    },
    manual: () => false,
    working: () => working,
    openManual: async () => {},
    fetch,
    failed,
    startInstall,
  });
  return {
    coordinator,
    file,
    fetch,
    failed,
    startInstall,
    setWorking: (value: boolean) => {
      working = value;
    },
    nextUpdate: () => next.promise,
    snapshot: () => ({ status, restart: coordinator.restart() }),
  };
};

describe("updates requested from another device", () => {
  it("takes over a background download and restarts once without another request", async () => {
    const { coordinator, file, fetch, snapshot, startInstall } = make();
    const pending = coordinator.download("background");
    coordinator.apply("1.5.0");
    expect(snapshot()).toEqual({ status: { kind: "downloading", version, percent: 0 }, restart: "idle" });
    coordinator.apply(version);
    expect(coordinator.restart()).toBe("requested");
    coordinator.apply(version);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(version);
    file.resolve();
    await pending;
    expect(snapshot()).toEqual({ status: { kind: "installing", version }, restart: "idle" });
    coordinator.apply(version);
    expect(startInstall).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the download ready when work starts and retries the restart without downloading again", async () => {
    const { coordinator, file, fetch, nextUpdate, setWorking, snapshot, startInstall } = make();
    coordinator.apply(version);
    expect(snapshot()).toEqual({
      status: { kind: "downloading", version, percent: 0 },
      restart: "requested",
    });
    setWorking(true);
    const ready = nextUpdate();
    file.resolve();
    await ready;
    expect(snapshot()).toEqual({ status: { kind: "ready", version }, restart: "working" });
    expect(startInstall).not.toHaveBeenCalled();
    setWorking(false);
    coordinator.apply(version);
    expect(snapshot()).toEqual({ status: { kind: "installing", version }, restart: "idle" });
    expect(startInstall).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(version);
  });

  it("clears restart intent on a failed download so a later automatic download only stages", async () => {
    const { coordinator, failed, file, fetch, nextUpdate, snapshot, startInstall } = make();
    coordinator.apply(version);
    expect(coordinator.restart()).toBe("requested");
    const failure = nextUpdate();
    const error = new Error("offline");
    file.reject(error);
    await failure;
    expect(snapshot()).toEqual({ status: { kind: "failed", version }, restart: "idle" });
    expect(failed).toHaveBeenCalledExactlyOnceWith(error);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(version);
    fetch.mockResolvedValueOnce(undefined);
    await coordinator.download("background");
    expect(snapshot()).toEqual({ status: { kind: "ready", version }, restart: "idle" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(startInstall).not.toHaveBeenCalled();
  });
});
