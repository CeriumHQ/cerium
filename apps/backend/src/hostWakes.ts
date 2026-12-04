import { spawn } from "node:child_process";

import { desktopPort, type ParentPort } from "./shell.ts";

/** Listen to network configuration changes even when a VPN changes routes without changing IPs. */
const watchNetwork = (changed: () => void, closed: () => void) => {
  const commands: Partial<Record<NodeJS.Platform, [string, ...string[]]>> = {
    darwin: [
      "/usr/bin/notifyutil",
      "-R",
      "-w",
      "com.apple.system.config.network_change",
      "-w",
      "com.apple.powermanagement.systempowerstate",
    ],
    linux: ["ip", "monitor", "link", "address", "route"],
    win32: [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "$ErrorActionPreference = 'Stop'",
        "Register-ObjectEvent ([System.Net.NetworkInformation.NetworkChange]) NetworkAddressChanged | Out-Null",
        "while ($true) { $e = Wait-Event; Remove-Event -EventIdentifier $e.EventIdentifier; [Console]::WriteLine('network') }",
      ].join("; "),
    ],
  };
  const command = commands[process.platform];
  if (!command) return;
  const monitor = spawn(command[0], command.slice(1), {
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  monitor.stdout.on("data", changed);
  monitor.once("error", closed);
  monitor.once("close", closed);
  return () => {
    monitor.stdout.off("data", changed);
    monitor.kill();
  };
};

/** The backend owns the relay socket, including when Electron attaches to a headless host. */
export function hostWakes(
  check: () => void,
  connected: () => boolean,
  {
    watch = watchNetwork,
    port = desktopPort,
  }: {
    readonly watch?: typeof watchNetwork;
    readonly port?: Pick<ParentPort, "on" | "off">;
  } = {},
) {
  let lastTick = Date.now();
  let lastProbe = lastTick;
  let pending: ReturnType<typeof setTimeout> | undefined;
  // A route change can produce a burst of notifications. Check the new route once it has settled,
  // even if more notifications keep arriving.
  const changed = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = undefined;
      lastProbe = Date.now();
      check();
    }, 200);
    pending.unref();
  };
  let native = true;
  const stopNetwork = watch(changed, () => {
    native = false;
  });
  if (!stopNetwork) native = false;
  const tick = setInterval(() => {
    const now = Date.now();
    // A short suspend delays this timer too. Systems without a route monitor also check the
    // actual relay periodically, which catches route changes that retain the interface address.
    if (now - lastTick >= 4_000 || (!native && connected() && now - lastProbe >= 8_000)) changed();
    lastTick = now;
  }, 2_000);
  tick.unref();

  const desktopWake = ({ data }: { readonly data: unknown }) => {
    if (data === "check-relay") changed();
  };
  port?.on("message", desktopWake);
  if (process.platform !== "win32") process.on("SIGCONT", changed);
  return () => {
    port?.off("message", desktopWake);
    if (process.platform !== "win32") process.off("SIGCONT", changed);
    clearInterval(tick);
    clearTimeout(pending);
    stopNetwork?.();
  };
}
