import { describe, expect, it } from "vite-plus/test";

import { selectedTests, testFilters } from "../ci-tests.ts";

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
