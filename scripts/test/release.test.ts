import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  affectsApp,
  bumpFor,
  bumpVersion,
  compareVersions,
  formatVersion,
  mainCiCheck,
  newEntries,
  parseTag,
  releaseNotes,
  unreleasedEntries,
  versionEntries,
} from "../release.ts";

describe("release versions", () => {
  it("reads stable and nightly tags and nothing else", () => {
    expect(parseTag("v0.4.1")).toEqual({ major: 0, minor: 4, patch: 1, nightly: undefined });
    expect(parseTag("v0.5.0-nightly.n000057")).toEqual({ major: 0, minor: 5, patch: 0, nightly: 57 });
    // Nightlies published before the build was padded keep their spelling.
    expect(parseTag("v0.5.0-nightly.57")).toEqual({ major: 0, minor: 5, patch: 0, nightly: 57 });
    expect(parseTag("0.4.1")).toBeUndefined();
    expect(parseTag("v0.4.1-beta.1")).toBeUndefined();
    expect(formatVersion({ major: 0, minor: 5, patch: 0, nightly: 57 })).toBe("0.5.0-nightly.n000057");
  });

  it("orders nightlies before the release they lead up to, and by build", () => {
    const tags = ["v0.5.0", "v0.5.0-nightly.9", "v0.4.0", "v0.5.0-nightly.57", "v0.5.1-nightly.60"];
    const sorted = tags
      .map((tag) => parseTag(tag))
      .filter((version) => version !== undefined)
      .sort(compareVersions)
      .map(formatVersion);
    expect(sorted).toEqual([
      "0.4.0",
      "0.5.0-nightly.n000009",
      "0.5.0-nightly.n000057",
      "0.5.0",
      "0.5.1-nightly.n000060",
    ]);
  });

  it("writes nightly builds so reading them as text orders them as versions", () => {
    // GitHub orders a day's releases by tag as text, where nightly.9 would beat nightly.13.
    const builds = [9, 13, 100, 999, 1000].map((nightly) =>
      formatVersion({ major: 0, minor: 5, patch: 0, nightly }),
    );
    expect([...builds].sort()).toEqual(builds);
  });

  it("bumps from the commits that ship", () => {
    expect(bumpFor(["docs: explain", "ci: cache", "test(ui): cover", "chore: tidy"])).toBeUndefined();
    expect(bumpFor(["docs: explain", "style(ui): tint", "fix(rpc): retry"])).toBe("patch");
    expect(bumpFor(["fix(rpc): retry", "feat(ui): settings", "build: bump effect"])).toBe("minor");
    expect(bumpFor(["feat(ui): settings", "refactor(store)!: new schema"])).toBe("major");
    expect(bumpFor(["Merge branch 'main'", "not conventional"])).toBeUndefined();
  });

  it("knows which files can change the installed desktop app or CLI", () => {
    expect(affectsApp(["apps/ui/src/App.tsx"])).toBe(true);
    expect(affectsApp(["apps/cli/src/main.ts"])).toBe(true);
    expect(affectsApp(["packages/protocol/src/schema.ts"])).toBe(true);
    expect(affectsApp(["bun.lock"])).toBe(true);
    expect(affectsApp(["THIRD_PARTY_NOTICES.md"])).toBe(true);
    expect(affectsApp(["apps/site/public/install.sh"])).toBe(true);
    expect(affectsApp(["apps/site/public/install.ps1"])).toBe(true);
    expect(affectsApp(["apps/ui/src/App.test.ts"])).toBe(false);
    expect(affectsApp(["apps/site/src/pages/index.astro"])).toBe(false);
    expect(affectsApp(["apps/relay/src/index.ts"])).toBe(false);
    expect(affectsApp(["README.md", "CONTRIBUTING.md", "CHANGELOG.md"])).toBe(false);
    expect(affectsApp([".github/workflows/ci.yml", "scripts/release.ts"])).toBe(false);
  });

  it("treats a breaking change before 1.0 as a minor bump", () => {
    const base = { major: 0, minor: 4, patch: 2 };
    expect(bumpVersion(base, "patch")).toEqual({ major: 0, minor: 4, patch: 3 });
    expect(bumpVersion(base, "minor")).toEqual({ major: 0, minor: 5, patch: 0 });
    expect(bumpVersion(base, "major")).toEqual({ major: 0, minor: 5, patch: 0 });
    expect(bumpVersion({ major: 1, minor: 2, patch: 3 }, "major")).toEqual({ major: 2, minor: 0, patch: 0 });
  });
});

