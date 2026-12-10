// Plans Cerium's automatic releases: the version a nightly or stable
// build gets, whether it has anything to publish, and its release notes.
//
// Usage:
//   node scripts/release.ts nightly --build=<n> [--notes=<file>]
//   node scripts/release.ts stable [--commit=<sha>] [--version=<x.y.z>] [--notes=<file>]
//   node scripts/release.ts changelog [--version=<x.y.z>] [--date=<YYYY-MM-DD>] [--file=<path>]
//   node scripts/release.ts ci-check [--branch=<name>]
//
// A nightly covers the commits pushed since the previous release, published as
// `<next version>-nightly.n<build, padded to six digits>` when one of them changes the app. The
// padded, letter-prefixed build sorts the same read as text as it does as a version: GitHub orders
// a day's releases by tag as text, so an unpadded `nightly.9` would sit above `nightly.13`, and a
// purely numeric identifier may not carry leading zeroes under semver, while an alphanumeric one
// may. A stable promotes the newest
// nightly's commit, versioned from its Conventional Commits since the last stable: a breaking change
// bumps the major (the minor before 1.0), a feature the minor, any other change that ships the
// patch. Its notes come from that version's section in CHANGELOG.md when present, or the Unreleased
// entries added since the last stable. `changelog` moves entries already shipped in stable tags (or
// all Unreleased entries when `--version` is given) out of Unreleased into versioned sections. The
// plan is printed and, on GitHub Actions, written to $GITHUB_OUTPUT as `publish`, `version`, `tag`,
// `title` and `commit`.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly nightly?: number | undefined;
}

export type Bump = "major" | "minor" | "patch";

/** Nightly tags before the padded build read `-nightly.<build>`; both spellings name one build. */
const tagPattern = /^v(\d+)\.(\d+)\.(\d+)(?:-nightly\.n?(\d+))?$/;
const subjectPattern = /^([a-z]+)(?:\([^)]*\))?(!)?: /;

/** Commit types whose changes reach the installed app; docs, test, ci and chore commits don't. */
const shippingTypes = new Set(["build", "feat", "fix", "perf", "refactor", "revert", "style"]);

// The desktop and CLI ship these workspaces and shared packages. The root build files and dependency
// patches can change what those artifacts contain; the website, relay, documentation, CI and release
// tooling can't, apart from the installer scripts copied into each CLI release.
const appTrees = ["apps/backend/", "apps/cli/", "apps/desktop/", "apps/ui/", "packages/", "patches/"];
const appBuildFile =
  /^(?:bun\.lock|bunfig\.toml|package\.json|tsconfig(?:\.[^./]+)?\.json|vite\.config\.ts|LICENSE|THIRD_PARTY_NOTICES\.md)$/;
const testFile = /(?:^|\/)(?:test|tests)(?:\/|$)|\.(?:test|spec)\.[^/]+$/;
const cliInstallers = new Set(["apps/site/public/install.sh", "apps/site/public/install.ps1"]);

/** Whether changing one of these files can change the desktop app or CLI people install. */
export const affectsApp = (files: readonly string[]): boolean =>
  files.some(
    (file) =>
      cliInstallers.has(file) ||
      (!testFile.test(file) && (appTrees.some((tree) => file.startsWith(tree)) || appBuildFile.test(file))),
  );

const unsignedNote = [
  "The Windows installer is unsigned for now, so Windows SmartScreen asks before running it (More info → Run anyway). Or run `cerium-host ui` to open Cerium locally in your browser without a desktop installer.",
  "On Linux, install the `.deb` (Ubuntu/Debian) or `.rpm` (Fedora/RHEL), or download the AppImage, make it executable (`chmod +x Cerium-*.AppImage`) and run it (needs `libfuse2` / `libfuse2t64` on Ubuntu 24.04+).",
  "On an Apple silicon Mac, open the arm64 disk image and drag Cerium into Applications. Until the app is notarized, macOS asks before its first start: try opening it once, then choose Open Anyway in System Settings → Privacy & Security (or run `xattr -cr /Applications/Cerium.app`).",
  "Verify any release binary or CLI archive with `gh attestation verify <file> -R CeriumHQ/cerium`.",
].join("\n\n");

