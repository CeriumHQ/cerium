import type { BrowsedFolder } from "@cerium/rpc";

// Paths as the folder browser reads and writes them: the host's, which may not be this computer's
// kind, so each is built with the separator the host reported.

type Separator = "/" | "\\";

/** `name` inside `folder`, which may be a root that already ends with the separator. */
export const childPath = (folder: string, name: string, separator: Separator): string =>
  folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;

/** Each folder from the root down to `path`, with the name it is shown by. */
export const crumbsOf = (
  path: string,
  separator: Separator,
): ReadonlyArray<{ readonly name: string; readonly path: string }> => {
  const parts = path.split(separator).filter((part) => part !== "");
  // POSIX starts at `/`; Windows at a drive (`C:\`) or a share (`\\server\share`).
  const share = separator === "\\" && path.startsWith("\\\\");
  const rootParts = share ? 2 : separator === "\\" ? 1 : 0;
  const root =
    separator === "/" ? "/" : share ? `\\\\${parts.slice(0, 2).join("\\")}\\` : `${parts[0] ?? ""}\\`;
  const crumbs = [{ name: separator === "/" ? "/" : root.replace(/\\$/, ""), path: root }];
  let at = root;
  for (const part of parts.slice(rootParts)) {
    at = childPath(at, part, separator);
    crumbs.push({ name: part, path: at });
  }
  return crumbs;
};

/** Whether what was typed is a path to go to rather than words to find a folder by. */
export const looksLikePath = (text: string): boolean => /^(?:[/\\~]|[a-z]:)/i.test(text.trim());

/** The folders whose name holds `query`, those starting with it first. */
export const filterFolders = (
  folders: ReadonlyArray<BrowsedFolder>,
  query: string,
): ReadonlyArray<BrowsedFolder> => {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return folders;
  const starts: Array<BrowsedFolder> = [];
  const holds: Array<BrowsedFolder> = [];
  for (const folder of folders) {
    const name = folder.name.toLowerCase();
    if (name.startsWith(wanted)) starts.push(folder);
    else if (name.includes(wanted)) holds.push(folder);
  }
  return [...starts, ...holds];
};

/** The folder holding `path`, for opening the browser beside a project; undefined at a root. */
export const parentOf = (path: string): string | undefined => {
  const separator = path.includes("\\") && !path.startsWith("/") ? "\\" : "/";
  const index = path.replace(/[\\/]+$/, "").lastIndexOf(separator);
  if (index <= 0) return index === 0 ? "/" : undefined;
  const parent = path.slice(0, index);
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent;
};

/**
 * The crumbs to show for `path`: from home as `~` when it is under home, from the root otherwise.
 * `home` marks the crumb that stands for the home folder.
 */
export const visibleCrumbs = (
  path: string,
  home: string,
  separator: Separator,
): ReadonlyArray<{ readonly name: string; readonly path: string; readonly home?: true }> => {
  const crumbs = crumbsOf(path, separator);
  const at = crumbs.findIndex((crumb) => crumb.path === home);
  if (at === -1) return crumbs;
  return [{ name: "~", path: home, home: true }, ...crumbs.slice(at + 1)];
};

/** The last part of a folder's path, which names it; a root is named by itself. */
export const folderName = (path: string): string =>
  path.split(/[\\/]/).findLast((part) => part !== "") ?? path;
