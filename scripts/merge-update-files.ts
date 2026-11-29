// Collect release artifacts from each runner or Linux package target, merging shared update feeds.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const isUpdateFile = (name: string) => /^(latest|nightly)(-[a-z0-9-]+)?\.yml$/.test(name);

const split = (text: string) => {
  const lines = text.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const start = lines.indexOf("files:");
  if (start === -1) throw new Error("An update file without a `files:` list.");
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith(" ")) end += 1;
  const entries: string[][] = [];
  for (const line of lines.slice(start + 1, end)) {
    if (line.startsWith("  - ")) entries.push([line]);
    else entries.at(-1)?.push(line);
  }
  const version = lines.find((line) => line.startsWith("version: "));
  return { before: lines.slice(0, start + 1), entries, after: lines.slice(end), version };
};

const urlOf = (entry: ReadonlyArray<string>) => entry[0]!.replace(/^ {2}- url: /, "");

export function mergeUpdateFiles(texts: ReadonlyArray<string>): string {
  const parsed = texts.map(split);
  const versions = new Set(parsed.map((file) => file.version));
  if (versions.size > 1)
    throw new Error(`The update files name different versions: ${[...versions].join(", ")}`);
  const primary = parsed[0]!;
  const entries = new Map<string, ReadonlyArray<string>>();
  for (const file of parsed) {
    for (const entry of file.entries) if (!entries.has(urlOf(entry))) entries.set(urlOf(entry), entry);
  }
  return `${[...primary.before, ...[...entries.values()].flat(), ...primary.after].join("\n")}\n`;
}

export function gatherPackages(from: string, to: string) {
  const byName = new Map<string, string[]>();
  const folders = readdirSync(from, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const directory = join(from, folder.name);
    for (const name of readdirSync(directory)) {
      byName.set(name, [...(byName.get(name) ?? []), join(directory, name)]);
    }
  }
  if (!byName.size) throw new Error("No release files to publish.");
  const moves: Array<[string, string]> = [];
  const merged: Array<[string, string]> = [];
  for (const [name, paths] of byName) {
    if (paths.length === 1) {
      moves.push([paths[0]!, join(to, name)]);
    } else if (isUpdateFile(name)) {
      merged.push([join(to, name), mergeUpdateFiles(paths.map((path) => readFileSync(path, "utf8")))]);
    } else {
      throw new Error(`Multiple runners supplied ${name}.`);
    }
  }
  mkdirSync(to, { recursive: true });
  for (const [source, destination] of moves) renameSync(source, destination);
  for (const [destination, content] of merged) writeFileSync(destination, content);
}

if (import.meta.main) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) throw new Error("Usage: node scripts/merge-update-files.ts <from> <to>");
  gatherPackages(from, to);
}
