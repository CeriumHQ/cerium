import { shell } from "electron";
import { stat } from "node:fs/promises";
import { extname, isAbsolute, normalize, win32 } from "node:path";

/**
 * Document, image, audio and video kinds Windows opens in a reader or player rather than runs. Files
 * that can themselves launch code or install software stay out of this list, as do HTML and SVG, whose
 * viewers run their active content. Anything not known safe is only selected in Explorer.
 */
const WINDOWS_SAFE = [
  ".aac",
  ".avi",
  ".avif",
  ".bmp",
  ".csv",
  ".doc",
  ".docx",
  ".epub",
  ".flac",
  ".gif",
  ".heic",
  ".heif",
  ".jpeg",
  ".jpg",
  ".json",
  ".jsonl",
  ".log",
  ".m4a",
  ".m4v",
  ".md",
  ".markdown",
  ".mkv",
  ".mov",
  ".mp3",
  ".mp4",
  ".odp",
  ".ods",
  ".odt",
  ".ogg",
  ".opus",
  ".pdf",
  ".png",
  ".ppt",
  ".pptx",
  ".rtf",
  ".tif",
  ".tiff",
  ".tsv",
  ".txt",
  ".wav",
  ".webm",
  ".webp",
  ".wmv",
  ".xls",
  ".xlsx",
  ".xml",
  ".yaml",
  ".yml",
];

/**
 * Kinds a Linux desktop runs or installs rather than shows: launchers, self-contained apps, scripts
 * and packages, and Windows programs where Wine is set up. Any file marked executable counts too.
 */
const LINUX_RUNNABLE = [
  ".appimage",
  ".bash",
  ".bin",
  ".deb",
  ".desktop",
  ".exe",
  ".flatpak",
  ".flatpakref",
  ".flatpakrepo",
  ".jar",
  ".msi",
  ".run",
  ".rpm",
  ".sh",
  ".snap",
  ".zsh",
];

/**
 * Kinds macOS runs, installs or mounts rather than shows: apps and their parts, Terminal's own
 * scripts, Automator's workflows, AppleScript, installer packages and disk images. Any file marked
 * executable counts too.
 */
const MAC_RUNNABLE = [
  ".action",
  ".app",
  ".applescript",
  ".bash",
  ".command",
  ".dmg",
  ".jar",
  ".mpkg",
  ".pkg",
  ".prefpane",
  ".scpt",
  ".scptd",
  ".sh",
  ".terminal",
  ".tool",
  ".webloc",
  ".workflow",
  ".zsh",
];

const runnableOnUnix = async (path: string, kinds: ReadonlyArray<string>): Promise<boolean> => {
  if (kinds.includes(extname(path).toLowerCase())) return true;
  const file = await stat(path).catch(() => undefined);
  return file !== undefined && file.isFile() && (file.mode & 0o111) !== 0;
};

/** Whether `target` names an alternate data stream rather than the file itself. */
export const windowsHasAlternateDataStream = (target: string): boolean => {
  const path = win32.normalize(target);
  return path.slice(win32.parse(path).root.length).includes(":");
};

/**
 * What Windows may do with `target`. Windows ignores trailing dots and spaces in a final name, so
 * classification does too; otherwise `picture.png ` and `setup.exe.` would evade the extension check.
 * Even a normally safe document kind is executable when this machine's PATHEXT says so, because the
 * shell can then run it rather than merely open a reader.
 */
export const windowsOpenAction = (
  target: string,
  directory: boolean,
  pathExt: string | undefined = process.env.PATHEXT,
): "open" | "select" | "reject" => {
  if (windowsHasAlternateDataStream(target)) return "reject";
  if (directory) return "open";
  const executable = new Set(
    (pathExt ?? "")
      .split(";")
      .map((kind) => kind.trim().toLowerCase())
      .filter((kind) => kind !== "")
      .map((kind) => (kind.startsWith(".") ? kind : `.${kind}`)),
  );
  const name = win32.basename(win32.normalize(target)).replace(/[. ]+$/, "");
  const kind = win32.extname(name).toLowerCase();
  return WINDOWS_SAFE.includes(kind) && !executable.has(kind) ? "open" : "select";
};

/**
 * Opens a file the explorer lists in the app the system gives its kind; only absolute paths. On
 * Windows, only a known document or media kind opens: a program, script or unknown kind is selected
 * in Explorer instead, and an alternate data stream is refused. On macOS and Linux a program or
 * script isn't run either: its folder opens with it selected. A kind with no app gets the system's
 * chooser there.
 */
export const openPath = async (
  target: unknown,
  platform: NodeJS.Platform = process.platform,
): Promise<void> => {
  if (typeof target !== "string") return;
  const windows = platform === "win32";
  if (!(windows ? win32.isAbsolute(target) : isAbsolute(target))) return;
  const path = windows ? win32.normalize(target) : normalize(target);
  if (windows) {
    const file = await stat(path).catch(() => undefined);
    const action = windowsOpenAction(path, file?.isDirectory() === true);
    if (action === "reject") return;
    if (action === "select") shell.showItemInFolder(path);
    else await shell.openPath(path);
    return;
  }
  const runnable = await runnableOnUnix(path, platform === "darwin" ? MAC_RUNNABLE : LINUX_RUNNABLE);
  if (runnable) shell.showItemInFolder(path);
  else await shell.openPath(path);
};
