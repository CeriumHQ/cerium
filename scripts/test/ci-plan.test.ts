import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import {
  parseNameStatus,
  planJobs,
  selectedTests,
  selectTests,
  workspaceDependencies,
  workspaceOf,
} from "../ci-plan.ts";

const change = (path: string, status = "M") => ({ status, path });
const changes = (...paths: string[]) => paths.map((path) => change(path));

describe("CI change parsing and workspaces", () => {
  it("parses NUL-separated name-status diffs and rejects malformed ones", () => {
    expect(parseNameStatus("M\0apps/ui/src/App.tsx\0A\0README.md\0")).toEqual([
      { status: "M", path: "apps/ui/src/App.tsx" },
      { status: "A", path: "README.md" },
    ]);
    expect(parseNameStatus("M\0unfinished")).toBeUndefined();
    expect(parseNameStatus("M\0")).toBeUndefined();
  });

  it("mirrors the workspace manifests' internal dependencies", () => {
    const manifests = globSync([
      "apps/*/package.json",
      "packages/*/package.json",
      "packages/adapters/*/package.json",
    ]);
    const actual: Record<string, string[]> = {};
    for (const file of manifests) {
      const workspace = file.replaceAll("\\", "/").slice(0, -"/package.json".length);
      const manifest = JSON.parse(readFileSync(file, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const names = new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
      ]);
      actual[workspace] = [...names]
        .filter((name) => name.startsWith("@cerium/"))
        .map((name) => {
          const apps: Record<string, string> = {
            "@cerium/backend": "apps/backend",
            "@cerium/desktop": "apps/desktop",
            "@cerium/relay": "apps/relay",
            "@cerium/site": "apps/site",
            "@cerium/ui": "apps/ui",
          };
          return (
            apps[name] ??
            name
              .replace(/^@cerium\/adapter-([\w-]+)$/, "packages/adapters/$1")
              .replace(/^@cerium\/([\w-]+)$/, "packages/$1")
          );
        })
        .sort();
    }
    expect(
      Object.fromEntries(
        Object.entries(workspaceDependencies).map(([key, value]) => [key, [...value].sort()]),
      ),
    ).toEqual(actual);
  });

  it("finds app, package and adapter workspace roots", () => {
    expect(workspaceOf("apps/ui/src/App.tsx")).toBe("apps/ui");
    expect(workspaceOf("packages/protocol/src/schema.ts")).toBe("packages/protocol");
    expect(workspaceOf("packages/adapters/claude/src/session.ts")).toBe("packages/adapters/claude");
    expect(workspaceOf("scripts/release.ts")).toBeUndefined();
  });
});

describe("test selection", () => {
  it("selects a leaf workspace's suite when its source changes", () => {
    expect(selectTests(changes("apps/ui/src/App.tsx", "apps/ui/src/connection.ts"))).toEqual({
      kind: "selected",
      filters: ["apps/ui/test/"],
    });
    expect(selectTests(changes("apps/relay/src/index.ts"))).toEqual({
      kind: "selected",
      filters: ["apps/relay/test/"],
    });
  });

  it("selects changed test modules themselves, including in shared workspaces", () => {
    expect(selectTests(changes("packages/protocol/test/compat.test.ts"))).toEqual({
      kind: "selected",
      filters: ["packages/protocol/test/compat.test.ts"],
    });
  });

  it("uses the full suite for shared source, deletions, root configuration and malformed diffs", () => {
    for (const selection of [
      selectTests(changes("apps/backend/src/main.ts")),
      selectTests(changes("packages/protocol/src/schema.ts")),
      selectTests([change("apps/ui/src/App.tsx", "D")]),
      selectTests(changes("bun.lock")),
      selectTests(undefined),
      selectedTests("M\0unfinished"),
    ]) {
      expect(selection).toEqual({ kind: "full" });
    }
  });

  it("skips tests for site, installer, documentation and workflow-only changes", () => {
    for (const paths of [
      ["apps/site/src/home.ts"],
      ["apps/site/public/install.sh"],
      ["README.md", "AGENTS.md", "CHANGELOG.md", ".github/CODEOWNERS"],
      [".github/workflows/nightly-publish.yml"],
      [".github/actions/web/action.yml"],
    ]) {
      expect(selectTests(changes(...paths))).toEqual({ kind: "none" });
    }
  });

  it("uses the full suite for scripts and test fixtures", () => {
    expect(selectTests(changes("scripts/ci-plan.ts", "scripts/ci-tests.ts"))).toEqual({ kind: "full" });
    expect(selectTests(changes("apps/ui/test/fixture.ts"))).toEqual({ kind: "full" });
  });
});

