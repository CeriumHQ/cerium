import { fork } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { isDaemonRunning, readRuntimeConnection } from "@cerium/backend/runtime";
import { DEFAULT_RELAY_URL } from "@cerium/account";
import { parse, help } from "./args.ts";
import { manageService, serviceInstalled } from "./service.ts";

const root = resolve(import.meta.dirname, "..");
const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const installRoot = process.env["CERIUM_HOST_INSTALL_ROOT"];

async function main() {
  const args = parse(process.argv.slice(2));
  if (args.command === "help") return console.log(help);
  if (args.command === "version") return console.log(version);
  if (args.command === "project") {
    const { projectCommand } = await import("./projects.ts");
    return projectCommand(args);
  }
  const channel =
    args.channel ?? (version.includes("-nightly.") ? "nightly" : version === "0.0.0" ? "dev" : "stable");
  const relayUrl = args.relayUrl ?? DEFAULT_RELAY_URL;
  const flags = [
    `--data-dir=${args.dataDirectory}`,
    `--relay-url=${relayUrl}`,
    `--channel=${channel}`,
    ...(args.name ? [`--name=${args.name}`] : []),
  ];
  if (args.command === "service") {
    const launcher = installRoot
      ? [
          join(installRoot, "runtime", process.platform === "win32" ? "node.exe" : "bin/node"),
          join(installRoot, "bin", "standalone.mjs"),
        ]
      : [process.execPath, join(root, "bin", "cerium-host.mjs")];
    manageService(args.action!, [...launcher, "run", ...flags], { follow: args.follow });
    if (args.action === "install") {
      const { status } = await import("./status.ts");
      const current = status(args.dataDirectory, relayUrl, true);
      console.log("Cerium Host service installed and started.");
      if (!current.signedIn) {
        console.warn("Note: this host is not signed in yet. Run cerium-host login to link your account.");
      } else {
        console.log("Check status with cerium-host status, or follow logs with cerium-host service logs -f.");
      }
    } else if (args.action !== "logs") {
      const labels = {
        uninstall: "Cerium Host service uninstalled.",
        start: "Cerium Host service started.",
        stop: "Cerium Host service stopped.",
        restart: "Cerium Host service restarted.",
      } as const;
      console.log(labels[args.action!]);
    }
  } else if (args.command === "update") {
    const { updateHost } = await import("./update.ts");
    await updateHost({
      installed: version,
      installRoot,
      version: args.version,
      channel: channel === "nightly" ? channel : "stable",
      check: args.check,
    });
  } else if (args.command === "status") {
    const { status } = await import("./status.ts");
    const state = status(args.dataDirectory, relayUrl, serviceInstalled());
    console.log(
      args.json
        ? JSON.stringify({ ...state, dataDirectory: args.dataDirectory }, null, 2)
        : [
            state.account,
            state.runtime
              ? `Host running (PID ${state.runtime.pid}, ${state.runtime.connection}).`
              : "Host stopped.",
            `Native service ${state.serviceInstalled ? "installed" : "not installed"}.\nData: ${args.dataDirectory}`,
          ].join("\n"),
    );
  } else if (args.command === "login" || args.command === "logout") {
    const { accountCommand } = await import("./account.ts");
    await accountCommand(args.command, { ...args, relayUrl, channel, version });
  } else {
    const supervised = () =>
      process.connected === true && process.env["CERIUM_HOST_SUPERVISOR_PID"] === String(process.ppid);
    // An installed bootstrap survives CLI updates. Older versions may exec the CLI directly.
    // Adopt the release's supervisor before accepting remote restarts in that case.
    if (
      installRoot &&
      !supervised() &&
      (root === installRoot || dirname(root) === join(installRoot, "releases"))
    ) {
      const launcher = join(root, "bin", "standalone.mjs");
      if (
        existsSync(launcher) &&
        existsSync(join(root, "runtime", process.platform === "win32" ? "node.exe" : "bin/node"))
      ) {
        const { launch } = await import(pathToFileURL(launcher).href);
        process.exitCode = await launch(installRoot, process.argv.slice(2));
        return;
      }
    }
    // A service may already hold the lock while its backend is still starting.
    const attach =
      args.command === "ui" &&
      (readRuntimeConnection(args.dataDirectory) || isDaemonRunning(args.dataDirectory));
    const ui = args.ui
      ? await (await import("./localUi.ts")).startLocalUi({ directory: join(root, "ui"), ...args })
      : undefined;
    const announce = async () => {
      if (!ui) return;
      console.log(`Cerium UI ready at ${ui.url}`);
      for (const url of ui.proxied) console.log(`Through your proxy: ${url}`);
      const { manualLogin, openBrowser, tunnelHint } = await import("./account.ts");
      const hint = tunnelHint(ui.url, process.env);
      if (hint) console.log(hint);
      if (!manualLogin(args.noBrowser, process.env, process.platform)) openBrowser(ui.url);
    };
    if (attach && ui) {
      try {
        const deadline = Date.now() + 30_000;
        while (!readRuntimeConnection(args.dataDirectory)) {
          if (!isDaemonRunning(args.dataDirectory) || Date.now() >= deadline)
            throw new Error("The running Cerium host did not publish its connection.");
          await delay(100);
        }
        await announce();
        process.once("SIGINT", ui.close);
        process.once("SIGTERM", ui.close);
      } catch (error) {
        ui.close();
        throw error;
      }
      return;
    }
    try {
      const { remoteUpdates, agentsWorking } = await import("./remoteUpdates.ts");
      const log = process.env["CERIUM_HOST_SERVICE_LOG"];
      const fd = log ? openSync(log, "a", 0o600) : undefined;
      const backend = fork(
        join(root, "dist", "backend.mjs"),
        [
          ...flags,
          "--headless",
          // Signed out, it says how to sign in while it runs.
          "--sign-in-command=cerium-host login",
          `--app-version=${version}`,
          `--migrations-dir=${join(root, "migrations")}`,
        ],
        {
          execArgv: [],
          stdio: ["inherit", fd ?? "inherit", fd ?? "inherit", "ipc"],
          windowsHide: true,
        },
      );
      if (fd !== undefined) closeSync(fd);
      let stopping = false;
      let relaunch = false;
      const stop = () => {
        stopping = true;
        if (backend.connected) backend.send("stop", () => {});
      };
      let connection: { url: string; token: string } | undefined;
      const updates = remoteUpdates({
        root: installRoot,
        version,
        channel: channel === "nightly" ? channel : "stable",
        working: () => (connection ? agentsWorking(connection) : Promise.resolve(true)),
        canRestart: () => !stopping && supervised(),
        restart: () => {
          relaunch = true;
          stop();
        },
        send: (updates) => {
          if (backend.connected) backend.send({ type: "desktopUpdateState", updates }, () => {});
        },
      });
      backend.on("message", (message) => {
        if (
          message &&
          typeof message === "object" &&
          "url" in message &&
          typeof message.url === "string" &&
          "token" in message &&
          typeof message.token === "string"
        ) {
          const starting = connection === undefined;
          connection = { url: message.url, token: message.token };
          if (starting && !stopping) void announce().catch((error) => console.error(error));
        } else void updates.receive(message).catch((error) => console.error(error));
      });
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      backend.once("error", (error) => {
        ui?.close();
        console.error(error.message);
        process.exitCode = 1;
      });
      backend.once("exit", (code, signal) => {
        ui?.close();
        void updates.close().catch((error) => console.error(error));
        process.exitCode = relaunch ? 75 : stopping ? 0 : (code ?? (signal ? 1 : 0));
      });
    } catch (error) {
      ui?.close();
      throw error;
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