export const parseTag = (tag: string): Version | undefined => {
  const match = tagPattern.exec(tag);
  if (match === null) return undefined;
  const [, major, minor, patch, nightly] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    nightly: nightly === undefined ? undefined : Number(nightly),
  };
};

export const formatVersion = ({ major, minor, patch, nightly }: Version): string =>
  `${major}.${minor}.${patch}${nightly === undefined ? "" : `-nightly.n${String(nightly).padStart(6, "0")}`}`;

/** Semver precedence: a nightly comes before the release it leads up to. */
export const compareVersions = (a: Version, b: Version): number =>
  a.major - b.major ||
  a.minor - b.minor ||
  a.patch - b.patch ||
  (a.nightly ?? Number.MAX_SAFE_INTEGER) - (b.nightly ?? Number.MAX_SAFE_INTEGER);

/** The bump a range of commit subjects calls for, or undefined when none of them ships. */
export const bumpFor = (subjects: readonly string[]): Bump | undefined => {
  let bump: Bump | undefined;
  for (const subject of subjects) {
    const [, type = "", breaking] = subjectPattern.exec(subject) ?? [];
    if (breaking !== undefined) return "major";
    if (!shippingTypes.has(type)) continue;
    bump = type === "feat" ? "minor" : (bump ?? "patch");
  }
  return bump;
};

export const bumpVersion = ({ major, minor, patch }: Version, bump: Bump): Version => {
  // Before 1.0, a breaking change bumps the minor.
  if (bump === "major" && major > 0) return { major: major + 1, minor: 0, patch: 0 };
  if (bump === "patch") return { major, minor, patch: patch + 1 };
  return { major, minor: minor + 1, patch: 0 };
};

const standardHeadings = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"] as const;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const sectionEntries = (
  changelog: string,
  matchesHeading: (line: string) => boolean,
): Map<string, string[]> => {
  const sections = new Map<string, string[]>();
  let active = false;
  let entries: string[] | undefined;
  for (const line of changelog.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      active = matchesHeading(line);
      entries = undefined;
    } else if (!active) {
      continue;
    } else if (line.startsWith("### ")) {
      const heading = line.slice(4).trim();
      entries = sections.get(heading);
      if (entries === undefined) {
        entries = [];
        sections.set(heading, entries);
      }
    } else if (entries !== undefined && line.startsWith("- ")) {
      entries.push(line);
    } else if (entries !== undefined && entries.length > 0 && /^\s+\S/.test(line)) {
      entries[entries.length - 1] += `\n${line}`;
    }
  }
  return sections;
};

