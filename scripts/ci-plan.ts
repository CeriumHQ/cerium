// Plans which CI jobs a change needs. The workflow passes the event's diff; scripts/release.ts reads
// the commits since the last release tag, so a superseded push can't strand an unpublished app change.
// A push also diffs against the commit the relay was last deployed from (.github/actions/deploy-relay
// records it), so a failed or superseded run can't strand a site or relay change either.
// The dependency edges below mirror the workspace manifests plus the build-only edges in the package
// scripts: the desktop and CLI embed apps/ui, and the relay's build embeds apps/ui and apps/site.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export interface FileChange {
  readonly status: string;
  readonly path: string;
}

export type TestSelection =
  | { readonly kind: "full" }
  | { readonly kind: "none" }
  | { readonly kind: "selected"; readonly filters: readonly string[] };

export interface JobPlan {
  readonly lint: boolean;
  readonly lintWorkflows: boolean;
  readonly typecheck: boolean;
  readonly tests: TestSelection;
  readonly testLinux: boolean;
  readonly testWindows: boolean;
  readonly testMacos: boolean;
  readonly webJob: boolean;
  readonly web: "full" | "site";
  readonly cli: boolean;
  readonly cliAll: boolean;
  /** Whether the CLI targets include the Mac archives; pushes leave macOS to the PR and nightly. */
  readonly cliMacos: boolean;
  readonly packageLinux: boolean;
  readonly packageWindows: boolean;
  readonly packageMacos: boolean;
  readonly deploy: "none" | "relay" | "nightly";
}

export interface PlanInput {
  readonly event: string;
  readonly baseRef?: string | undefined;
  readonly changes?: readonly FileChange[] | undefined;
  /** On pushes, the tree diff from the last deployed commit; undefined deploys conservatively. */
  readonly sinceDeployment?: readonly FileChange[] | undefined;
  readonly publish?: boolean | undefined;
}

/** Parses `git diff --name-status -z`; undefined means the caller must plan conservatively. */
export const parseNameStatus = (diff: string): FileChange[] | undefined => {
  const fields = diff.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return undefined;
  const changes: FileChange[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const status = fields[index];
    const path = fields[index + 1];
    if (status === undefined || status === "" || path === undefined || path === "") return undefined;
    changes.push({ status, path });
  }
  return changes;
};

export const workspaceDependencies = {
  "packages/protocol": [],
  "packages/browser": [],
  "packages/artifacts": ["packages/browser"],
  "packages/harness": ["packages/protocol"],
  "packages/acp": ["packages/harness", "packages/protocol"],
  "packages/store": ["packages/protocol"],
  "packages/rpc": ["packages/protocol"],
  "packages/computer": ["packages/protocol"],
  "packages/account": ["packages/protocol", "packages/rpc"],
  "packages/orchestrator": ["packages/artifacts", "packages/harness", "packages/protocol", "packages/store"],
  "packages/adapters/antigravity": ["packages/acp", "packages/harness", "packages/protocol"],
  "packages/adapters/claude": ["packages/harness", "packages/protocol"],
  "packages/adapters/codex": ["packages/harness", "packages/protocol"],
  "packages/adapters/copilot": ["packages/harness", "packages/protocol"],
  "packages/adapters/cursor": ["packages/harness", "packages/protocol"],
  "packages/adapters/devin": ["packages/acp", "packages/harness", "packages/protocol"],
  "packages/adapters/grok": ["packages/acp", "packages/harness", "packages/protocol"],
  "packages/adapters/muse": ["packages/harness", "packages/protocol"],
  "packages/adapters/opencode": ["packages/harness", "packages/protocol"],
  "packages/bus": [
    "packages/artifacts",
    "packages/browser",
    "packages/computer",
    "packages/harness",
    "packages/orchestrator",
    "packages/protocol",
    "packages/rpc",
    "packages/store",
  ],
  "apps/backend": [
    "packages/account",
    "packages/adapters/antigravity",
    "packages/adapters/claude",
    "packages/adapters/codex",
    "packages/adapters/copilot",
    "packages/adapters/cursor",
    "packages/adapters/devin",
    "packages/adapters/grok",
    "packages/adapters/muse",
    "packages/adapters/opencode",
    "packages/artifacts",
    "packages/bus",
    "packages/computer",
    "packages/harness",
    "packages/orchestrator",
    "packages/protocol",
    "packages/rpc",
    "packages/store",
  ],
  "apps/ui": [
    "packages/account",
    "packages/artifacts",
    "packages/browser",
    "packages/protocol",
    "packages/rpc",
  ],
  "apps/desktop": ["apps/backend", "packages/browser", "packages/protocol", "packages/rpc"],
  "apps/cli": ["apps/backend", "packages/account", "packages/protocol", "packages/rpc"],
  "apps/relay": ["packages/protocol"],
  // These are development-time screenshot dependencies; the website build itself has no workspace input.
  "apps/site": ["packages/browser", "packages/protocol", "packages/store"],
} satisfies Record<string, readonly string[]>;