describe("job planning", () => {
  it("keeps documentation and meta-only changes out of every selective job", () => {
    const plan = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes(
        "README.md",
        "AGENTS.md",
        "CHANGELOG.md",
        ".agents/skills/x/SKILL.md",
        ".github/dependabot.yml",
        ".gitignore",
        "hk.pkl",
        ".vite-hooks/pre-commit",
      ),
    });
    expect(plan).toMatchObject({
      lintWorkflows: false,
      typecheck: false,
      testLinux: false,
      testWindows: false,
      testMacos: false,
      webJob: false,
      cli: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
      deploy: "none",
    });
  });

  it("runs only the workflow linter for an unrelated workflow change", () => {
    const plan = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes(".github/workflows/nightly-publish.yml", ".github/zizmor.yml"),
    });
    expect(plan).toMatchObject({
      lintWorkflows: true,
      typecheck: false,
      webJob: false,
      cli: false,
      packageLinux: false,
      tests: { kind: "none" },
    });
  });

  it("treats all of apps/site as a site input and skips tests for it", () => {
    const plan = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/site/vite.config.ts", "apps/site/public/og.jpg", "apps/site/src/home.ts"),
    });
    expect(plan).toMatchObject({
      typecheck: true,
      tests: { kind: "none" },
      webJob: true,
      web: "site",
      cli: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
    });
  });

  it("classifies installer scripts as CLI inputs while still deploying the site assets", () => {
    const plan = planJobs({
      event: "push",
      changes: changes("apps/site/public/install.sh", "apps/site/public/install.ps1"),
      sinceDeployment: changes("apps/site/public/install.sh", "apps/site/public/install.ps1"),
    });
    expect(plan).toMatchObject({
      tests: { kind: "none" },
      webJob: true,
      web: "site",
      cli: true,
      packageLinux: false,
      deploy: "relay",
    });
  });

  it("skips CLI and desktop packaging on ordinary PRs and pushes unless packaging inputs change", () => {
    const stacked = planJobs({
      event: "pull_request",
      baseRef: "feature-base",
      changes: changes("apps/cli/src/cli.ts"),
    });
    expect(stacked).toMatchObject({
      tests: { kind: "selected", filters: ["apps/cli/test/"] },
      cli: false,
      cliAll: false,
      packageLinux: false,
      webJob: false,
    });

    const mainPr = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/cli/src/cli.ts"),
    });
    expect(mainPr).toMatchObject({ cli: false, cliAll: false });

    const packagingPr = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/cli/scripts/package.ts"),
    });
    expect(packagingPr).toMatchObject({ cli: true, cliAll: true });

    const push = planJobs({
      event: "push",
      changes: changes("apps/cli/src/cli.ts"),
      sinceDeployment: changes("apps/cli/src/cli.ts"),
    });
    expect(push).toMatchObject({ cli: false, cliAll: false, deploy: "none" });

    const mergeQueue = planJobs({
      event: "merge_group",
      changes: changes("apps/cli/src/cli.ts"),
    });
    expect(mergeQueue).toMatchObject({ cli: true, cliAll: true });
  });

  it("checks the web build for UI PRs without slow desktop or CLI packaging", () => {
    const plan = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/ui/src/App.tsx"),
    });
    expect(plan).toMatchObject({
      lint: true,
      tests: { kind: "selected", filters: ["apps/ui/test/"] },
      webJob: true,
      web: "full",
      cli: false,
      cliAll: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
    });
  });

  it("does not deploy the relay for a UI-only push when no nightly is needed", () => {
    const plan = planJobs({
      event: "push",
      changes: changes("apps/ui/src/App.tsx"),
      sinceDeployment: changes("apps/ui/src/App.tsx"),
      publish: false,
    });
    expect(plan).toMatchObject({
      tests: { kind: "selected", filters: ["apps/ui/test/"] },
      webJob: true,
      web: "full",
      cli: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
      deploy: "none",
    });
  });

  it("connects shared packages through their real consumers", () => {
    const protocol = planJobs({ event: "merge_group", changes: changes("packages/protocol/src/schema.ts") });
    expect(protocol).toMatchObject({
      tests: { kind: "full" },
      webJob: true,
      web: "full",
      cli: true,
      packageLinux: true,
      packageWindows: true,
      packageMacos: true,
    });

    const store = planJobs({ event: "merge_group", changes: changes("packages/store/src/store.ts") });
    expect(store).toMatchObject({ webJob: false, cli: true, packageLinux: true });
  });

  it("limits truly platform-specific desktop files to their platform", () => {
    const mac = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/desktop/src/macUpdates.ts"),
    });
    expect(mac).toMatchObject({ packageLinux: false, packageWindows: false, packageMacos: true });
    const linux = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/desktop/src/linuxInstall.ts"),
    });
    expect(linux).toMatchObject({ packageLinux: true, packageWindows: false, packageMacos: false });
  });

  it("leaves macOS to the PR and nightly when a push has nothing to release", () => {
    const push = planJobs({
      event: "push",
      changes: changes("apps/desktop/src/macUpdates.ts", "apps/cli/scripts/package.ts"),
      sinceDeployment: [],
    });
    expect(push).toMatchObject({
      testMacos: false,
      cli: true,
      cliAll: true,
      cliMacos: false,
      packageMacos: false,
    });
    const pr = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/desktop/src/macUpdates.ts", "apps/cli/scripts/package.ts"),
    });
    expect(pr).toMatchObject({ testMacos: true, cliAll: true, cliMacos: true, packageMacos: true });
  });

  it("runs a relay-only change on Linux only since Worker tests are platform-independent", () => {
    const plan = planJobs({ event: "merge_group", changes: changes("apps/relay/src/index.ts") });
    expect(plan).toMatchObject({
      tests: { kind: "selected", filters: ["apps/relay/test/"] },
      testLinux: true,
      testWindows: false,
      testMacos: false,
      webJob: true,
      web: "full",
    });
  });

  it("keeps test-only production changes out of artifact packaging", () => {
    const plan = planJobs({
      event: "pull_request",
      baseRef: "main",
      changes: changes("apps/ui/test/connectionStatus.test.ts", "packages/protocol/test/compat.test.ts"),
    });
    expect(plan).toMatchObject({
      tests: {
        kind: "selected",
        filters: ["apps/ui/test/connectionStatus.test.ts", "packages/protocol/test/compat.test.ts"],
      },
      webJob: false,
      cli: false,
      packageLinux: false,
    });
  });

  it("maps release and packaging scripts to the artifacts they build", () => {
    expect(planJobs({ event: "merge_group", changes: [change("scripts/release.ts")] })).toMatchObject({
      webJob: true,
      web: "full",
      cli: true,
      packageLinux: true,
      packageWindows: true,
      packageMacos: true,
    });
    expect(planJobs({ event: "merge_group", changes: [change("scripts/host-release.ts")] })).toMatchObject({
      webJob: false,
      cli: true,
      packageLinux: false,
    });
    expect(
      planJobs({ event: "merge_group", changes: [change("scripts/merge-update-files.ts")] }),
    ).toMatchObject({
      packageLinux: true,
      packageWindows: false,
      packageMacos: false,
    });
    expect(planJobs({ event: "merge_group", changes: [change("scripts/ci-tests.ts")] })).toMatchObject({
      webJob: false,
      cli: false,
      packageLinux: false,
    });
  });

  it("does not let an earlier non-shipping commit poison a site-only push with desktop or CLI packaging", () => {
    const plan = planJobs({
      event: "push",
      changes: changes("apps/site/src/home.ts"),
      sinceDeployment: changes("apps/site/src/home.ts"),
      publish: false,
    });
    expect(plan).toMatchObject({
      tests: { kind: "none" },
      webJob: true,
      web: "site",
      cli: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
      deploy: "relay",
    });
  });

  it("deploys site changes an earlier failed or superseded run left undeployed", () => {
    const plan = planJobs({
      event: "push",
      changes: changes("scripts/test/ci-plan.test.ts"),
      sinceDeployment: changes("apps/site/guides/index.html", "scripts/test/ci-plan.test.ts"),
    });
    expect(plan).toMatchObject({
      tests: { kind: "selected", filters: ["scripts/test/ci-plan.test.ts"] },
      webJob: true,
      web: "site",
      cli: false,
      packageLinux: false,
      deploy: "relay",
    });
  });

  it("skips the deployment when nothing it serves changed since the last one", () => {
    const plan = planJobs({
      event: "push",
      changes: changes("apps/site/guides/index.html"),
      sinceDeployment: [],
    });
    expect(plan).toMatchObject({ webJob: true, deploy: "none" });
    expect(
      planJobs({
        event: "push",
        changes: changes("scripts/test/ci-plan.test.ts"),
        sinceDeployment: changes("scripts/test/ci-plan.test.ts"),
      }),
    ).toMatchObject({ webJob: false, deploy: "none" });
  });

  it("deploys the relay when the last deployment is unknown", () => {
    expect(planJobs({ event: "push", changes: changes("scripts/test/ci-plan.test.ts") })).toMatchObject({
      webJob: true,
      web: "site",
      deploy: "relay",
    });
  });

  it("never deploys outside pushes", () => {
    expect(
      planJobs({ event: "pull_request", changes: changes("apps/site/guides/index.html") }),
    ).toMatchObject({ deploy: "none" });
  });

  it("skips every job on a scheduled nightly when nothing that ships changed", () => {
    expect(planJobs({ event: "schedule", publish: false })).toMatchObject({
      lint: false,
      lintWorkflows: false,
      typecheck: false,
      tests: { kind: "none" },
      testLinux: false,
      testWindows: false,
      testMacos: false,
      webJob: false,
      cli: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
      deploy: "none",
    });
  });

  it("builds and publishes every app artifact when a push, schedule, or dispatch has unreleased app changes", () => {
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      const plan = planJobs({
        event,
        // The last push can be site-only if it superseded a push with an unpublished app change.
        ...(event === "push"
          ? {
              changes: changes("apps/site/src/home.ts"),
              sinceDeployment: changes("apps/site/src/home.ts"),
            }
          : {}),
        publish: true,
      });
      expect(plan).toMatchObject({
        lint: true,
        lintWorkflows: true,
        typecheck: true,
        tests: { kind: "full" },
        testLinux: true,
        testWindows: true,
        testMacos: true,
        webJob: true,
        web: "full",
        cli: true,
        cliAll: true,
        cliMacos: true,
        packageLinux: true,
        packageWindows: true,
        packageMacos: true,
        deploy: "nightly",
      });
    }
  });

  it("runs everything without deploying for a check-only manual dispatch", () => {
    expect(planJobs({ event: "workflow_dispatch", changes: [], publish: false })).toMatchObject({
      lint: true,
      lintWorkflows: true,
      typecheck: true,
      tests: { kind: "full" },
      webJob: true,
      web: "full",
      cli: true,
      cliAll: true,
      packageLinux: true,
      packageWindows: true,
      packageMacos: true,
      deploy: "none",
    });
  });
});
