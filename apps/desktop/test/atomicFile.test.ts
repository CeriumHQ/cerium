import { describe, expect, it } from "@effect/vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFileAtomicSync } from "../src/atomicFile.ts";

describe("writeFileAtomicSync", () => {
  it("replaces a settings file without leaving a temporary file behind", () => {
    const root = mkdtempSync(join(tmpdir(), "cerium-atomic-"));
    try {
      const file = join(root, "setting.json");
      writeFileSync(file, "old");
      writeFileAtomicSync(file, "new");
      expect(readFileSync(file, "utf8")).toBe("new");
      expect(readdirSync(root)).toEqual(["setting.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("cleans up and leaves the original in place when the replacement can't complete", () => {
    const root = mkdtempSync(join(tmpdir(), "cerium-atomic-"));
    const original = join(root, "original");
    try {
      mkdirSync(original);
      writeFileSync(join(original, "kept"), "yes");
      expect(() => writeFileAtomicSync(original, "new")).toThrow(/./);
      expect(readFileSync(join(original, "kept"), "utf8")).toBe("yes");
      expect(readdirSync(root)).toEqual(["original"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