/** The dependents a source change can reach at runtime. Build-only consumers don't make a test leaf. */
const dependents = new Map<string, Set<string>>();
for (const [workspace, dependencies] of Object.entries(workspaceDependencies)) {
  for (const dependency of dependencies) {
    const existing = dependents.get(dependency) ?? new Set<string>();
    existing.add(workspace);
    dependents.set(dependency, existing);
  }
}

const buildDependencies: Record<string, readonly string[]> = {
  ...workspaceDependencies,
  "apps/desktop": [...workspaceDependencies["apps/desktop"], "apps/ui"],
  "apps/cli": [...workspaceDependencies["apps/cli"], "apps/ui"],
  "apps/relay": [...workspaceDependencies["apps/relay"], "apps/ui", "apps/site"],
  "apps/site": [],
};

const closure = (root: string): ReadonlySet<string> => {
  const result = new Set<string>();
  const visit = (workspace: string) => {
    if (result.has(workspace)) return;
    result.add(workspace);
    for (const dependency of buildDependencies[workspace] ?? []) visit(dependency);
  };
  visit(root);
  return result;
};

const desktopWorkspaces = closure("apps/desktop");
const cliWorkspaces = closure("apps/cli");
const webWorkspaces = closure("apps/relay");
const webUiWorkspaces = closure("apps/ui");
const relayDeployWorkspaces = new Set(["apps/relay", "apps/site", ...workspaceDependencies["apps/relay"]]);

export const workspaceOf = (path: string): string | undefined => {
  const parts = path.split("/");
  if (parts[0] === "apps" && parts[1] !== undefined) return `apps/${parts[1]}`;
  if (parts[0] === "packages" && parts[1] === "adapters" && parts[2] !== undefined) {
    return `packages/adapters/${parts[2]}`;
  }
  if (parts[0] === "packages" && parts[1] !== undefined) return `packages/${parts[1]}`;
  return undefined;
};

const leafWorkspaces = new Set(
  Object.keys(workspaceDependencies).filter((workspace) => (dependents.get(workspace)?.size ?? 0) === 0),
);

const testModule = /^(?:apps\/[\w-]+|packages\/(?:adapters\/)?[\w-]+|scripts)\/test\/[\w./-]+\.test\.ts$/;
const testLike = /(?:^|\/)(?:test|tests)(?:\/|$)|\.(?:test|spec)\.[^/]+$/;
const installer = /^apps\/site\/public\/install\.(?:sh|ps1)$/;

const metaFiles = new Set([
  "AGENTS.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "README.md",
  "SECURITY.md",
  ".gitignore",
  "hk.pkl",
  "skills-lock.json",
  ".github/CODEOWNERS",
  ".github/ci-test-failures.md",
  ".github/dependabot.yml",
  ".github/pull_request_template.md",
]);

export const isMetaOnly = (path: string): boolean =>
  metaFiles.has(path) ||
  path.startsWith(".agents/") ||
  path.startsWith(".claude/") ||
  path.startsWith(".vite-hooks/") ||
  path.startsWith(".github/ISSUE_TEMPLATE/") ||
  path.startsWith(".github/media/") ||
  path.startsWith("docs/");

const workflowLinterFile = (path: string): boolean =>
  path.startsWith(".github/workflows/") ||
  path.startsWith(".github/actions/") ||
  path === ".github/zizmor.yml" ||
  path === "scripts/lint-workflows.ts";

