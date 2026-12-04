import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, normalize, posix } from "node:path";

import { linuxInstall } from "./linuxInstall.ts";

// The `cerium` command: a small launcher the user can put on their PATH, which starts Cerium with the
// arguments it was given (launch.ts). It lives in a folder of Cerium's own, never one the system
// owns: on Windows `%LOCALAPPDATA%\Cerium\bin`, added to the user's PATH, and elsewhere
// `~/.local/bin`, which most distributions and shells already have on it. A Mac's shells don't, unless
// the user put it there, so a Mac takes the first folder its login shell's PATH has and the user can
// write to: `~/.local/bin`, or Homebrew's (macShimFolder).

/** What Settings shows of the command. */
export interface CliState {
  /** This build can install it: only the installed app, whose program is where the shim points. */
  readonly available: boolean;
  /** The shim is there and starts this install. */
  readonly installed: boolean;
  /** The folder the shim lives in. */
  readonly folder: string;
  /** A terminal opened now finds the shim: its folder is on the PATH. */
  readonly onPath: boolean;
}

type Platform = "win32" | "darwin" | "linux";

export const NAME = "cerium";

/** Quotes `text` for `sh`: in single quotes, which take everything literally but a single quote. */
export const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The launcher for `program`. On Windows a batch file that starts it detached, as a GUI program, so
 * the terminal is free again; elsewhere a script that does the same and survives the terminal closing.
 */
export const shimFor = (platform: Platform, program: string): string =>
  platform === "win32"
    ? `@echo off\r\nstart "" "${program}" %*\r\n`
    : `#!/bin/sh\nnohup ${shellQuote(program)} "$@" >/dev/null 2>&1 &\n`;

/** Where the shim goes, and the folder that holds it. */
export const shimLocation = (
  platform: Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): { readonly folder: string; readonly file: string } => {
  const folder =
    platform === "win32"
      ? join(env["LOCALAPPDATA"] ?? join(home, "AppData", "Local"), "Cerium", "bin")
      : posix.join(home, ".local", "bin");
  // A Mac's or Linux's own path, whichever system works it out (cli.test.ts runs on Windows too).
  return { folder, file: platform === "win32" ? join(folder, `${NAME}.cmd`) : posix.join(folder, NAME) };
};

/**
 * The folders after `~/.local/bin` a Mac's shim may go in: Homebrew's, on Apple silicon and on Intel,
 * which belong to the user who installed it and which its setup puts on the shell's PATH.
 */
export const MAC_SHIM_FOLDERS: ReadonlyArray<string> = ["/opt/homebrew/bin", "/usr/local/bin"];

/** Whether `text` is a shim Cerium wrote, for this install or another; a `cerium` of something else's isn't. */
export const isShim = (platform: Platform, text: string): boolean =>
  platform === "win32"
    ? /^@echo off\r\nstart "" ".*" %\*\r\n$/s.test(text)
    : /^#!\/bin\/sh\nnohup '.*' "\$@" >\/dev\/null 2>&1 &\n$/s.test(text);

/** Every folder a shim of Cerium's may be in on `platform`, the default first. */
const shimFolders = (platform: Platform, home: string = homedir()): ReadonlyArray<string> => {
  const { folder } = shimLocation(platform, process.env, home);
  return platform === "darwin" ? [folder, ...MAC_SHIM_FOLDERS] : [folder];
};

/** What `folder`'s `cerium` holds; undefined when there is none. */
const shimIn = (folder: string): Promise<string | undefined> =>
  readFile(join(folder, NAME), "utf8").catch(() => undefined);

/**
 * What `file` holds when it is a regular shim of Cerium's. A symlink is never owned, even if its
 * target happens to look like one: refreshing must never write through it.
 */
const ownedShimText = async (platform: Platform, file: string): Promise<string | undefined> => {
  const metadata = await lstat(file).catch(() => undefined);
  if (metadata?.isFile() !== true) return undefined;
  const text = await readFile(file, "utf8").catch(() => undefined);
  return text !== undefined && isShim(platform, text) ? text : undefined;
};

