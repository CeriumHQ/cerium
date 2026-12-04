// Starts Cerium for development in one terminal: the backend (restarting when its code changes), the
// UI's dev server, the desktop shell once the UI answers, and the relay when its Clerk keys are set up
// (apps/relay/.dev.vars, written by apps/relay/scripts/setup-clerk.sh). Each line is labelled with its
// source. When any of them stops (closing the window, say) or on Ctrl+C, all of them stop.
//
// The UI uses the thread's CERIUM_PORT block, or the first free port from 5173, writing its URL to
// .cerium-dev/ui-url while it runs. Existing servers are reused: `--browser` only says where,
// and the full command starts just the desktop shell against them.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";

const root = join(import.meta.dirname, "..");
const urlFile = join(root, ".cerium-dev", "ui-url");

const USAGE = `bun run dev [--browser]
  --browser  leaves out the desktop shell, for working on the UI in a browser`;

// T3 Code runs its agents with ELECTRON_RUN_AS_NODE set, which would start the desktop shell as plain Node.
const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;

const running = new Set<ChildProcess>();
let stopping = false;

// On POSIX each dev process is its own process-group leader. Its server children stay in that
// group even when the `bun run` wrapper itself exits, so signalling `-pid` still reaches them.
// Windows keeps its own tree-wide taskkill instead.
const missingProcess = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";

const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!missingProcess(error)) console.error(`Couldn't send ${signal} to dev process group ${pid}:`, error);
  }
};

const groupExists = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // EPERM still means a process is there; only ESRCH means the whole group is gone.
    return !missingProcess(error);
  }
};

const waitForGroup = async (pid: number, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (groupExists(pid) && Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(20, deadline - Date.now())));
  }
};

const waitForExit = async (child: ChildProcess, timeoutMs: number): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
};

/** Stops child trees and waits, bounded so shutdown can't hang. Missing processes are the only silent failure. */
export const shutdownProcessTrees = async (
  children: Iterable<ChildProcess>,
  graceMs = 2_000,
): Promise<void> => {
  const processes = [...children];
  if (process.platform === "win32") {
    for (const child of processes) {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
      const result = spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { encoding: "utf8" });
      if (result.error !== undefined) console.error("Couldn't stop a dev process tree:", result.error);
      // taskkill's 128 is the process having already exited; anything else is unexpected.
      else if (result.status !== 0 && result.status !== 128) {
        console.error(`Couldn't stop a dev process tree: taskkill exited ${result.status}.`);
      }
    }
    await Promise.all(processes.map((child) => waitForExit(child, graceMs)));
    return;
  }

  const pids = processes.map((child) => child.pid).filter((pid) => pid !== undefined);
  for (const pid of pids) signalGroup(pid, "SIGTERM");
  await Promise.all(pids.map((pid) => waitForGroup(pid, graceMs)));
  const surviving = pids.filter(groupExists);
  for (const pid of surviving) signalGroup(pid, "SIGKILL");
  await Promise.all(surviving.map((pid) => waitForGroup(pid, 250)));
};

/** Stops every process this invocation started, each with its whole tree, then exits within a bounded time. */
const stopAll = (code: number) => {
  if (stopping) return;
  stopping = true;
  const children = [...running];
  void shutdownProcessTrees(children).finally(() => process.exit(code));
  if (ownsUrlFile) rmSync(urlFile, { force: true });
};

type Color = Parameters<typeof styleText>[0];

/** Runs one of the root package's scripts, labelling its output. */
const run = (label: string, color: Color, script: string, args: ReadonlyArray<string> = []) => {
  const child = spawn("bun", ["run", script, ...args], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...inherited, FORCE_COLOR: "1" },
    detached: process.platform !== "win32",
  });
  running.add(child);
  const prefix = styleText(color, label.padEnd(8));
  for (const output of [child.stdout, child.stderr]) {
    createInterface({ input: output }).on("line", (line) => console.log(`${prefix}${line}`));
  }
  child.on("exit", (code) => {
    console.log(`${prefix}${styleText("dim", `stopped (${code ?? "killed"})`)}`);
    stopAll(code ?? 0);
  });
  return child;
};