const typecheckFile = (path: string): boolean => {
  if (isMetaOnly(path)) return false;
  if (/\.(?:cts|mts|tsx?|json|jsonc|toml)$/.test(path)) return true;
  return path === "bun.lock" || path === "bunfig.toml" || /(?:^|\/)package\.json$/.test(path);
};

const testedLeaves = new Set(["apps/cli", "apps/desktop", "apps/relay", "apps/ui"]);
const fullTests: TestSelection = { kind: "full" };
const noTests: TestSelection = { kind: "none" };

/** Chooses test files conservatively: shared code runs everything, leaf workspaces their own suite. */
export const selectTests = (changes: readonly FileChange[] | undefined): TestSelection => {
  if (changes === undefined || changes.length === 0) return fullTests;
  const filters = new Set<string>();
  let sawTestRelevantChange = false;
  for (const change of changes) {
    const { status, path } = change;
    if ((status !== "A" && status !== "M") || status.length !== 1) return fullTests;
    if (!/^[\w./-]+$/.test(path)) return fullTests;

    if (testModule.test(path)) {
      filters.add(path);
      sawTestRelevantChange = true;
      continue;
    }

    if (
      isMetaOnly(path) ||
      workflowLinterFile(path) ||
      installer.test(path) ||
      path === "LICENSE" ||
      path === "THIRD_PARTY_NOTICES.md"
    ) {
      continue;
    }

    if (path.startsWith("apps/site/")) continue;

    if (path.startsWith("scripts/")) return fullTests;

    const workspace = workspaceOf(path);
    if (workspace !== undefined) {
      const leafSource = path.startsWith(`${workspace}/src/`) && /\.tsx?$/.test(path);
      if (!leafSource || !leafWorkspaces.has(workspace) || !testedLeaves.has(workspace)) return fullTests;
      filters.add(`${workspace}/test/`);
      sawTestRelevantChange = true;
      continue;
    }

    // Root build configuration, lockfiles, patches and unknown paths can change every test's behavior.
    return fullTests;
  }
  if (!sawTestRelevantChange) return noTests;
  return { kind: "selected", filters: [...filters].sort() };
};

/** Compatibility wrapper for the runner's existing NUL-separated diff input. */
export const selectedTests = (diff: string): TestSelection => selectTests(parseNameStatus(diff));

type Platform = "linux" | "windows" | "macos";
const allPlatforms: readonly Platform[] = ["linux", "windows", "macos"];

interface Scan {
  lintWorkflows: boolean;
  typecheck: boolean;
  webJob: boolean;
  webFull: boolean;
  relayDeploy: boolean;
  cli: boolean;
  cliPackaging: boolean;
  desktop: Set<Platform>;
  desktopPackaging: Set<Platform>;
  crosscutting: boolean;
}

const ciOnlyScripts = new Set([
  "scripts/check-commits.ts",
  "scripts/ci-plan.ts",
  "scripts/ci-tests.ts",
  "scripts/dev.ts",
  "scripts/git-hook.ts",
  "scripts/lint-workflows.ts",
  "scripts/pre-push.ts",
  "scripts/stable-candidate.ts",
  "scripts/test-setup.ts",
]);

const emptyScan = (): Scan => ({
  lintWorkflows: false,
  typecheck: false,
  webJob: false,
  webFull: false,
  relayDeploy: false,
  cli: false,
  cliPackaging: false,
  desktop: new Set(),
  desktopPackaging: new Set(),
  crosscutting: false,
});

const desktopPlatforms = (path: string): readonly Platform[] => {
  if (!path.startsWith("apps/desktop/")) return allPlatforms;
  const name = path.slice("apps/desktop/".length);
  if (
    name === "src/macUpdates.ts" ||
    name === "build/entitlements.mac.plist" ||
    name === "build/icon-mac.png" ||
    name === "build/trayTemplate.png" ||
    name === "build/trayTemplate@2x.png"
  ) {
    return ["macos"];
  }
  if (name === "src/linuxInstall.ts" || name === "build/icon.png") return ["linux"];
  if (
    name === "build/icon.ico" ||
    name === "build/installer.nsh" ||
    name === "build/moveIntoPlace.nsh" ||
    name === "build/installerHeader.bmp" ||
    name === "build/installerSidebar.bmp"
  ) {
    return ["windows"];
  }
  return allPlatforms;
};

