import type { SessionOptions } from "@cerium/harness";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { classifyPermission } from "../src/policy.ts";

const decision = (cwd: string, fileName: string) =>
  classifyPermission(
    {
      cwd,
      model: "fixture",
      access: "acceptEdits",
      mcpServers: {},
      includeUserMcpServers: false,
    } satisfies SessionOptions,
    { permissionRequest: { kind: "write", fileName, canOfferSessionApproval: true } },
  ).decision;

describe("Copilot workspace write containment", () => {
  it("allows missing paths inside the workspace but follows symlinks before deciding", () => {
    const root = mkdtempSync(join(tmpdir(), "cerium-copilot-policy-"));
    const outside = mkdtempSync(join(tmpdir(), "cerium-copilot-outside-"));
    try {
      const workspace = join(root, "workspace");
      mkdirSync(workspace);
      expect(decision(workspace, join(workspace, "new", "deep", "file.txt"))).toBe("allow");

      const type = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(outside, join(workspace, "outside"), type);
      symlinkSync(join(workspace, "missing-target"), join(workspace, "dangling"), type);

      expect(decision(workspace, join(workspace, "outside", "file.txt"))).toBeUndefined();
      expect(decision(workspace, join(workspace, "outside", "new", "file.txt"))).toBeUndefined();
      expect(decision(workspace, join(workspace, "dangling", "file.txt"))).toBeUndefined();
      expect(decision(workspace, join(workspace, "dangling", "new", "file.txt"))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