const uiAnswers = (url: string): Promise<boolean> =>
  fetch(url).then(
    (response) => response.ok,
    () => false,
  );

/** Resolves once the UI's dev server answers, so the shell's window doesn't load an empty page. */
const uiReady = async (url: string) => {
  for (const started = Date.now(); Date.now() - started < 60_000;) {
    if (await uiAnswers(url)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The UI's dev server didn't answer at ${url} within a minute.`);
};

const freeOn = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const server = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => server.close(() => resolve(true)))
      .listen(port, host);
  });

/** Free on both loopbacks: Vite's `localhost` may be either, and another server may hold just one. */
const portFree = async (port: number) => (await freeOn(port, "127.0.0.1")) && (await freeOn(port, "::1"));

/** Stay in the thread's ten reserved ports when present; otherwise try the usual dev ports. */
const freePort = async () => {
  const assigned = process.env["CERIUM_PORT"];
  const first = assigned === undefined ? 5173 : Number(assigned);
  const count = assigned === undefined ? 100 : 10;
  if (!Number.isInteger(first) || first < 1 || first + count - 1 > 65535)
    throw new Error("CERIUM_PORT must start a valid block of ten TCP ports.");
  for (let port = first; port < first + count; port++) if (await portFree(port)) return port;
  throw new Error(`No free port for the UI's dev server between ${first} and ${first + count - 1}.`);
};

/** Whether this process started the servers .cerium-dev/ui-url points at, and so removes it on stopping. */
let ownsUrlFile = false;

const main = async () => {
  // Any other flag, --help included, prints the usage and starts nothing.
  const flags = process.argv.slice(2).filter((arg) => arg !== "--");
  const unknown = flags.filter((flag) => flag !== "--browser");
  if (unknown.length > 0) {
    if (unknown.every((flag) => flag === "--help" || flag === "-h")) {
      console.log(USAGE);
      process.exit(0);
    }
    console.error(`Unknown option ${unknown.join(" ")}.\n\n${USAGE}`);
    process.exit(1);
  }
  const browserOnly = flags.includes("--browser");

  process.on("SIGINT", () => stopAll(0));
  process.on("SIGTERM", () => stopAll(0));

  const earlier = existsSync(urlFile) ? readFileSync(urlFile, "utf8").trim() : "";
  if (earlier !== "" && (await uiAnswers(earlier))) {
    console.log(`Cerium's dev servers already run for this checkout, with the UI at ${earlier}`);
    if (browserOnly) process.exit(0);
    run("desktop", "yellow", "dev:desktop", [`--dev-url=${earlier}`]);
  } else {
    const port = await freePort();
    const uiUrl = `http://localhost:${port}`;
    run("backend", "cyan", "dev:backend");
    run("ui", "magenta", "dev:ui", [`--port=${port}`]);
    if (existsSync(join(root, "apps", "relay", ".dev.vars"))) {
      run("relay", "green", "dev:relay");
    } else {
      console.log(
        `${styleText("green", "relay".padEnd(8))}${styleText("dim", "not started: run bash apps/relay/scripts/setup-clerk.sh to sign in locally")}`,
      );
    }
    await uiReady(uiUrl);
    if (!stopping) {
      mkdirSync(join(root, ".cerium-dev"), { recursive: true });
      writeFileSync(urlFile, `${uiUrl}\n`);
      ownsUrlFile = true;
      console.log(`${styleText("magenta", "ui".padEnd(8))}${uiUrl} (also in .cerium-dev/ui-url)`);
      if (!browserOnly) run("desktop", "yellow", "dev:desktop", [`--dev-url=${uiUrl}`]);
    }
  }
};

const invokedAsScript =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) await main();