const rootBuildFile = (path: string): boolean =>
  path === "package.json" ||
  path === "bun.lock" ||
  path === "bunfig.toml" ||
  path === "vite.config.ts" ||
  /^tsconfig(?:\.[^./]+)?\.json$/.test(path) ||
  path.startsWith("patches/");

const addAllArtifacts = (scan: Scan) => {
  scan.webJob = true;
  scan.webFull = true;
  scan.relayDeploy = true;
  scan.cli = true;
  scan.cliPackaging = true;
  for (const platform of allPlatforms) {
    scan.desktop.add(platform);
    scan.desktopPackaging.add(platform);
  }
  scan.crosscutting = true;
};

const scanPath = (scan: Scan, path: string) => {
  if (workflowLinterFile(path)) scan.lintWorkflows = true;
  if (typecheckFile(path)) scan.typecheck = true;
  if (isMetaOnly(path) || testLike.test(path)) return;

  if (rootBuildFile(path)) {
    addAllArtifacts(scan);
    return;
  }

  if (path === "LICENSE" || path === "THIRD_PARTY_NOTICES.md") {
    scan.cli = true;
    scan.cliPackaging = true;
    for (const platform of allPlatforms) {
      scan.desktop.add(platform);
      scan.desktopPackaging.add(platform);
    }
    scan.crosscutting = true;
    return;
  }

  if (installer.test(path)) {
    scan.cli = true;
    scan.cliPackaging = true;
    scan.webJob = true;
    scan.relayDeploy = true;
    return;
  }

  if (path.startsWith("scripts/")) {
    // CI-only helpers are exercised by the lint and test gates themselves. Release/build tooling is a
    // real artifact input; an unknown script stays conservative rather than pretending to be local.
    if (path === "scripts/release.ts" || path === "scripts/vendor-effect.ts") addAllArtifacts(scan);
    else if (path === "scripts/host-release.ts") {
      scan.cli = true;
      scan.cliPackaging = true;
    } else if (path === "scripts/merge-update-files.ts") {
      scan.desktop.add("linux");
      scan.desktopPackaging.add("linux");
    } else if (!ciOnlyScripts.has(path)) addAllArtifacts(scan);
    scan.crosscutting = true;
    return;
  }

  if (path === ".github/workflows/ci-build.yml" || path === ".github/workflows/ci.yml") {
    addAllArtifacts(scan);
    return;
  }
  if (path === ".github/workflows/package-cli.yml") {
    scan.cli = true;
    scan.cliPackaging = true;
    scan.crosscutting = true;
    return;
  }
  if (
    path === ".github/actions/setup/action.yml" ||
    path === ".github/actions/react-compiler-cache/action.yml"
  ) {
    addAllArtifacts(scan);
    return;
  }
  if (path === ".github/actions/package/action.yml") {
    for (const platform of allPlatforms) {
      scan.desktop.add(platform);
      scan.desktopPackaging.add(platform);
    }
    scan.crosscutting = true;
    return;
  }
  if (path === ".github/actions/web/action.yml") {
    scan.webJob = true;
    scan.webFull = true;
    scan.relayDeploy = true;
    scan.crosscutting = true;
    return;
  }

  const workspace = workspaceOf(path);
  if (workspace === undefined) return;

  let surfaces = 0;
  if (desktopWorkspaces.has(workspace)) {
    for (const platform of desktopPlatforms(path)) {
      scan.desktop.add(platform);
      if (workspace === "apps/desktop") scan.desktopPackaging.add(platform);
    }
    surfaces += 1;
  }
  if (cliWorkspaces.has(workspace)) {
    scan.cli = true;
    if (
      path === "apps/cli/package.json" ||
      path.startsWith("apps/cli/scripts/") ||
      path.startsWith("apps/cli/bin/")
    ) {
      scan.cliPackaging = true;
    }
    surfaces += 1;
  }
  if (webWorkspaces.has(workspace)) {
    scan.webJob = true;
    // The web action's narrower mode builds only the website. Every non-site input to the relay
    // bundle, including the Worker itself and the UI it embeds, needs the full relay build.
    if (workspace !== "apps/site") scan.webFull = true;
    if (relayDeployWorkspaces.has(workspace)) scan.relayDeploy = true;
    surfaces += 1;
  }
  if (webUiWorkspaces.has(workspace)) scan.webFull = true;
  if (surfaces > 1 || !leafWorkspaces.has(workspace)) scan.crosscutting = true;
};

