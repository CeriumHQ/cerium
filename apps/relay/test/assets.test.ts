import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const scripts = ["assets.ts", "layout.ts"] as const;

const fixture = (ci: boolean, releasedBuild: boolean) => {
  const root = mkdtempSync(join(tmpdir(), "cerium-relay-assets-"));
  const relay = join(root, "apps", "relay");
  const scriptFolder = join(relay, "scripts");
  mkdirSync(scriptFolder, { recursive: true });
  for (const script of scripts)
    copyFileSync(join(import.meta.dirname, "..", "scripts", script), join(scriptFolder, script));
  mkdirSync(join(relay, "public"), { recursive: true });
  mkdirSync(join(root, "apps", "site", "dist"), { recursive: true });
  writeFileSync(join(root, "apps", "site", "dist", "index.html"), "site");
  if (releasedBuild) {
    const build = join(relay, "dist", "builds", "0.4.0");
    mkdirSync(build, { recursive: true });
    writeFileSync(join(build, "index.html"), "app");
    writeFileSync(join(build, "build.json"), JSON.stringify({ version: "0.4.0", pageHeaders: [] }));
  }

  const { GITHUB_ACTIONS: _actions, ...baseEnv } = process.env;
  const result = spawnSync(process.execPath, [join(scriptFolder, "assets.ts")], {
    cwd: root,
    encoding: "utf8",
    env: { ...baseEnv, ...(ci ? { GITHUB_ACTIONS: "true" } : {}) },
  });
  return { root, result };
};

describe("assembling the relay's assets", () => {
  it("fails CI when no valid build can serve /app, but only warns locally", () => {
    for (const ci of [true, false]) {
      const { root, result } = fixture(ci, false);
      try {
        expect(result.status).toBe(ci ? 1 : 0);
        expect(`${result.stdout}\n${result.stderr}`).toContain("/app/ has nothing to serve");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("accepts the newest released build as /app's root in CI", () => {
    const { root, result } = fixture(true, true);
    try {
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("serving released 0.4.0 at /app/");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
