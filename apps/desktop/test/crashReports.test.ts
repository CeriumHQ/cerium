import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({ userData: "", roots: [] as Array<string> }));

vi.mock("electron", () => ({
  app: {
    getPath: () => fake.userData,
    getVersion: () => "0.0.0",
    isPackaged: false,
  },
}));

vi.mock("@sentry/electron/main", () => ({
  childProcessIntegration: () => ({}),
  dedupeIntegration: () => ({}),
  electronContextIntegration: () => ({}),
  init: () => undefined,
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
  fake.roots.push(fake.userData);
});

afterEach(() => {
  for (const root of fake.roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the crash reports setting", () => {
  it("persists the privacy choice atomically", async () => {
    const { startCrashReports } = await load();
    const reports = startCrashReports("dev");

    expect(reports.setEnabled(false)).toEqual({ available: false, enabled: false });
    expect(readFileSync(join(fake.userData, "crash-reports.json"), "utf8")).toBe('{"enabled":false}');
    expect(readdirSync(fake.userData)).toEqual(["crash-reports.json"]);

    expect(reports.setEnabled(true)).toEqual({ available: false, enabled: true });
    expect(readFileSync(join(fake.userData, "crash-reports.json"), "utf8")).toBe('{"enabled":true}');
    expect(readdirSync(fake.userData)).toEqual(["crash-reports.json"]);
  });

  it("surfaces a persistence failure while retaining this run's privacy choice", async () => {
    const blocked = join(fake.userData, "not-a-directory");
    writeFileSync(blocked, "");
    fake.userData = blocked;
    const { startCrashReports } = await load();
    const reports = startCrashReports("dev");

    expect(() => reports.setEnabled(false)).toThrow("Couldn't save the crash reports setting.");
    expect(reports.state()).toEqual({ available: false, enabled: false });
  });
});