/**
 * Replaces a shim path instead of writing through it: a hard link or a last-moment symlink swap can't
 * make the refresh modify somebody else's file. Mode is set before the atomic rename.
 */
const replaceShim = async (file: string, text: string): Promise<void> => {
  const temporary = join(dirname(file), `.${NAME}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { mode: 0o755, flag: "wx" });
    await chmod(temporary, 0o755);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
};

const writable = (folder: string): Promise<boolean> =>
  access(folder, constants.W_OK).then(
    () => true,
    () => false,
  );

/**
 * Where a Mac's shim goes: the folder that already holds one of Cerium's; else `~/.local/bin` when the
 * login shell's PATH (`loginPath`) has it; else the first of Homebrew's folders on that PATH the user
 * can write to, unless a `cerium` of something else's is there; else `~/.local/bin`, which Settings
 * then asks the user to put on their PATH.
 */
export const macShimFolder = async (
  loginPath: string | undefined,
  home: string = homedir(),
  candidates: ReadonlyArray<string> = MAC_SHIM_FOLDERS,
  probe: {
    readonly shimIn: (folder: string) => Promise<string | undefined>;
    readonly writable: (folder: string) => Promise<boolean>;
  } = { shimIn, writable },
): Promise<string> => {
  const own = shimLocation("darwin", {}, home).folder;
  const folders = [own, ...candidates];
  for (const folder of folders) {
    const text = await probe.shimIn(folder);
    if (text !== undefined && isShim("darwin", text)) return folder;
  }
  const path = loginPath ?? process.env["PATH"] ?? "";
  if (pathHas(path, own, ":")) return own;
  for (const folder of candidates) {
    if (!pathHas(path, folder, ":") || !(await probe.writable(folder))) continue;
    if ((await probe.shimIn(folder)) === undefined) return folder;
  }
  return own;
};

/** Whether `folder` is one of the folders in `path`, which is `PATH` or the user's registry value. */
export const pathHas = (path: string, folder: string, separator: string = delimiter): boolean => {
  const clean = (each: string) => normalize(each.replace(/^"|"$/g, "")).replace(/[\\/]+$/, "");
  const wanted = clean(folder).toLowerCase();
  return path
    .split(separator)
    .filter((each) => each.trim() !== "")
    .some((each) => clean(each).toLowerCase() === wanted);
};

/** The program the shim starts: the AppImage or installed package on Linux, the executable elsewhere. */
const programOf = (platform: Platform): string | undefined =>
  platform === "linux" ? linuxInstall()?.program : process.execPath;

const run = (file: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { windowsHide: true, timeout: 15_000, ...(env ? { env } : {}) },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/**
 * The user's own PATH on Windows, as stored: what a new terminal starts with, before the machine's
 * entries are added. Empty when they have none.
 */
const userPath = async (): Promise<string> => {
  const out = await run("reg", ["query", "HKCU\\Environment", "/v", "Path"]).catch(() => "");
  return /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out)?.[1]?.trim() ?? "";
};

/**
 * Adds or removes `folder` in the user's PATH on Windows, in place: the entries stay as the user wrote
 * them (`%USERPROFILE%` unexpanded) and the value keeps being expandable. Then tells the running
 * programs the environment changed, so a terminal opened next finds it.
 */
const SET_USER_PATH = `
$folder = $env:CERIUM_BIN
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$parts = @($raw -split ';' | Where-Object { $_ -ne '' })
$kept = @($parts | Where-Object { $_.Trim('"').TrimEnd('\\') -ne $folder.TrimEnd('\\') })
if ($env:CERIUM_ADD -eq '1') { $kept += $folder }
if (($kept -join ';') -ne ($parts -join ';')) {
  $key.SetValue('Path', ($kept -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
  Add-Type -Namespace Cerium -Name Native -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);'
  $result = [UIntPtr]::Zero
  [void][Cerium.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
}
$key.Close()
`;

const setWindowsPath = (folder: string, add: boolean): Promise<string> =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SET_USER_PATH], {
    ...process.env,
    CERIUM_BIN: folder,
    CERIUM_ADD: add ? "1" : "0",
  });

/** Whether the shim at `file` is there and starts `program`. */
const shimInstalled = async (platform: Platform, file: string, program: string): Promise<boolean> =>
  (await readFile(file, "utf8").catch(() => undefined)) === shimFor(platform, program);

/** Whether a terminal opened now finds the folder: on Windows the user's stored PATH, elsewhere the login shell's. */
const onPathNow = async (platform: Platform, folder: string): Promise<boolean> => {
  if (platform === "win32")
    return pathHas(await userPath(), folder, ";") || pathHas(process.env["PATH"] ?? "", folder);
  return pathHas(process.env["PATH"] ?? "", folder);
};

/** The command's state on this computer. `shellPath` is the PATH the user's login shell has, where it can say. */
export const cliState = async (
  packaged: boolean,
  shellPath?: () => Promise<string | undefined>,
  platform: Platform = process.platform as Platform,
): Promise<CliState> => {
  const program = packaged ? programOf(platform) : undefined;
  const loginPath = platform === "win32" || program === undefined ? undefined : await shellPath?.();
  const folder =
    platform === "darwin" && program !== undefined
      ? await macShimFolder(loginPath)
      : shimLocation(platform).folder;
  if (program === undefined) return { available: false, installed: false, folder, onPath: false };
  const file = join(folder, platform === "win32" ? `${NAME}.cmd` : NAME);
  const installed = await shimInstalled(platform, file, program);
  const onPath =
    loginPath === undefined
      ? await onPathNow(platform, folder)
      : pathHas(loginPath, folder) || (await onPathNow(platform, folder));
  return { available: true, installed, folder, onPath };
};

/**
 * Writes the shim, and on Windows puts its folder on the user's PATH; on a Mac, in the folder its
 * login shell's PATH (`shellPath`) already has, where it can.
 */
export const installCli = async (
  shellPath?: () => Promise<string | undefined>,
  platform: Platform = process.platform as Platform,
): Promise<void> => {
  const program = programOf(platform);
  if (program === undefined) return;
  const location = shimLocation(platform);
  const folder = platform === "darwin" ? await macShimFolder(await shellPath?.()) : location.folder;
  const file = platform === "darwin" ? join(folder, NAME) : location.file;
  await mkdir(folder, { recursive: true });
  await writeFile(file, shimFor(platform, program));
  if (platform !== "win32") await chmod(file, 0o755);
  else await setWindowsPath(folder, true);
};

/** Removes the shim, from every folder a Mac's may be in, and on Windows its folder from the user's PATH. */
export const removeCli = async (
  platform: Platform = process.platform as Platform,
  folders: ReadonlyArray<string> = shimFolders(platform),
): Promise<void> => {
  const { folder, file } = shimLocation(platform);
  if (platform !== "win32") {
    for (const each of folders) {
      // Only a regular shim of Cerium's: the folder may hold another program's command of the same name.
      if ((await ownedShimText(platform, join(each, NAME))) !== undefined) {
        await rm(join(each, NAME), { force: true });
      }
    }
    return;
  }
  await rm(file, { force: true });
  await setWindowsPath(folder, false);
  await rmdir(folder).catch(() => undefined);
};

/**
 * Points an installed shim at this install again, which an update that moved the program, or a
 * reinstall, leaves stale. Nothing happens when the user never installed the command.
 */
export const refreshCli = async (
  platform: Platform = process.platform as Platform,
  folders: ReadonlyArray<string> = shimFolders(platform),
): Promise<void> => {
  const program = programOf(platform);
  if (program === undefined) return;
  for (const folder of folders) {
    const file = join(folder, platform === "win32" ? `${NAME}.cmd` : NAME);
    const current =
      platform === "win32"
        ? await readFile(file, "utf8").catch(() => undefined)
        : await ownedShimText(platform, file);
    if (current === undefined || current === shimFor(platform, program)) continue;
    if (platform === "win32") await writeFile(file, shimFor(platform, program));
    else await replaceShim(file, shimFor(platform, program));
  }
};
