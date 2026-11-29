import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Older installed bootstraps can also enter the current release's restart loop from the CLI. */
export async function launch(root, argv) {
  const pointer = join(root, "current-version");
  const daemon = argv[0] === "run" || argv[0] === "ui";
  const env = { ...process.env, CERIUM_HOST_INSTALL_ROOT: root };
  if (daemon) env.CERIUM_HOST_SUPERVISOR_PID = String(process.pid);
  let child;
  let stopping = false;
  const stop = (signal) => {
    stopping = true;
    child?.kill(signal);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    for (;;) {
      const selected = existsSync(pointer) ? readFileSync(pointer, "utf8").trim() : undefined;
      if (
        selected !== undefined &&
        !/^[0-9]+\.[0-9]+\.[0-9]+(?:-nightly\.n?[0-9]+)?-[0-9a-f-]{36}$/.test(selected)
      )
        throw new Error("Invalid Cerium Host installation pointer.");
      const release = selected ? join(root, "releases", selected) : root;
      const node = join(release, "runtime", process.platform === "win32" ? "node.exe" : "bin/node");
      const args = [join(release, "dist", "cli.mjs"), ...argv];
      if (!daemon && process.platform !== "win32" && process.execve)
        process.execve(node, [node, ...args], env);
      child = spawn(node, args, {
        stdio: daemon ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
        windowsHide: true,
        env,
      });
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
      });
      // EX_TEMPFAIL is reserved here for a verified remote upgrade. Relaunch the new runtime under
      // the same native service or foreground process, after the old backend has released its lock.
      if (!daemon || code !== 75 || stopping) return code;
    }
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

if (import.meta.main)
  process.exitCode = await launch(resolve(import.meta.dirname, ".."), process.argv.slice(2));
