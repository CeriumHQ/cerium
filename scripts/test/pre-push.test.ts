import { describe, expect, it } from "vite-plus/test";

import { pushedRanges, pushesMain, touchesThirdPartyNotices, withoutRepository } from "../pre-push.ts";

const sha = (digit: string) => digit.repeat(40);

describe("pre-push", () => {
  it("checks what each pushed ref adds, and nothing for a deleted one", () => {
    const input = [
      `refs/heads/main ${sha("a")} refs/heads/main ${sha("b")}`,
      `refs/heads/new ${sha("c")} refs/heads/new ${sha("0")}`,
      `(delete) ${sha("0")} refs/heads/old ${sha("d")}`,
      "",
    ].join("\n");
    const ranges = pushedRanges(input);
    expect(ranges).toEqual([
      { base: sha("b"), head: sha("a"), remoteRef: "refs/heads/main" },
      { base: sha("0"), head: sha("c"), remoteRef: "refs/heads/new" },
    ]);
    expect(pushesMain(ranges)).toBe(true);
    expect(pushesMain([ranges[1]!])).toBe(false);
    expect(pushedRanges("")).toEqual([]);
  });

  it("spots changes that can regenerate third-party notices", () => {
    for (const path of [
      "package.json",
      "apps/cli/package.json",
      "bun.lock",
      "patches/app-builder-lib@26.17.0.patch",
      "scripts/generate-third-party-notices.ts",
      "THIRD_PARTY_NOTICES.md",
      "apps/site/public/THIRD_PARTY_NOTICES.txt",
    ]) {
      expect(touchesThirdPartyNotices([path])).toBe(true);
    }
    expect(touchesThirdPartyNotices(["apps/cli/src/main.ts", "docs/package.json.md"])).toBe(false);
  });

  it("runs the checks outside the repository git ran the hook for", () => {
    const env = {
      GIT_DIR: "C:/repo/.git/worktrees/x",
      GIT_INDEX_FILE: "index",
      GIT_SSH_COMMAND: "ssh",
      PATH: "/bin",
    };
    expect(withoutRepository(env, ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"])).toEqual({
      GIT_SSH_COMMAND: "ssh",
      PATH: "/bin",
    });
  });
});
