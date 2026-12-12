import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vite-plus/test";

import {
  BROWSER_TESTS,
  LOOPBACK_TESTS,
  parseShard,
  partitionTests,
  selectedTests,
  testFilters,
} from "../ci-tests.ts";

describe("PR test selection", () => {
  it("runs each changed test and the relay suite when Worker code changes", () => {
    const paths = ["apps/relay/src/index.ts", "apps/relay/src/http.ts", "packages/store/test/store.test.ts"];
    expect(selectedTests(paths.map((path) => `M\0${path}\0`).join(""))).toEqual({
      kind: "selected",
      filters: ["apps/relay/test/", "packages/store/test/store.test.ts"],
    });
  });

  it("uses the full suite if any path is shared, removed, unrecognized or malformed", () => {
    for (const record of [
      "M\0bun.lock\0",
      "M\0apps/relay/migrations/0001.sql\0",
      "D\0apps/relay/test/sync.test.ts\0",
      "M\0packages/protocol/src/schema.ts\0",
      "M\0scripts/test-setup.ts\0",
      "M\0apps/relay/test/bad\nname.test.ts\0",
      "M\0unfinished",
    ]) {
      expect(selectedTests(`A\0apps/relay/test/limits.test.ts\0${record}`)).toEqual({ kind: "full" });
    }
  });

  it("skips the suite for site, documentation and workflow-only changes", () => {
    for (const record of [
      "M\0apps/site/src/home.ts\0",
      "M\0apps/site/vite.config.ts\0",
      "M\0README.md\0",
      "M\0AGENTS.md\0",
      "M\0CHANGELOG.md\0",
      "M\0.github/workflows/ci-build.yml\0",
    ]) {
      expect(selectedTests(record)).toEqual({ kind: "none" });
    }
  });
});

describe("runner filters", () => {
  it("reads only a JSON string array and otherwise uses the full suite", () => {
    expect(testFilters('["apps/ui/test/"]')).toEqual(["apps/ui/test/"]);
    expect(testFilters("[]")).toEqual([]);
    expect(testFilters(undefined)).toEqual([]);
    expect(testFilters("apps/ui/test/")).toEqual([]);
    expect(testFilters('{"filter":"apps/ui/test/"}')).toEqual([]);
    expect(testFilters('["apps/ui/test/",2]')).toEqual([]);
  });
});

describe("test sharding", () => {
  it("parses valid shard specs and rejects malformed ones", () => {
    expect(parseShard(undefined)).toBeUndefined();
    expect(parseShard("")).toBeUndefined();
    expect(parseShard("all")).toBeUndefined();
    expect(parseShard("unit:1/2")).toEqual([{ kind: "unit", index: 1, total: 2 }]);
    expect(parseShard("browser+loopback")).toEqual([{ kind: "browser" }, { kind: "loopback" }]);
    expect(parseShard("unit:2/2+browser")).toEqual([
      { kind: "unit", index: 2, total: 2 },
      { kind: "browser" },
    ]);
    expect(() => parseShard("unit:3/2")).toThrow(/Invalid TEST_SHARD/);
    expect(() => parseShard("unit:0/2")).toThrow(/Invalid TEST_SHARD/);
    expect(() => parseShard("unknown")).toThrow(/Invalid TEST_SHARD/);
    expect(() => parseShard("browser+browser")).toThrow(/Duplicate/);
  });

  it("partitions every tracked test module disjointly across both Linux and Windows shard layouts", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "*.test.ts"], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean)
      .sort();

    for (const layout of [
      ["unit:1/2", "unit:2/2", "browser+loopback"],
      ["unit:1/2+loopback", "unit:2/2+browser"],
    ]) {
      const seen = new Set<string>();
      for (const spec of layout) {
        const runs = partitionTests(tracked, parseShard(spec)!);
        // Verify ordering invariant: unit < browser < loopback.
        const order = runs.map((run) => (run.project === "unit" ? 0 : run.project === "browser" ? 1 : 2));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        for (const file of runs.flatMap((run) => run.files)) {
          expect(seen.has(file)).toBe(false);
          seen.add(file);
        }
      }
      expect([...seen].sort()).toEqual(tracked);
    }

    for (const file of [...BROWSER_TESTS, ...LOOPBACK_TESTS]) {
      expect(tracked).toContain(file);
    }
  });
});
