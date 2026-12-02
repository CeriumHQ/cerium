import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  collectBundledPackages,
  noticeTargets,
  renderThirdPartyNotices,
  stageThirdPartyNotices,
} from "../generate-third-party-notices.ts";

const root = resolve(import.meta.dirname, "../..");

describe("third-party notices", () => {
  it("stays in sync with the generated bundled package closure", () => {
    const expected = renderThirdPartyNotices(root);
    expect(readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")).toBe(expected);
    expect(readFileSync(join(root, "apps/site/public/THIRD_PARTY_NOTICES.txt"), "utf8")).toBe(expected);
  });

  it("stages both generated notice files", () => {
    const repo = mkdtempSync(join(tmpdir(), "cerium-notices-stage-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      for (const target of noticeTargets) {
        const file = join(repo, ...target.split("/"));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, target);
      }
      stageThirdPartyNotices(repo);
      const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" })
        .split("\n")
        .filter(Boolean)
        .sort();
      expect(staged).toEqual([...noticeTargets].sort());
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("includes key bundled packages, EPL-2.0 source availability, NOTICE files, and no stale GSAP", () => {
    const packages = collectBundledPackages(root);
    const names = new Set(packages.map((pkg) => pkg.name));
    for (const required of [
      "react",
      "mermaid",
      "elkjs",
      "dompurify",
      "onnxruntime-web",
      "@huggingface/transformers",
      "@xterm/xterm",
      "three",
      "lenis",
      "@effect/platform-node",
    ]) {
      expect(names.has(required)).toBe(true);
    }

    const rendered = renderThirdPartyNotices(root);
    expect(rendered).toContain("Eclipse Public License 2.0");
    expect(rendered).toContain("https://github.com/kieler/elkjs");
    expect(rendered).toContain("Cerium elects Apache-2.0");
    expect(rendered).toContain("Upstream NOTICE files");
    expect(rendered).not.toMatch(/\bGSAP\b|GreenSock/i);
  });
});