const scanPaths = (changes: readonly FileChange[] | undefined): Scan => {
  const scan = emptyScan();
  if (changes === undefined) {
    addAllArtifacts(scan);
    scan.lintWorkflows = true;
    scan.typecheck = true;
    return scan;
  }
  for (const { path } of changes) scanPath(scan, path);
  return scan;
};

/** Plans every gate from the event diff and, for publishable nightlies, every shipped artifact. */
export const planJobs = ({
  event,
  baseRef,
  changes,
  sinceDeployment,
  publish = false,
}: PlanInput): JobPlan => {
  const scheduled = event === "schedule";
  const publishNightly = (scheduled || event === "workflow_dispatch") && publish;
  if (scheduled && !publishNightly) {
    return {
      lint: false,
      lintWorkflows: false,
      typecheck: false,
      tests: noTests,
      testLinux: false,
      testWindows: false,
      testMacos: false,
      webJob: false,
      web: "site",
      cli: false,
      cliAll: false,
      cliMacos: false,
      packageLinux: false,
      packageWindows: false,
      packageMacos: false,
      deploy: "none",
    };
  }

  const everything = publishNightly || event === "workflow_dispatch" || event === "workflow_call";
  const eventScan = everything ? scanPaths(undefined) : scanPaths(changes);

  const tests = everything ? fullTests : selectTests(changes);
  const testsRun = tests.kind !== "none";
  const relayOnlyTests =
    tests.kind === "selected" &&
    tests.filters.length > 0 &&
    tests.filters.every((filter) => filter.startsWith("apps/relay/test/"));
  // macOS runners are scarce and queue for many minutes, so a push to main checks Linux and Windows
  // only: the PR, or a direct push's local pre-push verify on a Mac, already covered macOS, and the
  // nightly builds and signs every Mac artifact.
  const push = event === "push";

  if (publishNightly) addAllArtifacts(eventScan);
  // A push deploys every relay or site change since the last deployment, not just its own: the run
  // that carried a change may have failed or been superseded before deploying it.
  const relayDeploy = push && scanPaths(sinceDeployment).relayDeploy;

  const packageAllConsumers = everything || event === "merge_group";
  const desktopTargets = packageAllConsumers ? eventScan.desktop : eventScan.desktopPackaging;
  const desktop = desktopTargets.size > 0;
  const packageLinux = desktop && desktopTargets.has("linux");
  const packageWindows = desktop && desktopTargets.has("windows");
  const packageMacos = desktop && desktopTargets.has("macos");
  const cli = packageAllConsumers ? eventScan.cli : eventScan.cliPackaging;
  const stacked = event === "pull_request" && baseRef !== undefined && baseRef !== "" && baseRef !== "main";

  return {
    lint: true,
    lintWorkflows: everything || eventScan.lintWorkflows,
    typecheck: everything || eventScan.typecheck,
    tests,
    testLinux: testsRun,
    testWindows: testsRun && !relayOnlyTests,
    testMacos: testsRun && !relayOnlyTests && !push && (!stacked || eventScan.crosscutting),
    webJob: everything || eventScan.webJob || relayDeploy,
    web: everything || eventScan.webFull ? "full" : "site",
    cli: everything || cli,
    cliAll: everything || event === "merge_group" || eventScan.cliPackaging,
    cliMacos: !push,
    packageLinux: everything || packageLinux,
    packageWindows: everything || packageWindows,
    packageMacos: everything || (packageMacos && !push),
    deploy: publishNightly ? "nightly" : relayDeploy ? "relay" : "none",
  };
};

