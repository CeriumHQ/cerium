import { spawn } from "node:child_process";

// Run the assertion and the pipe read on one thread. Windows clears its power request on thread exit.
const windowsAssertion = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CeriumHostPower {
  [DllImport("kernel32.dll")]
  static extern uint SetThreadExecutionState(uint flags);
  public static void Hold() {
    const uint continuous = 0x80000000;
    const uint systemRequired = 1;
    if (SetThreadExecutionState(continuous | systemRequired) == 0)
      throw new InvalidOperationException("Could not request system availability.");
    try { Console.In.ReadToEnd(); }
    finally { SetThreadExecutionState(continuous); }
  }
}
'@
[CeriumHostPower]::Hold()`;

function assertion(platform: NodeJS.Platform): [string, string[]] | undefined {
  switch (platform) {
    case "darwin":
      return ["/usr/bin/caffeinate", ["-i", "-w", String(process.pid)]];
    case "linux":
      return [
        "systemd-inhibit",
        [
          "--what=idle:sleep",
          "--mode=block",
          "--who=Cerium Host",
          "--why=Keep the remote host available",
          "/bin/cat",
        ],
      ];
    case "win32":
      return ["powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsAssertion]];
  }
}

const startHelper = (file: string, args: string[]) =>
  spawn(file, args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });

/** Best effort on systems without a power manager. Each helper also releases if the host dies. */
export function preventHostSleep(platform = process.platform, start = startHelper) {
  const command = assertion(platform);
  if (!command) return () => {};
  const helper = start(...command);
  let released = false;
  helper.on("error", (error) => console.warn(`Could not keep Cerium Host awake: ${error.message}`));
  helper.once("exit", (code, signal) => {
    if (!released) console.warn(`Cerium Host sleep prevention stopped (${signal ?? code}).`);
  });
  return () => {
    released = true;
    helper.stdin.end();
    helper.kill();
  };
}
