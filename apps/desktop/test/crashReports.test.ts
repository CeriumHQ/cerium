import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  userData: "",
  isPackaged: false,
  roots: [] as Array<string>,
  sentryInit: vi.fn<(...args: Array<unknown>) => void>(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: () => fake.userData,
    getVersion: () => "0.0.0",
    get isPackaged() {
      return fake.isPackaged;
    },
  },
}));

vi.mock("@sentry/electron/main", () => ({
  childProcessIntegration: () => ({}),
  dedupeIntegration: () => ({}),
  electronContextIntegration: () => ({}),
  init: (...args: Array<unknown>) => fake.sentryInit(...args),
  IPCMode: { Classic: 1 },
  linkedErrorsIntegration: () => ({}),
  normalizePathsIntegration: () => ({}),
  onUncaughtExceptionIntegration: () => ({}),
  onUnhandledRejectionIntegration: () => ({}),
  withScope: (callback: (scope: unknown) => void) => callback({}),
  captureException: () => "",
}));

const load = async () => {
  vi.resetModules();
  return import("../src/crashReports.ts");
};

beforeEach(() => {
  fake.userData = mkdtempSync(join(tmpdir(), "cerium-crash-setting-"));
  fake.isPackaged = false;
  fake.sentryInit.mockReset();
  fake.roots.push(fake.userData);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of fake.roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the crash reports setting", () => {
  it("defaults to off and does not initialize Sentry until opted in", async () => {
    fake.isPackaged = true;
    vi.stubGlobal("__CERIUM_SENTRY_DSN__", "https://public@example.invalid/1");

    const { startCrashReports } = await load();
    const reports = startCrashReports("stable");

    expect(reports.state()).toEqual({ available: true, enabled: false });
    await vi.waitFor(() => expect(fake.sentryInit).not.toHaveBeenCalled());

    expect(reports.setEnabled(true)).toEqual({ available: true, enabled: true });
    await vi.waitFor(() => expect(fake.sentryInit).toHaveBeenCalledTimes(1));
  });

  it("stays off when the saved setting is missing, invalid, or non-boolean", async () => {
    writeFileSync(join(fake.userData, "crash-reports.json"), '{"enabled":"yes"}');
    const first = (await load()).startCrashReports("dev");
    expect(first.state()).toEqual({ available: false, enabled: false });

    writeFileSync(join(fake.userData, "crash-reports.json"), "{not-json");
    const second = (await load()).startCrashReports("dev");
    expect(second.state()).toEqual({ available: false, enabled: false });
  });

  it("persists the privacy choice atomically", async () => {
    const { startCrashReports } = await load();
    const reports = startCrashReports("dev");

    expect(reports.state()).toEqual({ available: false, enabled: false });

    expect(reports.setEnabled(true)).toEqual({ available: false, enabled: true });
    expect(readFileSync(join(fake.userData, "crash-reports.json"), "utf8")).toBe('{"enabled":true}');
    expect(readdirSync(fake.userData)).toEqual(["crash-reports.json"]);

    const reloaded = (await load()).startCrashReports("dev");
    expect(reloaded.state()).toEqual({ available: false, enabled: true });

    expect(reloaded.setEnabled(false)).toEqual({ available: false, enabled: false });
    expect(readFileSync(join(fake.userData, "crash-reports.json"), "utf8")).toBe('{"enabled":false}');
    expect(readdirSync(fake.userData)).toEqual(["crash-reports.json"]);
  });

  it("surfaces a persistence failure while retaining this run's privacy choice", async () => {
    const blocked = join(fake.userData, "not-a-directory");
    writeFileSync(blocked, "");
    fake.userData = blocked;
    const { startCrashReports } = await load();
    const reports = startCrashReports("dev");

    expect(() => reports.setEnabled(true)).toThrow("Couldn't save the crash reports setting.");
    expect(reports.state()).toEqual({ available: false, enabled: true });
  });
});
