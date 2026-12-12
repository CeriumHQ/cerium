// Runs the CI test suite, either whole, sharded across runners, or with the path filters
// scripts/ci-plan.ts chose. Unfiltered runs (including sharded ones) verify that every tracked
// test module assigned to this runner executed and write verified per-file timings; scoped runs
// skip timing output so partial runs never replace full-suite timings.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export { selectedTests } from "./ci-plan.ts";

/** Mirrors vite.config.ts's browser and loopback project lists. */
export const BROWSER_TESTS: readonly string[] = [
  "packages/browser/test/page.test.ts",
  "packages/browser/test/shutdown.test.ts",
  "packages/artifacts/test/preview.test.ts",
];
export const LOOPBACK_TESTS: readonly string[] = ["apps/backend/test/linkHandoff.test.ts"];

export type ShardPart =
  | { readonly kind: "unit"; readonly index: number; readonly total: number }
  | { readonly kind: "browser" }
  | { readonly kind: "loopback" };

export interface ShardRun {
  readonly project: "unit" | "browser" | "loopback";
  readonly files: readonly string[];
}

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

/** Parses TEST_SHARD (e.g. `unit:1/2`, `browser+loopback`, `unit:2/2+browser`). Empty/`all` means unsharded. */
export const parseShard = (value: string | undefined): ShardPart[] | undefined => {
  if (value === undefined || value === "" || value === "all") return undefined;
  const parts: ShardPart[] = [];
  const seen = new Set<string>();
  for (const token of value.split("+")) {
    if (token === "browser" || token === "loopback") {
      if (seen.has(token)) throw new Error(`Duplicate shard part: ${token}`);
      seen.add(token);
      parts.push({ kind: token });
      continue;
    }
    const match = /^unit:([1-9]\d*)\/([1-9]\d*)$/.exec(token);
    if (match === null) throw new Error(`Invalid TEST_SHARD token: ${token}`);
    const index = Number(match[1]);
    const total = Number(match[2]);
    if (index > total) throw new Error(`Invalid TEST_SHARD range: ${token}`);
    if (seen.has("unit")) throw new Error(`Duplicate unit shard part: ${token}`);
    seen.add("unit");
    parts.push({ kind: "unit", index, total });
  }
  if (parts.length === 0) throw new Error(`Empty TEST_SHARD: ${value}`);
  return parts;
};

/** Deterministic bucket for unit-test sharding, stable across file additions and deletions. */
export const unitShardBucket = (file: string, total: number): number =>
  createHash("sha256").update(file).digest().readUInt32BE(0) % total;

/** Splits tracked test modules into ordered Vitest project runs for this shard. */
export const partitionTests = (tracked: readonly string[], parts: readonly ShardPart[]): ShardRun[] => {
  const trackedSet = new Set(tracked);
  const browserSet = new Set(BROWSER_TESTS);
  const loopbackSet = new Set(LOOPBACK_TESTS);
  for (const file of [...BROWSER_TESTS, ...LOOPBACK_TESTS]) {
    if (!trackedSet.has(file)) throw new Error(`Configured isolated test module not tracked: ${file}`);
  }
  const unit = tracked.filter((file) => !browserSet.has(file) && !loopbackSet.has(file)).sort();
  const unitPart = parts.find((part): part is Extract<ShardPart, { kind: "unit" }> => part.kind === "unit");
  const runs: ShardRun[] = [];
  // Keep unit before browser and browser before loopback, matching vite.config.ts groupOrder.
  if (unitPart !== undefined) {
    runs.push({
      project: "unit",
      files: unit.filter((file) => unitShardBucket(file, unitPart.total) === unitPart.index - 1),
    });
  }
  if (parts.some((part) => part.kind === "browser")) {
    runs.push({ project: "browser", files: [...BROWSER_TESTS] });
  }
  if (parts.some((part) => part.kind === "loopback")) {
    runs.push({ project: "loopback", files: [...LOOPBACK_TESTS] });
  }
  return runs;
};

interface VitestReport {
  readonly testResults: { readonly name: string; readonly startTime: number; readonly endTime: number }[];
}

const verifyAndRecordTimings = (
  results: readonly VitestReport["testResults"][number][],
  expectedFiles: readonly string[],
  temp: string,
  label: string,
) => {
  const expected = new Set(expectedFiles);
  const timings: Record<string, number> = {};
  for (const result of results) {
    const file = relative(process.cwd(), result.name).split(sep).join("/");
    if (!expected.delete(file)) throw new Error(`Unexpected or duplicate test module: ${file}`);
    const ms = result.endTime - result.startTime;
    if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid file duration for ${file}: ${ms}`);
    timings[file] = Math.ceil(ms);
  }
  if (expected.size) throw new Error(`Missing test modules: ${[...expected].join(", ")}`);
  console.log(`Verified all ${results.length} ${label} test modules.`);
  writeFileSync(join(temp, "test-file-times.json"), JSON.stringify(timings, null, 2));
};

if (import.meta.main) {
  if (process.argv[2] === "plan") throw new Error("CI planning moved to scripts/ci-plan.ts.");
  const filters = testFilters(process.env["TEST_FILTERS"]);
  const temp = process.env["RUNNER_TEMP"];
  const shard = filters.length === 0 ? parseShard(process.env["TEST_SHARD"]) : undefined;

  if (shard === undefined) {
    const report = filters.length === 0 && temp ? join(temp, "vitest-results.json") : undefined;
    const reporters = report ? ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`] : [];
    const run = spawnSync("bun", ["run", "test", "--run", ...reporters, ...filters], { stdio: "inherit" });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
    if (run.status === 0 && report && temp) {
      const { testResults } = JSON.parse(readFileSync(report, "utf8")) as VitestReport;
      const expected = execFileSync("git", ["ls-files", "-z", "*.test.ts"], { encoding: "utf8" })
        .split("\0")
        .filter(Boolean);
      verifyAndRecordTimings(testResults, expected, temp, "tracked");
    }
  } else {
    const tracked = execFileSync("git", ["ls-files", "-z", "*.test.ts"], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean);
    const runs = partitionTests(tracked, shard);
    const allResults: VitestReport["testResults"][number][] = [];
    let failedStatus = 0;
    for (const [index, { project, files }] of runs.entries()) {
      if (files.length === 0) continue;
      const report = temp ? join(temp, `vitest-results-${index}.json`) : undefined;
      const reporters = report
        ? ["--reporter=default", "--reporter=json", `--outputFile.json=${report}`]
        : [];
      const run = spawnSync("bun", ["run", "test", "--run", `--project=${project}`, ...reporters, ...files], {
        stdio: "inherit",
      });
      if (run.error) throw run.error;
      if ((run.status ?? 1) !== 0) {
        failedStatus = run.status ?? 1;
        break;
      }
      if (report) {
        const { testResults } = JSON.parse(readFileSync(report, "utf8")) as VitestReport;
        allResults.push(...testResults);
      }
    }
    process.exitCode = failedStatus;
    if (failedStatus === 0 && temp) {
      const expected = runs.flatMap(({ files }) => files);
      verifyAndRecordTimings(allResults, expected, temp, `shard (${process.env["TEST_SHARD"]})`);
    }
  }
}
