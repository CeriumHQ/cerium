import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { gatherPackages, mergeUpdateFiles } from "../merge-update-files.ts";

const feed = (file: string, hash: string, size: number, version = "1.2.3") =>
  [
    `version: ${version}`,
    "files:",
    `  - url: ${file}`,
    `    sha512: ${hash}`,
    `    size: ${size}`,
    `path: ${file}`,
    `sha512: ${hash}`,
    "releaseDate: '2026-11-29T00:00:00.000Z'",
    "",
  ].join("\n");

describe("release artifact collection", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cerium-release-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const put = (platform: string, file: string, content: string) => {
    const dir = join(root, "from", platform);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  it("keeps single platform feeds byte for byte", () => {
    const feeds = ["latest.yml", "latest-mac.yml", "latest-linux.yml"];
    for (const name of feeds) put(name + "-runner", name, "version: 1.2.3\n");
    gatherPackages(join(root, "from"), join(root, "out"));
    for (const name of feeds) expect(readFileSync(join(root, "out", name), "utf8")).toBe("version: 1.2.3\n");
  });
  it("merges shared Linux update feeds across targets in sorted folder order", () => {
    put("rpm", "cerium-1.2.3.x86_64.rpm", "rpm-bin");
    put("rpm", "nightly-linux.yml", feed("cerium-1.2.3.x86_64.rpm", "rpm-hash", 3));
    put("deb", "cerium_1.2.3_amd64.deb", "deb-bin");
    put("deb", "nightly-linux.yml", feed("cerium_1.2.3_amd64.deb", "deb-hash", 2));
    put("AppImage", "Cerium-1.2.3-x86_64.AppImage", "appimage-bin");
    put("AppImage", "nightly-linux.yml", feed("Cerium-1.2.3-x86_64.AppImage", "appimage-hash", 1));
    gatherPackages(join(root, "from"), join(root, "out"));
    expect(readFileSync(join(root, "out", "nightly-linux.yml"), "utf8")).toBe(
      [
        "version: 1.2.3",
        "files:",
        "  - url: Cerium-1.2.3-x86_64.AppImage",
        "    sha512: appimage-hash",
        "    size: 1",
        "  - url: cerium_1.2.3_amd64.deb",
        "    sha512: deb-hash",
        "    size: 2",
        "  - url: cerium-1.2.3.x86_64.rpm",
        "    sha512: rpm-hash",
        "    size: 3",
        "path: Cerium-1.2.3-x86_64.AppImage",
        "sha512: appimage-hash",
        "releaseDate: '2026-11-29T00:00:00.000Z'",
        "",
      ].join("\n"),
    );
    expect(readFileSync(join(root, "out", "Cerium-1.2.3-x86_64.AppImage"), "utf8")).toBe("appimage-bin");
    expect(readFileSync(join(root, "out", "cerium_1.2.3_amd64.deb"), "utf8")).toBe("deb-bin");
    expect(readFileSync(join(root, "out", "cerium-1.2.3.x86_64.rpm"), "utf8")).toBe("rpm-bin");
  });
  it("rejects colliding non-update files before moving anything", () => {
    put("one", "Cerium.AppImage", "one");
    put("two", "Cerium.AppImage", "two");
    expect(() => gatherPackages(join(root, "from"), join(root, "out"))).toThrow("Multiple runners");
    expect(readFileSync(join(root, "from", "one", "Cerium.AppImage"), "utf8")).toBe("one");
  });
  it("refuses update feeds of different versions before moving anything", () => {
    put("AppImage", "latest-linux.yml", feed("Cerium-1.2.3-x86_64.AppImage", "a", 1, "1.2.3"));
    put("deb", "latest-linux.yml", feed("cerium_1.2.4_amd64.deb", "b", 2, "1.2.4"));
    put("AppImage", "Cerium-1.2.3-x86_64.AppImage", "bin");
    expect(() => gatherPackages(join(root, "from"), join(root, "out"))).toThrow(/different versions/);
    expect(readFileSync(join(root, "from", "AppImage", "Cerium-1.2.3-x86_64.AppImage"), "utf8")).toBe("bin");
  });
  it("deduplicates repeated file entries and handles CRLF line endings", () => {
    const merged = mergeUpdateFiles([
      feed("Cerium-1.2.3-x86_64.AppImage", "a", 1).replace(/\n/g, "\r\n"),
      feed("Cerium-1.2.3-x86_64.AppImage", "a", 1),
    ]);
    expect(merged.match(/- url:/g)).toHaveLength(1);
  });
});
