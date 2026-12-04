import { beforeEach, describe, expect, it } from "@effect/vitest";
import { normalize } from "node:path";

import { vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  opened: [] as Array<string>,
  selected: [] as Array<string>,
  directories: new Set<string>(),
  executable: new Set<string>(),
}));

vi.mock("electron", () => ({
  shell: {
    openPath: async (path: string) => {
      fake.opened.push(path);
      return "";
    },
    showItemInFolder: (path: string) => fake.selected.push(path),
  },
}));

vi.mock("node:fs/promises", () => ({
  stat: async (path: string) => ({
    isDirectory: () => fake.directories.has(path),
    isFile: () => true,
    mode: fake.executable.has(path) ? 0o755 : 0o644,
  }),
}));

const { openPath, windowsHasAlternateDataStream, windowsOpenAction } = await import("../src/openPath.ts");

beforeEach(() => {
  fake.opened.length = 0;
  fake.selected.length = 0;
  fake.directories.clear();
  fake.executable.clear();
});

describe("Windows openPath classification", () => {
  it("opens safe document and media kinds however their extension is capitalized", () => {
    for (const name of ["Report.PDF", "picture.PnG", "notes.MD", "video.MP4", "music.FLAC"]) {
      expect(windowsOpenAction(`C:\\Documents\\${name}`, false)).toBe("open");
    }
  });

  it("strips trailing dots and spaces before classifying the final name", () => {
    expect(windowsOpenAction("C:\\Documents\\Report.PDF .", false)).toBe("open");
    expect(windowsOpenAction("C:\\Documents\\setup.EXE.", false)).toBe("select");
    expect(windowsOpenAction("C:\\Documents\\script.PS1  ", false)).toBe("select");
  });

  it("selects dangerous, extensionless and unknown files rather than opening them", () => {
    for (const name of ["setup.exe", "script.js", "installer.msi", "archive", "data.qml"]) {
      expect(windowsOpenAction(`C:\\Documents\\${name}`, false)).toBe("select");
    }
  });

  it("does not let the safe allowlist override a PATHEXT executable kind", () => {
    expect(windowsOpenAction("C:\\Documents\\notes.txt", false, ".COM;.EXE;.TXT")).toBe("select");
    expect(windowsOpenAction("C:\\Documents\\notes.TXT", false, ".com;txt")).toBe("select");
    expect(windowsOpenAction("C:\\Documents\\notes.txt .", false, ".EXE;.TXT")).toBe("select");
    expect(windowsOpenAction("C:\\Documents\\report.pdf", false, ".EXE;.TXT")).toBe("open");
  });

  it("opens directories but rejects alternate data streams", () => {
    expect(windowsOpenAction("C:\\Documents\\unknown", true)).toBe("open");
    expect(windowsHasAlternateDataStream("C:\\Documents\\report.pdf:stream")).toBe(true);
    expect(windowsHasAlternateDataStream("\\\\server\\share\\report.pdf:stream")).toBe(true);
    expect(windowsHasAlternateDataStream("C:\\Documents\\report.pdf")).toBe(false);
    expect(windowsOpenAction("C:\\Documents\\report.pdf:stream", false)).toBe("reject");
  });

  it("uses the classification through the shell without executing a file", async () => {
    await openPath("C:\\Documents\\Report.PDF", "win32");
    await openPath("C:\\Documents\\unknown.qml", "win32");
    await openPath("C:\\Documents\\report.pdf:stream", "win32");

    expect(fake.opened).toEqual(["C:\\Documents\\Report.PDF"]);
    expect(fake.selected).toEqual(["C:\\Documents\\unknown.qml"]);

    vi.stubEnv("PATHEXT", ".EXE;.PDF");
    try {
      await openPath("C:\\Documents\\runtime.pdf", "win32");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(fake.selected).toEqual(["C:\\Documents\\unknown.qml", "C:\\Documents\\runtime.pdf"]);
  });

  it("navigates to a directory even when its name has no safe extension", async () => {
    fake.directories.add("C:\\Documents\\Folder");
    await openPath("C:\\Documents\\Folder", "win32");
    expect(fake.opened).toEqual(["C:\\Documents\\Folder"]);
    expect(fake.selected).toEqual([]);
  });
});

describe("non-Windows openPath behavior", () => {
  it("still selects Unix scripts and executable files instead of running them", async () => {
    // openPath normalizes with the host's separators, so build the expectations the same way.
    const [script, output, notes] = ["/tmp/script.sh", "/tmp/agent-output", "/tmp/notes.txt"].map(normalize);
    fake.executable.add(output!);
    await openPath("/tmp/script.sh", "linux");
    await openPath("/tmp/agent-output", "linux");
    await openPath("/tmp/notes.txt", "linux");

    expect(fake.selected).toEqual([script, output]);
    expect(fake.opened).toEqual([notes]);
  });
});
