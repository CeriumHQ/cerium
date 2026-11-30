// Runs the CI test suite, either whole or with the path filters scripts/ci-plan.ts chose. A full run
// also writes verified per-file timings for the workflow to upload; a scoped run doesn't, since its
// partial timings must never replace the complete timing artifact.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export { selectedTests } from "./ci-plan.ts";

/** Reads the planner's JSON filters. Anything malformed means the full suite, never no tests. */
export const testFilters = (value: string | undefined): string[] => {
  if (value === undefined || value === "") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((filter) => typeof filter === "string")) return parsed;
  } catch {
    // Fall through to the full suite.
  }
  return [];
};

if (import.meta.main) {
  if (process.argv[2] === "plan") throw new Error("CI planning moved to scripts/ci-plan.ts.");
  const filters = testFilters(process.env["TEST_FILTERS"]);
  const temp = process.env["RUNNER_TEMP"];
  const report = filters.length === 0 && temp ? join(temp, "vitest-results.json") : undefined;
  const reporters = report ? ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`] : [];
  const run = spawnSync("bun", ["run", "test", "--run", ...reporters, ...filters], { stdio: "inherit" });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
  if (run.status === 0 && report && temp) {
    const { testResults } = JSON.parse(readFileSync(report, "utf8")) as {
      testResults: { name: string; startTime: number; endTime: number }[];
    };
    const expected = new Set(
      execFileSync("git", ["ls-files", "-z", "*.test.ts"], { encoding: "utf8" }).split("\0").filter(Boolean),
    );
    const timings: Record<string, number> = {};
    for (const result of testResults) {
      const file = relative(process.cwd(), result.name).split(sep).join("/");
      if (!expected.delete(file)) throw new Error(`Unexpected or duplicate test module: ${file}`);
      const ms = result.endTime - result.startTime;
      if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid file duration for ${file}: ${ms}`);
      timings[file] = Math.ceil(ms);
    }
    if (expected.size) throw new Error(`Missing test modules: ${[...expected].join(", ")}`);
    console.log(`Verified all ${testResults.length} tracked test modules.`);
    writeFileSync(join(temp, "test-file-times.json"), JSON.stringify(timings, null, 2));
  }
}