const bool = (value: boolean) => (value ? "true" : "false");

const git = (...args: string[]): string | undefined => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return undefined;
  }
};

const diff = (range: string): FileChange[] | undefined => {
  const output = git("diff", "--no-renames", "--name-status", "-z", range);
  return output === undefined ? undefined : parseNameStatus(output);
};

/** The commit the relay was last deployed from, as .github/actions/deploy-relay records it. */
const lastDeployment = (): string | undefined => {
  const repository = process.env["GITHUB_REPOSITORY"];
  if (repository === undefined || repository === "") return undefined;
  try {
    const sha = execFileSync(
      "gh",
      ["api", `repos/${repository}/deployments?environment=relay&per_page=1`, "--jq", ".[0].sha // empty"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return sha === "" ? undefined : sha;
  } catch {
    return undefined;
  }
};

const validRevision = (revision: string | undefined): revision is string =>
  revision !== undefined &&
  revision !== "" &&
  !/^0+$/.test(revision) &&
  git("cat-file", "-e", `${revision}^{commit}`) !== undefined;

if (import.meta.main) {
  const event = process.env["GITHUB_EVENT_NAME"] ?? "workflow_dispatch";
  const head = process.env["HEAD"] ?? "HEAD";
  let changes: FileChange[] | undefined;
  let sinceDeployment: FileChange[] | undefined;

  if (event !== "workflow_dispatch" && event !== "workflow_call" && event !== "schedule") {
    const base = process.env["BASE"];
    changes = validRevision(base) ? diff(`${base}...${head}`) : undefined;
  }
  if (event === "push") {
    // Compares trees rather than from the merge base: a force push that drops a deployed commit
    // must deploy again too.
    const deployed = lastDeployment();
    sinceDeployment = validRevision(deployed) ? diff(`${deployed}..${head}`) : undefined;
    console.log(
      deployed === undefined
        ? "No recorded relay deployment; planning one."
        : `Relay last deployed from ${deployed}.`,
    );
  }

  const plan = planJobs({
    event,
    baseRef: process.env["GITHUB_BASE_REF"],
    ...(changes === undefined ? {} : { changes }),
    ...(sinceDeployment === undefined ? {} : { sinceDeployment }),
    publish: process.env["RELEASE_PUBLISH"] === "true",
  });
  const encoded: Record<string, string> = {
    lint: bool(plan.lint),
    lint_workflows: bool(plan.lintWorkflows),
    typecheck: bool(plan.typecheck),
    test_linux: bool(plan.testLinux),
    test_windows: bool(plan.testWindows),
    test_macos: bool(plan.testMacos),
    tests: plan.tests.kind === "selected" ? JSON.stringify(plan.tests.filters) : "[]",
    web_job: bool(plan.webJob),
    web: plan.web,
    cli: bool(plan.cli),
    cli_all: bool(plan.cliAll),
    cli_macos: bool(plan.cliMacos),
    package_linux: bool(plan.packageLinux),
    package_windows: bool(plan.packageWindows),
    package_macos: bool(plan.packageMacos),
    deploy: plan.deploy,
  };
  const output = process.env["GITHUB_OUTPUT"];
  if (output !== undefined) {
    appendFileSync(
      output,
      Object.entries(encoded)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
  const testDescription =
    plan.tests.kind === "full"
      ? "the full test suite"
      : plan.tests.kind === "none"
        ? "no tests"
        : `tests filtered to ${plan.tests.filters.join(", ")}`;
  console.log(
    [
      `CI plan: ${testDescription}; web ${plan.webJob ? plan.web : "skipped"};`,
      `CLI ${plan.cli ? (plan.cliAll ? (plan.cliMacos ? "all targets" : "all but macOS targets") : "fast targets") : "skipped"};`,
      `desktop ${
        [plan.packageLinux && "linux", plan.packageWindows && "windows", plan.packageMacos && "macos"]
          .filter((platform) => platform !== false)
          .join("/") || "skipped"
      }; deploy ${plan.deploy}.`,
    ].join(" "),
  );
  if (output === undefined) {
    for (const [key, value] of Object.entries(encoded)) console.log(`${key}=${value}`);
  }
}
