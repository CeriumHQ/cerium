// Runs before every `git push`, from .vite-hooks/pre-push, which `bun install` sets up.
// Direct pushes to `main` run the full local gate (`bun run verify`, commit-message lint,
// third-party notice validation, and workflow linters when `.github/` changed). Pushes to feature/PR
// branches run the fast gate (commit-message lint, third-party notice validation, `bun run check`,
// and workflow linters when `.github/` changed) so branches push in seconds and offload typecheck +
// 3-OS tests to GitHub Actions. Each check runs even when
// an earlier one fails, so one push reports every problem. Verify checks the working tree, which
// can hold another thread's unfinished work.
//
// Usage: node scripts/pre-push.ts, with git's pre-push lines on stdin
// (`<local ref> <local sha> <remote ref> <remote sha>`). Without them it checks origin/main..HEAD.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Pushed {
  /** The remote's commit before the push; all zeros for a new branch. */
  readonly base: string;
  readonly head: string;
  readonly remoteRef: string;
}

const zeros = /^0+$/;

/** What each pushed ref adds, from git's pre-push lines. A deleted ref adds nothing. */
export const pushedRanges = (input: string): Pushed[] =>
  input
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .flatMap(([, head = "", remoteRef = "", base = ""]) =>
      head === "" || zeros.test(head) ? [] : [{ base, head, remoteRef }],
    );

/** Whether any pushed ref targets `main`, which gets the full local verification suite. */
export const pushesMain = (ranges: readonly Pushed[]): boolean =>
  ranges.some((range) => range.remoteRef === "refs/heads/main");

/** Whether a push changing these paths needs the workflow linters. */
export const touchesWorkflows = (paths: readonly string[]): boolean =>
  paths.some((path) => path.startsWith(".github/"));

/** Whether a push changing these paths can change the generated third-party notices. */
export const touchesThirdPartyNotices = (paths: readonly string[]): boolean =>
  paths.some(
    (path) =>
      path === "bun.lock" ||
      path === "THIRD_PARTY_NOTICES.md" ||
      path === "apps/site/public/THIRD_PARTY_NOTICES.txt" ||
      path === "scripts/generate-third-party-notices.ts" ||
      path.startsWith("patches/") ||
      /(?:^|\/)package\.json$/.test(path),
  );

/**
 * The environment without the repository git hands its hooks (`git rev-parse --local-env-vars`).
 * From a linked worktree its GIT_DIR is absolute, and the tests' own throwaway repositories would
 * resolve to it instead of themselves.
 */
export const withoutRepository = (
  env: NodeJS.ProcessEnv,
  localVars: readonly string[],
): NodeJS.ProcessEnv => {
  const local = new Set(localVars);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !local.has(name)));
};

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const inHistory = (rev: string): boolean => {
    if (rev === "" || zeros.test(rev)) return false;
    try {
      git("cat-file", "-e", `${rev}^{commit}`);
      return true;
    } catch {
      return false;
    }
  };
  const mergeBase = (head: string): string | undefined => {
    try {
      return git("merge-base", "origin/main", head);
    } catch {
      return undefined;
    }
  };
  const env = withoutRepository(process.env, git("rev-parse", "--local-env-vars").split(/\r?\n/));
  // `> label` and `< label: passed|failed` bracket each check: Cerium's `push` tool shows them as steps.
  const run = (label: string, command: string, args: readonly string[]): boolean => {
    console.log(`\n> ${label}`);
    // The shell finds bun however it's installed (bun.exe, or a .cmd shim on Windows).
    const shell = command !== process.execPath;
    const ok = spawnSync(command, args, { cwd: root, stdio: "inherit", shell, env }).status === 0;
    console.log(`< ${label}: ${ok ? "passed" : "failed"}`);
    return ok;
  };

  const input = process.stdin.isTTY ? "" : readFileSync(0, "utf8");
  const ranges =
    input.trim() === ""
      ? [{ base: git("rev-parse", "origin/main"), head: "HEAD", remoteRef: "refs/heads/main" }]
      : pushedRanges(input);

  let passed = true;
  if (ranges.length > 0) {
    let workflows = false;
    let notices = false;
    for (const { base, head } of ranges) {
      const diffBase = inHistory(base) ? base : mergeBase(head);
      passed =
        run("Commit messages", process.execPath, [
          join(root, "scripts", "check-commits.ts"),
          diffBase ?? base,
          head,
        ]) && passed;
      const paths = diffBase === undefined ? [] : git("diff", "--name-only", diffBase, head).split("\n");
      workflows ||= diffBase === undefined || touchesWorkflows(paths);
      notices ||= diffBase === undefined || touchesThirdPartyNotices(paths);
    }
    if (notices) passed = run("Third-party notices", "bun run notices:check", []) && passed;
    if (workflows) passed = run("Workflows", "bun run lint:workflows", []) && passed;
    passed = pushesMain(ranges)
      ? run("Verify", "bun run verify", []) && passed
      : run("Format and lint", "bun run check", []) && passed;
  }

  if (!passed) {
    console.error("\nThe push stopped: CI would fail on what failed above. Fix it, commit, and push again.");
    process.exitCode = 1;
  }
}
