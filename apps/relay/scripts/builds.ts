// Fetches earlier releases' web UI builds into dist/builds, so a deploy keeps serving every version
// desktops still run. Each release carries its build as
// `cerium-web-<version>.tar.gz`; the newest ones are kept, up to MAX_BUILDS. Needs the GitHub CLI,
// signed in or given GH_TOKEN, and reads the repository from GH_REPO or the checkout's remote.
// Without it, a local deploy serves only this checkout's build, and says so; CI fails instead of
// deploying without the release history it was meant to keep. It also leaves the newest stable
// release's version in dist/builds/stable.txt, which the website's downloads follow.
//
// Usage: node scripts/builds.ts

import { execFile, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

/** Each build takes two of the hundred `_headers` rules Cloudflare reads (scripts/layout.ts). */
const MAX_BUILDS = 40;
const DOWNLOAD_CONCURRENCY = 4;
const ASSET = /^cerium-web-(.+)\.tar\.gz$/;

const out = join(import.meta.dirname, "..", "dist", "builds");
const exec = promisify(execFile);
const ci = process.env["GITHUB_ACTIONS"] === "true";

const commandOutput = (error: unknown): string => {
  if (typeof error !== "object" || error === null) return "";
  const { stderr, stdout } = error as { stderr?: unknown; stdout?: unknown };
  if (typeof stderr === "string" && stderr.trim() !== "") return stderr.trim();
  return typeof stdout === "string" ? stdout.trim() : "";
};

const describeError = (error: unknown): string =>
  commandOutput(error) || (error instanceof Error ? error.message : String(error));

// gh's exact answers when the release itself is fine but no web UI build is there to download:
// either it has no assets at all, or none of them match the pattern. Anything else is a failure.
const NO_ASSET_DIAGNOSTICS = new Set(["no assets match the file pattern", "no assets to download"]);

const keepBuild = (download: string, tagName: string): boolean => {
  const failure = (message: string): false => {
    if (ci) throw new Error(message);
    console.warn(message);
    return false;
  };
  if (!existsSync(download))
    return failure(`The download for ${tagName} disappeared before it could be unpacked.`);
  const archive = readdirSync(download).find((name) => ASSET.test(name));
  const version = archive?.match(ASSET)?.[1];
  if (archive === undefined || version === undefined)
    return failure(`The release ${tagName} didn't download a web UI archive.`);
  const folder = join(out, version);
  if (dirname(folder) !== out || version.toLowerCase() === "stable.txt" || existsSync(folder)) return false;

  const unpacking = mkdtempSync(join(out, ".unpack-"));
  try {
    // Read from stdin: Git Bash's tar takes a drive letter in an archive's path for a remote host.
    const input = openSync(join(download, archive), "r");
    try {
      const unpacked = spawnSync("tar", ["-xzf", "-"], {
        cwd: unpacking,
        encoding: "utf8",
        stdio: [input, "ignore", "pipe"],
      });
      if (unpacked.status !== 0) {
        return failure(
          `Couldn't unpack ${archive} from ${tagName}: ${unpacked.error?.message ?? unpacked.stderr.trim()}`,
        );
      }
    } finally {
      closeSync(input);
    }
    renameSync(unpacking, folder);
    return true;
  } finally {
    rmSync(unpacking, { recursive: true, force: true });
  }
};

interface Release {
  readonly tagName: string;
  readonly isPrerelease: boolean;
}

const isRelease = (release: unknown): release is Release =>
  typeof release === "object" &&
  release !== null &&
  typeof (release as Release).tagName === "string" &&
  typeof (release as Release).isPrerelease === "boolean";

const readReleases = (stdout: string): Release[] => {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || !parsed.every(isRelease))
    throw new Error("The release list wasn't the metadata gh documents.");
  return parsed;
};

interface Downloaded {
  readonly tagName: string;
  readonly folder?: string;
  readonly failure?: string;
}

const downloadBuild = async (tagName: string, into: string): Promise<Downloaded> => {
  try {
    await exec("gh", ["release", "download", tagName, "--pattern", "cerium-web-*.tar.gz", "--dir", into]);
    return { tagName, folder: into };
  } catch (error) {
    if (NO_ASSET_DIAGNOSTICS.has(commandOutput(error))) return { tagName };
    return { tagName, failure: describeError(error) };
  }
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Drafts, which CI gathers a nightly's packages in before publishing it, aren't released yet.
let releases: Release[];
try {
  const { stdout } = await exec("gh", [
    "release",
    "list",
    "--exclude-drafts",
    "--limit",
    "100",
    "--json",
    "tagName,isPrerelease",
  ]);
  releases = readReleases(stdout);
} catch (error) {
  const message = `Couldn't list Cerium's releases, so only this checkout's web UI is served: ${describeError(error)}`;
  if (ci) throw new Error(message, { cause: error });
  console.warn(message);
  process.exit(0);
}

// The website's downloads name the newest stable release, never a nightly (scripts/layout.ts).
const stable = releases.find((release) => !release.isPrerelease)?.tagName.replace(/^v/, "");
if (stable !== undefined) writeFileSync(join(out, "stable.txt"), stable);

let kept = 0;
let next = 0;
while (next < releases.length && kept < MAX_BUILDS) {
  // Keep at most one batch on disk and stop downloading at the release that fills the last slot.
  const batch = releases.slice(next, next + Math.min(DOWNLOAD_CONCURRENCY, MAX_BUILDS - kept));
  const downloads = mkdtempSync(join(tmpdir(), "cerium-web-"));
  try {
    const fetched = await Promise.all(
      batch.map(({ tagName }, index) => downloadBuild(tagName, join(downloads, String(index)))),
    );
    const problems: string[] = [];
    // Process in the CLI's newest-first order, even when older downloads finish first.
    for (const download of fetched) {
      if (download.failure !== undefined) {
        const message = `Couldn't download ${download.tagName}'s web UI build: ${download.failure}`;
        if (ci) problems.push(message);
        else console.warn(`${message}; skipping it.`);
      } else if (download.folder !== undefined && keepBuild(download.folder, download.tagName)) {
        kept += 1;
      }
    }
    if (problems.length !== 0) throw new Error(problems.join("\n"));
  } finally {
    rmSync(downloads, { recursive: true, force: true });
  }
  next += batch.length;
}
console.log(`Fetched ${kept} earlier web UI builds.`);
