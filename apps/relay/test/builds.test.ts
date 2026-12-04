import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const scriptSource = join(import.meta.dirname, "..", "scripts", "builds.ts");

const fakeGh = `#!/usr/bin/env node
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const scenario = process.env.FAKE_GH_SCENARIO ?? "";
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (args[0] === "release" && args[1] === "list") {
  if (scenario === "list-error") fail("list boom");
  console.log(JSON.stringify([
    { tagName: "v0.3.0", isPrerelease: false },
    { tagName: "v0.2.0", isPrerelease: false },
    { tagName: "v0.1.0", isPrerelease: false },
  ]));
  process.exit(0);
}

if (args[0] === "release" && args[1] === "download") {
  const tag = args[2];
  if (scenario === "missing-asset" && tag === "v0.2.0") fail("no assets match the file pattern");
  if (scenario === "missing-asset" && tag === "v0.1.0") fail("no assets to download");
  if (scenario === "download-error" && tag === "v0.2.0") fail("network boom");
  const dir = args[args.indexOf("--dir") + 1];
  mkdirSync(dir, { recursive: true });
  copyFileSync(process.env.FIXTURE_ARCHIVE, join(dir, "cerium-web-" + tag.slice(1) + ".tar.gz"));
  process.exit(0);
}

fail("unexpected gh invocation: " + args.join(" "));
`;

const fixture = (scenario: string, ci: boolean) => {
  const root = mkdtempSync(join(tmpdir(), "cerium-relay-builds-"));
  const scripts = join(root, "scripts");
  const bin = join(root, "bin");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(bin);
  const script = join(scripts, "builds.ts");
  copyFileSync(scriptSource, script);
  const gh = join(bin, "gh");
  writeFileSync(gh, fakeGh);
  chmodSync(gh, 0o755);

  const archive = join(root, "fixture.tar.gz");
  if (scenario === "extraction-error") {
    writeFileSync(archive, "not a gzip archive");
  } else {
    const empty = join(root, "empty");
    mkdirSync(empty);
    const tar = spawnSync("tar", ["-czf", "fixture.tar.gz", "-C", "empty", "."], {
      cwd: root,
      encoding: "utf8",
    });
    if (tar.status !== 0) throw new Error(`Couldn't make the archive fixture: ${tar.stderr}`);
  }

  const { GITHUB_ACTIONS: _actions, ...baseEnv } = process.env;
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...baseEnv,
      ...(ci ? { GITHUB_ACTIONS: "true" } : {}),
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      FAKE_GH_SCENARIO: scenario,
      FIXTURE_ARCHIVE: archive,
    },
  });
  return { root, result };
};

const output = ({ stdout, stderr }: { stdout: string; stderr: string }) => `${stdout}\n${stderr}`;

// The stand-in `gh` is a shebang script, which Windows can't run.
describe.skipIf(process.platform === "win32")("fetching released web UI builds", () => {
  it("keeps valid archives and skips releases exactly diagnosed as having no matching asset", () => {
    const { root, result } = fixture("missing-asset", true);
    try {
      expect(result.status).toBe(0);
      expect(existsSync(join(root, "dist", "builds", "0.3.0"))).toBe(true);
      expect(existsSync(join(root, "dist", "builds", "0.2.0"))).toBe(false);
      expect(existsSync(join(root, "dist", "builds", "0.1.0"))).toBe(false);
      expect(result.stdout).toContain("Fetched 1 earlier web UI builds.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails CI when releases can't be listed, but keeps the diagnosed local fallback", () => {
    for (const ci of [true, false]) {
      const { root, result } = fixture("list-error", ci);
      try {
        expect(result.status).toBe(ci ? 1 : 0);
        expect(output(result)).toContain("Couldn't list Cerium's releases");
        expect(output(result)).toContain("list boom");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("fails CI on a download error without masking it as a missing historic asset", () => {
    for (const ci of [true, false]) {
      const { root, result } = fixture("download-error", ci);
      try {
        expect(result.status).toBe(ci ? 1 : 0);
        expect(output(result)).toContain("network boom");
        expect(existsSync(join(root, "dist", "builds", "0.3.0"))).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("fails CI when an archive can't be extracted, but only warns locally", () => {
    for (const ci of [true, false]) {
      const { root, result } = fixture("extraction-error", ci);
      try {
        expect(result.status).toBe(ci ? 1 : 0);
        expect(output(result)).toContain("Couldn't unpack cerium-web-0.3.0.tar.gz");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
