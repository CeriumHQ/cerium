import { spawn } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";

import { shutdownProcessTrees } from "../dev.ts";

const groupExists = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH");
  }
};

describe("dev process cleanup", () => {
  it.skipIf(process.platform === "win32")(
    "kills a POSIX process group after its wrapper exits, even when a child ignores SIGTERM",
    async () => {
      const wrapper = spawn(
        process.execPath,
        [
          "-e",
          "require('node:child_process').spawn(process.execPath,['-e','process.on(\"SIGTERM\",()=>{});setInterval(()=>{},1000)'],{stdio:'ignore'}).unref()",
        ],
        { detached: true, stdio: "ignore" },
      );
      const pid = wrapper.pid;
      expect(pid).toBeDefined();
      if (pid === undefined) return;
      try {
        await new Promise((resolve) => wrapper.once("exit", resolve));
        expect(groupExists(pid)).toBe(true);

        await shutdownProcessTrees([wrapper], 60);
        expect(groupExists(pid)).toBe(false);
      } finally {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The group is already gone when the check passed.
        }
      }
    },
  );
});