describe("release notes", () => {
  const before = `# Changelog

## [Unreleased]

### Added

- Settings.
- Harness logins.

### Fixed

- A crash.

## [0.1.0] - 2026-10-01

### Added

- Old entry.
`;

  const after = `# Changelog

## [Unreleased]

### Added

- Settings.
- Harness logins.
- CI on GitHub Actions,
  with nightlies.

### Changed

- Faster startup.

### Fixed

- A crash.

## [0.1.0] - 2026-10-01

### Added

- Old entry.
- Not unreleased.
`;

  it("reads only the Unreleased section, joining continuation lines", () => {
    expect([...unreleasedEntries(after)]).toEqual([
      ["Added", ["- Settings.", "- Harness logins.", "- CI on GitHub Actions,\n  with nightlies."]],
      ["Changed", ["- Faster startup."]],
      ["Fixed", ["- A crash."]],
    ]);
  });

  it("lists the entries added since the last stable, by heading", () => {
    expect(newEntries(before, after)).toBe(
      "### Added\n\n- CI on GitHub Actions,\n  with nightlies.\n\n### Changed\n\n- Faster startup.",
    );
    expect(newEntries(after, after)).toBe("");
    expect(newEntries("", before)).toBe(
      "### Added\n\n- Settings.\n- Harness logins.\n\n### Fixed\n\n- A crash.",
    );
  });

  it("merges duplicate headings under Unreleased instead of dropping earlier entries", () => {
    const withDuplicates = `# Changelog

## [Unreleased]

### Added

- Brand new feature.

### Fixed

- Brand new fix.

### Added

- Settings.
- Harness logins.

### Fixed

- A crash.
`;
    expect([...unreleasedEntries(withDuplicates)]).toEqual([
      ["Added", ["- Brand new feature.", "- Settings.", "- Harness logins."]],
      ["Fixed", ["- Brand new fix.", "- A crash."]],
    ]);
    expect(newEntries(before, withDuplicates)).toBe(
      "### Added\n\n- Brand new feature.\n\n### Fixed\n\n- Brand new fix.",
    );
  });

  it("uses an explicit version section when Unreleased has already been cleared for that release", () => {
    const cut = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-11-25

### Added

- Explicit release entry.

## [0.1.0] - 2026-10-01

### Added

- Old entry.
`;
    expect([...versionEntries(cut, "0.2.0")]).toEqual([["Added", ["- Explicit release entry."]]]);
    expect(releaseNotes(before, cut, "0.2.0")).toBe("### Added\n\n- Explicit release entry.");
    expect(releaseNotes(cut, after, "0.3.0")).toBe(
      "### Added\n\n- Settings.\n- Harness logins.\n- CI on GitHub Actions,\n  with nightlies.\n\n### Changed\n\n- Faster startup.\n\n### Fixed\n\n- A crash.",
    );
  });
});

describe("syncing the changelog", () => {
  const script = join(import.meta.dirname, "..", "release.ts");
  const { GITHUB_OUTPUT: _output, ...env } = process.env;

  it("archives shipped stable entries out of Unreleased and supports manual --version cuts", () => {
    const repo = mkdtempSync(join(tmpdir(), "cerium-changelog-"));
    try {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: repo, encoding: "utf8" },
        ).trim();
      const changelogPath = join(repo, "CHANGELOG.md");

      git("init", "-q", "-b", "main");
      writeFileSync(changelogPath, "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- First feature.\n");
      git("add", "CHANGELOG.md");
      git("commit", "-q", "-m", "feat: first feature");
      git("tag", "v0.1.0");

      writeFileSync(
        changelogPath,
        "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Second feature.\n\n### Added\n\n- First feature.\n",
      );
      git("add", "CHANGELOG.md");
      git("commit", "-q", "-m", "feat: second feature");
      git("tag", "v0.2.0");

      writeFileSync(
        changelogPath,
        "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Next bug fix.\n\n### Added\n\n- Second feature.\n\n### Added\n\n- First feature.\n",
      );

      execFileSync(process.execPath, [script, "changelog"], { cwd: repo, encoding: "utf8", env });
      const synced = readFileSync(changelogPath, "utf8");
      const today = git("log", "-1", "--format=%cs", "v0.2.0");
      expect(synced).toBe(
        [
          "# Changelog",
          "",
          "## [Unreleased]",
          "",
          "### Fixed",
          "",
          "- Next bug fix.",
          "",
          `## [0.2.0] - ${today}`,
          "",
          "### Added",
          "",
          "- Second feature.",
          "",
          `## [0.1.0] - ${today}`,
          "",
          "### Added",
          "",
          "- First feature.",
          "",
        ].join("\n"),
      );

      // Running again is a no-op.
      const secondRun = execFileSync(process.execPath, [script, "changelog"], {
        cwd: repo,
        encoding: "utf8",
        env,
      });
      expect(secondRun).toContain("already up to date");
      expect(readFileSync(changelogPath, "utf8")).toBe(synced);

      // Manual --version archives and clears Unreleased for the upcoming release.
      execFileSync(process.execPath, [script, "changelog", "--version=0.3.0", "--date=2026-11-26"], {
        cwd: repo,
        encoding: "utf8",
        env,
      });
      const manualCut = readFileSync(changelogPath, "utf8");
      expect(manualCut).toContain(
        "## [Unreleased]\n\n## [0.3.0] - 2026-11-26\n\n### Fixed\n\n- Next bug fix.",
      );
      expect([...unreleasedEntries(manualCut)]).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("planning a nightly", () => {
  const script = join(import.meta.dirname, "..", "release.ts");
  // The step's own outputs stay out of it when CI runs the tests.
  const { GITHUB_OUTPUT: _output, ...env } = process.env;

  it("publishes nothing for a commit that a release from it or a later one covers", () => {
    const repo = mkdtempSync(join(tmpdir(), "cerium-release-"));
    try {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: repo, encoding: "utf8" },
        ).trim();
      const plan = (commit: string) => {
        git("checkout", "-q", commit);
        return execFileSync(process.execPath, [script, "nightly", "--build=3"], {
          cwd: repo,
          encoding: "utf8",
          env,
        });
      };
      git("init", "-q", "-b", "main");
      const packageFile = join(repo, "package.json");
      writeFileSync(packageFile, "{}\n");
      git("add", "package.json");
      git("commit", "-q", "-m", "feat: one");
      const earlier = git("rev-parse", "HEAD");
      writeFileSync(packageFile, '{"private":true}\n');
      git("add", "package.json");
      git("commit", "-q", "-m", "fix: two");
      const later = git("rev-parse", "HEAD");

      expect(plan(earlier)).toContain("Publishing Cerium Nightly 0.1.0-nightly.n000003");
      git("tag", "v0.1.0-nightly.n000002", later);
      expect(plan(earlier)).toContain(
        `Not publishing: v0.1.0-nightly.n000002, released from a later commit, already covers ${earlier.slice(0, 7)}.`,
      );
      expect(plan(later)).toContain(
        `Not publishing: v0.1.0-nightly.n000002 was already released from ${later.slice(0, 7)}.`,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("app-affecting release changes", () => {
  const script = join(import.meta.dirname, "..", "release.ts");
  const { GITHUB_OUTPUT: _output, ...env } = process.env;

  const repository = () => {
    const repo = mkdtempSync(join(tmpdir(), "cerium-app-changes-"));
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trim();
    git("init", "-q", "-b", "main");
    const commitFile = (file: string, text: string, subject: string) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      git("add", ".");
      git("commit", "-q", "-m", subject);
    };
    return { repo, git, commitFile };
  };

  it("does not publish a nightly for site, relay, documentation or CI-only commits", () => {
    const { repo, git, commitFile } = repository();
    try {
      commitFile(join(repo, "package.json"), "{}\n", "feat: initial app");
      git("tag", "v0.1.0-nightly.n000001");
      const plan = () =>
        execFileSync(process.execPath, [script, "nightly", "--build=2"], {
          cwd: repo,
          encoding: "utf8",
          env,
        });

      commitFile(join(repo, "apps/site/src/index.ts"), "export {};\n", "feat(site): refresh the site");
      expect(plan()).toContain("Not publishing: nothing that ships changed since v0.1.0-nightly.n000001.");
      commitFile(join(repo, "apps/relay/src/index.ts"), "export {};\n", "fix(relay): retry connections");
      expect(plan()).toContain("Not publishing: nothing that ships changed since v0.1.0-nightly.n000001.");
      commitFile(join(repo, "README.md"), "# Cerium\n", "docs: update the readme");
      expect(plan()).toContain("Not publishing: nothing that ships changed since v0.1.0-nightly.n000001.");
      commitFile(join(repo, ".github/workflows/ci.yml"), "name: CI\n", "ci: adjust the workflow");
      expect(plan()).toContain("Not publishing: nothing that ships changed since v0.1.0-nightly.n000001.");

      commitFile(join(repo, "apps/ui/src/App.ts"), "export {};\n", "fix(ui): render the app");
      expect(plan()).toContain("Publishing Cerium Nightly 0.1.0-nightly.n000002");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not compute a stable bump from commits that cannot change the installed app", () => {
    const { repo, git, commitFile } = repository();
    try {
      commitFile(join(repo, "package.json"), "{}\n", "feat: initial app");
      git("tag", "v0.1.0");
      const plan = () =>
        execFileSync(process.execPath, [script, "stable"], { cwd: repo, encoding: "utf8", env });

      commitFile(join(repo, "apps/site/src/index.ts"), "export {};\n", "feat(site): refresh the site");
      git("tag", "v0.1.1-nightly.n000001");
      expect(plan()).toContain("Not publishing: nothing that ships changed since v0.1.0.");

      commitFile(join(repo, "apps/desktop/src/main.ts"), "export {};\n", "fix(desktop): start cleanly");
      git("tag", "v0.1.1-nightly.n000002");
      expect(plan()).toContain("Publishing Cerium 0.1.1");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("promotes HEAD when only workflows and non-app files changed after the latest nightly", () => {
    const { repo, git, commitFile } = repository();
    try {
      commitFile(join(repo, "package.json"), "{}\n", "feat: initial app");
      git("tag", "v0.1.0");
      commitFile(join(repo, "apps/ui/src/App.ts"), "export {};\n", "fix(ui): fix render");
      const nightlyCommit = git("rev-parse", "HEAD");
      git("tag", "v0.1.1-nightly.n000001");
      commitFile(join(repo, ".github/workflows/stable.yml"), "name: Stable\n", "ci: tweak stable schedule");
      const headCommit = git("rev-parse", "HEAD");
      const plan = () =>
        execFileSync(process.execPath, [script, "stable"], { cwd: repo, encoding: "utf8", env });

      expect(plan()).toContain(`Publishing Cerium 0.1.1 from ${headCommit}.`);

      // Never advance past un-nightlied app changes.
      commitFile(join(repo, "apps/ui/src/Other.ts"), "export {};\n", "feat(ui): unnightlied feature");
      expect(plan()).toContain(`Publishing Cerium 0.1.1 from ${nightlyCommit}.`);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("still skips when the latest nightly was already released and only workflows changed after", () => {
    const { repo, git, commitFile } = repository();
    try {
      commitFile(join(repo, "package.json"), "{}\n", "feat: initial app");
      const released = git("rev-parse", "HEAD");
      git("tag", "v0.1.0-nightly.n000001");
      git("tag", "v0.1.0");
      commitFile(join(repo, ".github/workflows/stable.yml"), "name: Stable\n", "ci: tweak stable schedule");
      const plan = execFileSync(process.execPath, [script, "stable"], {
        cwd: repo,
        encoding: "utf8",
        env,
      });

      expect(plan).toContain(`Not publishing: v0.1.0 already released ${released.slice(0, 7)}.`);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

it("keeps a stable tag on its existing commit when an earlier nightly is selected", () => {
  const repo = mkdtempSync(join(tmpdir(), "cerium-stable-tag-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
        cwd: repo,
        encoding: "utf8",
      });
    git("init", "-q", "-b", "main");
    const packageFile = join(repo, "package.json");
    writeFileSync(packageFile, "{}\n");
    git("add", "package.json");
    git("commit", "-q", "-m", "feat: first release");
    git("tag", "v0.1.0-nightly.n000001");
    writeFileSync(packageFile, '{"private":true}\n');
    git("add", "package.json");
    git("commit", "-q", "-m", "fix: later build");
    git("tag", "v0.1.0");

    const outputs = join(repo, "outputs");
    const message = execFileSync(
      process.execPath,
      [join(import.meta.dirname, "..", "release.ts"), "stable"],
      {
        cwd: repo,
        env: { ...process.env, GITHUB_OUTPUT: outputs },
        encoding: "utf8",
      },
    );
    expect(message).toContain("v0.1.0 already points to another commit");
    expect(readFileSync(outputs, "utf8")).toContain("publish=false");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

describe("main CI check", () => {
  const head = "3f9638d7745f3d7ac2c573bce91dc3d16a542448";

  it("passes when the latest push or manual CI run on main succeeded", () => {
    expect(
      mainCiCheck([{ event: "push", status: "completed", conclusion: "success", head_sha: head }], head)
        .green,
    ).toBe(true);
    expect(
      mainCiCheck(
        [
          {
            event: "push",
            status: "completed",
            conclusion: "failure",
            head_sha: head,
            created_at: "2026-12-07T10:00:00Z",
          },
          {
            event: "workflow_dispatch",
            status: "completed",
            conclusion: "success",
            head_sha: head,
            created_at: "2026-12-07T11:00:00Z",
          },
        ],
        head,
      ).green,
    ).toBe(true);
  });

  it("skips when main CI failed, is still running, or only has a scheduled catch-up run", () => {
    expect(
      mainCiCheck(
        [
          {
            event: "schedule",
            status: "completed",
            conclusion: "success",
            head_sha: head,
            created_at: "2026-12-07T20:17:00Z",
          },
          {
            event: "push",
            status: "completed",
            conclusion: "failure",
            head_sha: head,
            created_at: "2026-12-07T10:00:00Z",
          },
        ],
        head,
      ),
    ).toEqual({ green: false, reason: "CI for 3f9638d finished with failure" });
    expect(
      mainCiCheck([{ event: "push", status: "in_progress", conclusion: null, head_sha: head }], head),
    ).toEqual({ green: false, reason: "CI for 3f9638d is in_progress" });
    expect(
      mainCiCheck([{ event: "push", status: "completed", conclusion: "success", head_sha: "0000000" }], head),
    ).toEqual({ green: false, reason: "no CI run found for 3f9638d" });
  });
});