/** The entries under each heading of the changelog's Unreleased section, continuation lines included. */
export const unreleasedEntries = (changelog: string): Map<string, string[]> =>
  sectionEntries(changelog, (line) => /^## \[?unreleased\]?/i.test(line));

/** The entries under a specific version heading (`## [x.y.z]` or `## x.y.z`). */
export const versionEntries = (changelog: string, version: string): Map<string, string[]> => {
  const pattern = new RegExp(`^## \\[?v?${escapeRegExp(version)}\\]?(?:\\s|$)`);
  return sectionEntries(changelog, (line) => pattern.test(line));
};

/** Formats grouped changelog entries as markdown, ordering standard Keep a Changelog headings first. */
export const formatSections = (sections: ReadonlyMap<string, readonly string[]>): string => {
  const ordered = [
    ...standardHeadings.filter((heading) => sections.has(heading)),
    ...[...sections.keys()].filter((heading) => !(standardHeadings as readonly string[]).includes(heading)),
  ];
  return ordered
    .map((heading) => [heading, sections.get(heading) ?? []] as const)
    .filter(([, entries]) => entries.length > 0)
    .map(([heading, entries]) => `### ${heading}\n\n${entries.join("\n")}`)
    .join("\n\n");
};

const subtractEntries = (
  after: ReadonlyMap<string, readonly string[]>,
  before: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> => {
  const known = new Set([...before.values()].flat());
  const remaining = new Map<string, string[]>();
  for (const [heading, entries] of after) {
    const added = entries.filter((entry) => !known.has(entry));
    if (added.length > 0) remaining.set(heading, added);
  }
  return remaining;
};

/** The Unreleased entries `after` has and `before` hadn't, as markdown grouped by heading. */
export const newEntries = (before: string, after: string): string =>
  formatSections(subtractEntries(unreleasedEntries(after), unreleasedEntries(before)));

/** Release notes for `version`: its explicit section in `after`, else new Unreleased entries. */
export const releaseNotes = (before: string, after: string, version: string): string => {
  const explicit = formatSections(versionEntries(after, version));
  if (explicit !== "" && formatSections(versionEntries(before, version)) === "") return explicit;
  return newEntries(before, after);
};

export interface ArchivedRelease {
  readonly version: string;
  readonly date: string;
  readonly body: string;
}

/**
 * Rewrites `CHANGELOG.md`'s Unreleased section with `remainingUnreleased` and inserts `archived`
 * versioned sections (newest first) directly underneath it, preserving preamble and older sections.
 */
export const rewriteChangelog = (
  changelog: string,
  remainingUnreleased: ReadonlyMap<string, readonly string[]>,
  archived: readonly ArchivedRelease[],
): string => {
  const fileLines = changelog.split(/\r?\n/);
  const unreleasedIndex = fileLines.findIndex((line) => /^## \[?unreleased\]?/i.test(line));
  const preamble = (unreleasedIndex === -1 ? fileLines : fileLines.slice(0, unreleasedIndex))
    .join("\n")
    .trimEnd();
  let nextSectionIndex = fileLines.length;
  if (unreleasedIndex !== -1) {
    const offset = fileLines.slice(unreleasedIndex + 1).findIndex((line) => line.startsWith("## "));
    nextSectionIndex = offset === -1 ? fileLines.length : unreleasedIndex + 1 + offset;
  }
  const rest = fileLines.slice(nextSectionIndex).join("\n").trim();

  const parts: string[] = [];
  if (preamble !== "") parts.push(preamble);
  const unreleasedBody = formatSections(remainingUnreleased);
  parts.push(unreleasedBody === "" ? "## [Unreleased]" : `## [Unreleased]\n\n${unreleasedBody}`);
  for (const release of archived) {
    parts.push(`## [${release.version}] - ${release.date}\n\n${release.body}`);
  }
  if (rest !== "") parts.push(rest);
  return `${parts.join("\n\n")}\n`;
};

const recordedVersions = (changelog: string): Set<string> => {
  const versions = new Set<string>();
  for (const line of changelog.split(/\r?\n/)) {
    const match = /^## \[?v?(\d+\.\d+\.\d+)\]?(?:\s|$)/.exec(line);
    if (match?.[1] !== undefined) versions.add(match[1]);
  }
  return versions;
};

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const tryGit = (...args: string[]): string | undefined => {
  try {
    return git(...args);
  } catch {
    return undefined;
  }
};

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

interface Tag {
  readonly name: string;
  readonly version: Version;
}

const tagsMergedInto = (commit: string): Tag[] =>
  lines(git("tag", "--list", "v*", "--merged", commit)).flatMap((name) => {
    const version = parseTag(name);
    return version === undefined ? [] : [{ name, version }];
  });

/** Release tags on `commit` or on commits after it. */
const tagsContaining = (commit: string): Tag[] =>
  lines(git("tag", "--list", "v*", "--contains", commit)).flatMap((name) => {
    const version = parseTag(name);
    return version === undefined ? [] : [{ name, version }];
  });

const newest = (tags: readonly Tag[]): Tag | undefined =>
  tags.reduce<Tag | undefined>(
    (best, tag) => (best === undefined || compareVersions(tag.version, best.version) > 0 ? tag : best),
    undefined,
  );

const commitOf = (tag: string): string => git("rev-list", "-n", "1", tag);

const range = (from: string | undefined, to: string): string => (from === undefined ? to : `${from}..${to}`);

const filesOf = (commit: string): string[] =>
  lines(git("diff-tree", "--root", "--no-commit-id", "--no-renames", "--name-only", "-r", commit));

/** The range's commit subjects, leaving out commits that can't change the installed app. */
const appSubjects = (from: string | undefined, to: string): string[] =>
  lines(git("log", "--format=%H%x00%s", range(from, to))).flatMap((line) => {
    const [commit, subject = ""] = line.split("\0");
    return commit !== undefined && affectsApp(filesOf(commit)) ? [subject] : [];
  });

const commitList = (from: string | undefined, to: string): string =>
  git("log", "--format=- %h %s", range(from, to));

/** The next stable version at a commit, from the commits since the last stable it contains. */
const nextStable = (commit: string) => {
  const lastStable = newest(tagsMergedInto(commit).filter((tag) => tag.version.nightly === undefined));
  const bump = bumpFor(appSubjects(lastStable?.name, commit));
  const base = lastStable?.version ?? { major: 0, minor: 0, patch: 0 };
  return { lastStable, bump, version: bumpVersion(base, bump ?? "patch") };
};

interface Release {
  readonly version: string;
  readonly title: string;
  readonly commit: string;
  readonly notes: string;
}

/** A nightly always has a release to package; `skip` says why it isn't published. */
interface Plan {
  readonly release?: Release;
  readonly skip?: string;
}

const planNightly = (build: number): Plan => {
  const commit = git("rev-parse", "HEAD");
  const version = formatVersion({ ...nextStable(commit).version, nightly: build });
  // The closest release tag, nightly or stable: the commits since it were pushed together.
  const previous = tryGit("describe", "--tags", "--abbrev=0", "--match", "v*", commit);
  const release = {
    version,
    title: `Cerium Nightly ${version}`,
    commit,
    notes: [
      `Nightly build of ${commit.slice(0, 7)} for testing. Cerium updates to it in place when Settings → Updates follows the nightly channel.`,
      unsignedNote,
      `### Commits since ${previous ?? "the first commit"}`,
      commitList(previous, commit),
    ].join("\n\n"),
  };
  if (previous !== undefined && commitOf(previous) === commit) {
    return { release, skip: `${previous} was already released from ${commit.slice(0, 7)}` };
  }
  // A run that finishes after a later push's mustn't publish over it: that push's nightly already
  // carries these commits, and its relay is newer.
  const later = newest(tagsContaining(commit));
  if (later !== undefined) {
    return {
      release,
      skip: `${later.name}, released from a later commit, already covers ${commit.slice(0, 7)}`,
    };
  }
  if (bumpFor(appSubjects(previous, commit)) === undefined) {
    return { release, skip: `nothing that ships changed since ${previous ?? "the first commit"}` };
  }
  return { release };
};

const planStable = (options: { readonly commit?: string; readonly version?: string }): Plan => {
  let commit = options.commit;
  if (commit === undefined) {
    const nightly = newest(tagsMergedInto("HEAD").filter((tag) => tag.version.nightly !== undefined));
    if (nightly === undefined) return { skip: "there is no nightly to promote" };
    commit = commitOf(nightly.name);
    const head = git("rev-parse", "HEAD");
    if (commit !== head) {
      const nightlyStable = nextStable(commit);
      if (nightlyStable.lastStable !== undefined && commitOf(nightlyStable.lastStable.name) === commit) {
        return { skip: `${nightlyStable.lastStable.name} already released ${commit.slice(0, 7)}` };
      }
      // GitHub rejects creating a tag with GITHUB_TOKEN on a commit whose workflow tree differs
      // from main. When only non-app files (including workflows) changed after the nightly, the
      // app source at HEAD is identical to the nightly, so promoting HEAD keeps the tag writable.
      const changed = lines(git("diff", "--name-only", commit, head));
      if (changed.some((file) => file.startsWith(".github/workflows/")) && !affectsApp(changed)) {
        commit = head;
      }
    }
  }
  const { lastStable, bump, version: computed } = nextStable(commit);
  if (lastStable !== undefined && commitOf(lastStable.name) === commit) {
    return { skip: `${lastStable.name} already released ${commit.slice(0, 7)}` };
  }

  let version = computed;
  if (options.version !== undefined) {
    const requested = parseTag(`v${options.version}`);
    if (requested === undefined || requested.nightly !== undefined) {
      throw new Error(`A stable version reads x.y.z, not "${options.version}".`);
    }
    if (lastStable !== undefined && compareVersions(requested, lastStable.version) <= 0) {
      throw new Error(`${options.version} doesn't come after the last stable, ${lastStable.name}.`);
    }
    version = requested;
  } else if (bump === undefined) {
    return { skip: `nothing that ships changed since ${lastStable?.name ?? "the start"}` };
  }

  const stable = formatVersion(version);
  const tagged = tryGit("rev-parse", "--verify", `refs/tags/v${stable}^{commit}`);
  if (tagged !== undefined && tagged !== commit) {
    return { skip: `v${stable} already points to another commit` };
  }
  const changelogAt = (rev: string | undefined) =>
    rev === undefined ? "" : (tryGit("show", `${rev}:CHANGELOG.md`) ?? "");
  const entries = releaseNotes(changelogAt(lastStable?.name), changelogAt(commit), stable);
  return {
    release: {
      version: stable,
      title: `Cerium ${stable}`,
      commit,
      notes: [
        entries === "" ? "No changes were recorded in CHANGELOG.md." : entries,
        unsignedNote,
        `<details>\n<summary>Commits since ${lastStable?.name ?? "the start"}</summary>\n\n${commitList(lastStable?.name, commit)}\n\n</details>`,
      ].join("\n\n"),
    },
  };
};

const isoDateOf = (rev: string): string => git("log", "-1", "--format=%cs", rev);

const syncChangelog = (options: {
  readonly file: string;
  readonly version?: string;
  readonly date?: string;
}): boolean => {
  const current = readFileSync(options.file, "utf8");

  if (options.version !== undefined) {
    const requested = parseTag(`v${options.version}`);
    if (requested === undefined || requested.nightly !== undefined) {
      throw new Error(`A stable version reads x.y.z, not "${options.version}".`);
    }
    const version = formatVersion(requested);
    if (recordedVersions(current).has(version)) {
      throw new Error(`CHANGELOG.md already has a section for ${version}.`);
    }
    const unreleased = unreleasedEntries(current);
    const body = formatSections(unreleased);
    if (body === "") {
      console.log(`CHANGELOG.md Unreleased is already empty; nothing to archive under ${version}.`);
      return false;
    }
    const date = options.date ?? new Date().toISOString().slice(0, 10);
    const updated = rewriteChangelog(current, new Map(), [{ version, date, body }]);
    writeFileSync(options.file, updated);
    console.log(`Archived Unreleased entries under [${version}] - ${date}.`);
    return true;
  }

  const stables = tagsMergedInto("HEAD")
    .filter((tag) => tag.version.nightly === undefined)
    .sort((a, b) => compareVersions(a.version, b.version));
  const changelogAt = (rev: string | undefined) =>
    rev === undefined ? "" : (tryGit("show", `${rev}:CHANGELOG.md`) ?? "");

  const existing = recordedVersions(current);
  const archived: ArchivedRelease[] = [];
  let previousChangelog = "";
  for (const tag of stables) {
    const version = formatVersion(tag.version);
    const atTag = changelogAt(tag.name);
    if (!existing.has(version)) {
      const body = releaseNotes(previousChangelog, atTag, version);
      if (body !== "") {
        archived.unshift({ version, date: isoDateOf(tag.name), body });
      }
    }
    previousChangelog = atTag;
  }

  const latestStable = stables.at(-1);
  const shipped =
    latestStable === undefined ? new Map<string, string[]>() : unreleasedEntries(previousChangelog);
  const remaining = subtractEntries(unreleasedEntries(current), shipped);
  const updated = rewriteChangelog(current, remaining, archived);
  if (updated === current) {
    console.log("CHANGELOG.md is already up to date.");
    return false;
  }
  writeFileSync(options.file, updated);
  if (archived.length > 0) {
    console.log(`Archived ${archived.map((release) => release.version).join(", ")} in ${options.file}.`);
  } else {
    console.log(`Cleaned Unreleased entries in ${options.file}.`);
  }
  return true;
};

export interface WorkflowRun {
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly head_sha: string;
  readonly created_at?: string | undefined;
}

export interface CiCheck {
  readonly green: boolean;
  readonly reason: string;
}

const ciEvents = new Set(["push", "workflow_dispatch"]);

const runTimestamp = (run: WorkflowRun): number => {
  const parsed = Date.parse(run.created_at ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** Whether the latest push or manual CI run on `head` completed successfully. */
export const mainCiCheck = (runs: readonly WorkflowRun[], head: string): CiCheck => {
  const short = head.slice(0, 7);
  const latest = runs
    .filter((run) => run.head_sha === head && ciEvents.has(run.event))
    .toSorted((a, b) => runTimestamp(b) - runTimestamp(a))[0];
  if (latest === undefined) return { green: false, reason: `no CI run found for ${short}` };
  if (latest.status !== "completed") return { green: false, reason: `CI for ${short} is ${latest.status}` };
  if (latest.conclusion !== "success") {
    return { green: false, reason: `CI for ${short} finished with ${latest.conclusion ?? "unknown"}` };
  }
  return { green: true, reason: `CI for ${short} passed` };
};

const checkMainCi = (branch: string): void => {
  const repo = process.env["GITHUB_REPOSITORY"];
  if (repo === undefined || repo === "") {
    throw new Error("GITHUB_REPOSITORY is required for ci-check.");
  }
  const head = tryGit("rev-parse", "--verify", `origin/${branch}^{commit}`) ?? git("rev-parse", "HEAD");
  const raw = execFileSync(
    "gh",
    [
      "api",
      `repos/${repo}/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(branch)}&head_sha=${head}&per_page=20`,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const { workflow_runs: runs = [] } = JSON.parse(raw) as { workflow_runs?: WorkflowRun[] };
  const result = mainCiCheck(runs, head);
  console.log(result.green ? `${result.reason}.` : `Not publishing: ${result.reason}.`);
  const githubOutput = process.env["GITHUB_OUTPUT"];
  if (githubOutput !== undefined) {
    appendFileSync(githubOutput, `green=${result.green}\n`);
  }
};

const report = ({ release, skip }: Plan, notesFile: string | undefined) => {
  const publish = release !== undefined && skip === undefined;
  console.log(publish ? `Publishing ${release.title} from ${release.commit}.` : `Not publishing: ${skip}.`);
  const outputs: Record<string, string> = { publish: String(publish) };
  if (release !== undefined) {
    Object.assign(outputs, {
      version: release.version,
      tag: `v${release.version}`,
      title: release.title,
      commit: release.commit,
    });
    if (notesFile === undefined) console.log(`\n${release.notes}`);
    else writeFileSync(notesFile, `${release.notes}\n`);
  }
  const githubOutput = process.env["GITHUB_OUTPUT"];
  if (githubOutput !== undefined) {
    appendFileSync(
      githubOutput,
      Object.entries(outputs)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
};

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      build: { type: "string" },
      commit: { type: "string" },
      version: { type: "string" },
      notes: { type: "string" },
      date: { type: "string" },
      file: { type: "string" },
      branch: { type: "string" },
    },
  });
  // Workflows pass empty strings for inputs that weren't given.
  const given = (value: string | undefined) => (value === "" ? undefined : value);
  const [channel] = positionals;
  if (channel === "nightly") {
    const build = Number(values.build);
    if (!Number.isSafeInteger(build) || build < 0) throw new Error("A nightly needs --build=<n>.");
    report(planNightly(build), values.notes);
  } else if (channel === "stable") {
    const commit = given(values.commit);
    const version = given(values.version);
    report(
      planStable({
        ...(commit === undefined ? {} : { commit }),
        ...(version === undefined ? {} : { version }),
      }),
      values.notes,
    );
  } else if (channel === "changelog") {
    const version = given(values.version);
    const date = given(values.date);
    syncChangelog({
      file: given(values.file) ?? "CHANGELOG.md",
      ...(version === undefined ? {} : { version }),
      ...(date === undefined ? {} : { date }),
    });
  } else if (channel === "ci-check") {
    checkMainCi(given(values.branch) ?? "main");
  } else {
    throw new Error(
      "Usage: node scripts/release.ts nightly --build=<n> | stable [--commit=<sha>] [--version=<x.y.z>] | changelog [--version=<x.y.z>] [--date=<YYYY-MM-DD>] [--file=<path>] | ci-check [--branch=<name>]",
    );
  }
}
