import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { preventHostSleep } from "../src/hostSleep.ts";

it.each([
  ["darwin", "/usr/bin/caffeinate", "-w"],
  ["linux", "systemd-inhibit", "--what=idle:sleep"],
  ["win32", "powershell.exe", "-NonInteractive"],
] as const)("releases the %s power helper when the host stops", async (platform, file, argument) => {
  const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
    stdio: ["pipe", "ignore", "ignore"],
  });
  const start = vi.fn<(file: string, args: string[]) => typeof child>().mockReturnValue(child);
  const closed = once(child, "close");
  const release = preventHostSleep(platform, start);
  try {
    expect(start).toHaveBeenCalledWith(file, expect.arrayContaining([argument]));
  } finally {
    release();
    await closed;
  }
  expect(child.stdin.writableEnded).toBe(true);
});

it("keeps running when the Linux power manager is unavailable", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const child = spawn("cerium-missing-power-manager-for-test", [], { stdio: ["pipe", "ignore", "ignore"] });
  const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
  const release = preventHostSleep("linux", () => child);
  try {
    await closed;
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ENOENT"));
  } finally {
    release();
    warn.mockRestore();
  }
});
