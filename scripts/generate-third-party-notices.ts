// Generates THIRD_PARTY_NOTICES.md (and apps/site/public/THIRD_PARTY_NOTICES.txt) from the exact
// runtime dependency closures bundled into Cerium's UI, website, and packaged backend, together with
// vendored fonts, icons, and Chromium notice pointers.
//
// Usage:
//   node scripts/generate-third-party-notices.ts         # regenerate notices
//   node scripts/generate-third-party-notices.ts --check # fail if out of date
//   node scripts/generate-third-party-notices.ts --stage # regenerate and stage notices

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");

type Surface = "ui" | "site" | "backend";

interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly license?: string | { readonly type?: string };
  readonly author?: string | { readonly name?: string; readonly email?: string; readonly url?: string };
  readonly homepage?: string;
  readonly repository?: string | { readonly url?: string };
  readonly dependencies?: Record<string, string>;
}

interface PackageRecord {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly copyright: string | undefined;
  readonly url: string | undefined;
  readonly noticeText: string | undefined;
  readonly licenseText: string | undefined;
  readonly surfaces: Set<Surface>;
}

const normalizeLicense = (pkg: PackageJson, licenseText: string | undefined): string => {
  const raw = typeof pkg.license === "string" ? pkg.license : pkg.license?.type;
  if (raw && raw.trim() !== "") return raw.trim();
  if (licenseText && /The MIT License|Permission is hereby granted, free of charge/i.test(licenseText)) {
    return "MIT";
  }
  return "SEE LICENSE";
};

const extractRepositoryUrl = (pkg: PackageJson): string | undefined => {
  const candidate =
    typeof pkg.homepage === "string" && pkg.homepage.startsWith("http")
      ? pkg.homepage
      : typeof pkg.repository === "string"
        ? pkg.repository
        : pkg.repository?.url;
  if (!candidate) return undefined;
  return candidate
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "")
    .replace(/^github:/, "https://github.com/");
};

const extractCopyright = (pkg: PackageJson, licenseText: string | undefined): string | undefined => {
  if (licenseText) {
    const lines = licenseText
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^[-*#>\s]+/, ""))
      .filter((line) => /^(?:Copyright\b|\(c\)\s*\d|©\s*\d)/.test(line))
      .filter(
        (line) =>
          !/copyright holder|copyright owner|copyright notice|copyright law|copyright license|copyright statement|\[yyyy\]|copyrighted/i.test(
            line,
          ),
      );
    if (lines.length > 0) {
      const unique = [...new Set(lines.map((line) => line.replace(/\s+/g, " ")))];
      return unique.slice(0, 2).join("; ");
    }
  }
  if (typeof pkg.author === "string" && pkg.author.trim() !== "") {
    return `Author: ${pkg.author.trim()}`;
  }
  if (pkg.author && typeof pkg.author === "object" && pkg.author.name) {
    return `Author: ${pkg.author.name.trim()}`;
  }
  if (pkg.name?.startsWith("onnxruntime-")) return "Copyright (c) Microsoft Corporation";
  return undefined;
};

const findPackageFile = (dir: string, pattern: RegExp): string | undefined => {
  const files = readdirSync(dir).sort();
  const match = files.find((file) => pattern.test(file));
  return match ? readFileSync(join(dir, match), "utf8").trim() : undefined;
};

const resolvePackageDir = (fromPkgJson: string, depName: string): string | undefined => {
  const req = createRequire(fromPkgJson);
  try {
    return dirname(req.resolve(`${depName}/package.json`));
  } catch {
    try {
      let current = dirname(req.resolve(depName));
      while (current !== dirname(current)) {
        const candidate = join(current, "package.json");
        if (existsSync(candidate)) {
          const parsed = JSON.parse(readFileSync(candidate, "utf8")) as PackageJson;
          if (parsed.name === depName) return current;
        }
        current = dirname(current);
      }
    } catch {
      // Optional or platform-specific dependency not installed on this host.
    }
  }
  return undefined;
};

export const collectBundledPackages = (root: string = repoRoot): PackageRecord[] => {
  const records = new Map<string, PackageRecord>();

  const walk = (entryDir: string, surface: Surface, onlyTopLevelDeps?: readonly string[]) => {
    const visited = new Set<string>();
    const visit = (pkgDir: string, isEntry: boolean) => {
      const realDir = resolve(pkgDir);
      if (visited.has(realDir)) return;
      visited.add(realDir);

      const pkgPath = join(realDir, "package.json");
      if (!existsSync(pkgPath)) return;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as PackageJson;
      const name = pkg.name;
      const version = pkg.version;

      if (!isEntry && name && version && !name.startsWith("@cerium/")) {
        const key = `${name}@${version}`;
        const existing = records.get(key);
        if (existing) {
          existing.surfaces.add(surface);
        } else {
          const licenseText = findPackageFile(realDir, /^licen[cs]e(?:\.(?:md|txt))?$/i);
          const noticeText = findPackageFile(realDir, /^notice(?:\.(?:md|txt))?$/i);
          records.set(key, {
            name,
            version,
            license: normalizeLicense(pkg, licenseText),
            copyright: extractCopyright(pkg, licenseText),
            url: extractRepositoryUrl(pkg),
            noticeText,
            licenseText,
            surfaces: new Set([surface]),
          });
        }
      }

      const deps = isEntry && onlyTopLevelDeps ? onlyTopLevelDeps : Object.keys(pkg.dependencies ?? {});
      for (const dep of deps) {
        const resolved = resolvePackageDir(pkgPath, dep);
        if (resolved) visit(resolved, false);
      }
    };

    visit(join(root, entryDir), true);
  };

  walk("apps/ui", "ui");
  walk("apps/site", "site");
  walk("apps/backend", "backend", ["@effect/platform-node", "@effect/platform-node-shared"]);

  return [...records.values()].sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
};

const pickLicenseSample = (
  packages: readonly PackageRecord[],
  predicate: (record: PackageRecord) => boolean,
): string => {
  const found = packages.find((record) => predicate(record) && record.licenseText);
  if (!found?.licenseText) {
    throw new Error("Expected a bundled package with a matching LICENSE file.");
  }
  return found.licenseText;
};

const stripLeadingCopyrightBlock = (text: string): string => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) =>
    /^(?:Permission is hereby granted|Permission to use, copy, modify|Redistribution and use in source)/i.test(
      line.trim(),
    ),
  );
  return (start >= 0 ? lines.slice(start) : lines).join("\n").trim();
};

const escapeText = (text: string): string => text.replaceAll("\n", " ").replace(/\s+/g, " ").trim();

export const renderThirdPartyNotices = (root: string = repoRoot): string => {
  const packages = collectBundledPackages(root);

  const oflText = pickLicenseSample(packages, (p) => p.name === "@fontsource-variable/red-hat-text");
  const mitText = stripLeadingCopyrightBlock(
    pickLicenseSample(packages, (p) => p.license === "MIT" && p.name === "react"),
  );
  const iscText = stripLeadingCopyrightBlock(
    pickLicenseSample(packages, (p) => p.license === "ISC" && p.name === "lucide-react"),
  );
  const bsd2Text = stripLeadingCopyrightBlock(
    pickLicenseSample(packages, (p) => p.license === "BSD-2-Clause"),
  );
  const bsd3Text = stripLeadingCopyrightBlock(
    pickLicenseSample(packages, (p) => p.license === "BSD-3-Clause"),
  );
  const epl2Text = pickLicenseSample(packages, (p) => p.license === "EPL-2.0");

  const withNotices = packages.filter((p) => p.noticeText !== undefined);
  const eplPackages = packages.filter((p) => p.license.includes("EPL-2.0"));

  const rows = packages.map((pkg) => {
    const surfaces = [...pkg.surfaces].sort().join(", ");
    const licenseNote = pkg.name === "dompurify" ? `${pkg.license} (Cerium elects Apache-2.0)` : pkg.license;
    const holder = pkg.copyright ?? pkg.url ?? "See upstream package";
    return `- \`${pkg.name}@${pkg.version}\` — ${escapeText(licenseNote)} (${surfaces}) — ${escapeText(holder)}`;
  });

  const sections: string[] = [
    "# Third-party notices",
    "",
    "<!-- Generated by `bun run notices` (`scripts/generate-third-party-notices.ts`). Do not edit by hand. -->",
    "",
    "Cerium is licensed under the Apache License 2.0 (`LICENSE`). Cerium's desktop app, CLI/local browser UI, web app, and website bundle or include the third-party works listed below, each under its own license.",
    "",
    "Runtime Node.js packages shipped unbundled inside the desktop app (`resources/app/node_modules`) and standalone CLI archive (`node_modules`, plus Node.js under `runtime/LICENSE`) retain their own license files. Electron's license ships as `LICENSE.electron.txt`.",
    "",
    "To read Chromium's full notices offline in the desktop app, open **Settings → General → About → View Chromium notices** (or open `LICENSES.chromium.html` beside this file in `Cerium.app/Contents/Resources` on macOS or the app's `resources` folder on Windows and Linux). The HTML reader holds a losslessly compressed copy of Electron's Chromium notices and can save the original HTML byte-for-byte.",
    "",
    "## Fonts",
    "",
    "Shipped in the app, web client, relay, and website as unmodified web fonts packaged by [Fontsource](https://fontsource.org), under the SIL Open Font License 1.1 (text below):",
    "",
    "- **Anybody**: Copyright 2020 The Anybody Project Authors (https://github.com/Etcetera-Type-Co/Anybody) — App, relay",
    "- **Red Hat Text**: Copyright 2024 The Red Hat Project Authors (https://github.com/RedHatOfficial/RedHatFont) — App, artifacts, relay, site",
    "- **Red Hat Display**: Copyright 2024 The Red Hat Project Authors (https://github.com/RedHatOfficial/RedHatFont) — Site",
    "- **Red Hat Mono**: Copyright 2024 The Red Hat Project Authors (https://github.com/RedHatOfficial/RedHatFont) — App, artifacts, site",
    "",
    "## Icons and marks",
    "",
    "- **Material Icon Theme** (file and folder icons, `apps/ui/src/components/fileIcons/svgs.ts`): Copyright (c) 2025 Material Extensions, https://github.com/material-extensions/vscode-material-icon-theme. MIT License (below).",
    "- **LobeHub Icons** (harness marks in the app and website, `apps/ui/src/components/ProviderLogo.tsx`, `apps/ui/src/assets/providers/`): Copyright (c) 2023 LobeHub, https://github.com/lobehub/lobe-icons. MIT License (below).",
    "- **Lucide** (interface icons, through `lucide-react`): Copyright (c) 2026 Lucide Icons and Contributors, https://lucide.dev. ISC License (below). Some Lucide icons derive from Feather, Copyright (c) 2013-present Cole Bemis, under the MIT License (below).",
    "- **Simple Icons** (Apple mark on the website): CC0 1.0, https://simpleicons.org.",
    "- **Tux** (Linux mascot on the website): drawn by Larry Ewing, https://commons.wikimedia.org/wiki/File:Tux.svg.",
    "",
    "Third-party product names and logos identify those products and remain trademarks of their respective owners. Cerium is an independent project, not affiliated with or endorsed by them.",
    "",
    "## Dictation runtime",
    "",
    "The desktop app uses ONNX Runtime Web, including its optional downloadable WebAssembly binary (verified by SHA-256). Copyright (c) Microsoft Corporation. All rights reserved. MIT License (below).",
    "",
    "## Eclipse Public License 2.0 source availability",
    "",
    ...eplPackages.map(
      (pkg) =>
        `- **${pkg.name} ${pkg.version}** is distributed unmodified in bundled UI assets under the Eclipse Public License 2.0 (full text below). Its source code is available from its upstream repository: ${pkg.url ?? "https://github.com/kieler/elkjs"}.`,
    ),
    "",
    `## Bundled third-party packages (${packages.length})`,
    "",
    "Every third-party package in the runtime dependency closure bundled into `apps/ui` (desktop UI, CLI local UI, and web client), `apps/site` (website), and the bundled backend packages (`@effect/platform-node*`):",
    "",
    ...rows,
  ];

  if (withNotices.length > 0) {
    sections.push("", "## Upstream NOTICE files");
    for (const pkg of withNotices) {
      sections.push("", `### ${pkg.name} (${pkg.version})`, "", "```text", pkg.noticeText!, "```");
    }
  }

  sections.push(
    "",
    "## License texts",
    "",
    "Packages under Apache-2.0 are governed by the Apache License 2.0 shipped in Cerium's `LICENSE` file. Dual-licensed packages (`dompurify`: `MPL-2.0 OR Apache-2.0`; `type-fest`: `MIT OR CC0-1.0`) are redistributed under Apache-2.0 or MIT respectively.",
    "",
    "### SIL Open Font License 1.1",
    "",
    "```text",
    oflText,
    "```",
    "",
    "### MIT License",
    "",
    "```text",
    mitText,
    "```",
    "",
    "### ISC License",
    "",
    "```text",
    iscText,
    "```",
    "",
    "### BSD 2-Clause License",
    "",
    "```text",
    bsd2Text,
    "```",
    "",
    "### BSD 3-Clause License",
    "",
    "```text",
    bsd3Text,
    "```",
    "",
    "### Eclipse Public License 2.0",
    "",
    "```text",
    epl2Text,
    "```",
    "",
  );

  return sections.join("\n");
};

export const noticeTargets = ["THIRD_PARTY_NOTICES.md", "apps/site/public/THIRD_PARTY_NOTICES.txt"] as const;

const targets = noticeTargets.map((file) => join(repoRoot, ...file.split("/")));

export const stageThirdPartyNotices = (root: string = repoRoot): void => {
  execFileSync("git", ["add", "--", ...noticeTargets], { cwd: root, stdio: "inherit" });
};

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const stage = process.argv.includes("--stage");
  const expected = renderThirdPartyNotices(repoRoot);
  if (check) {
    const stale = targets.filter((file) => !existsSync(file) || readFileSync(file, "utf8") !== expected);
    if (stale.length > 0) {
      console.error("Third-party notices are out of date. Run `bun run notices` to regenerate:");
      for (const file of stale) console.error(`  - ${file}`);
      process.exitCode = 1;
    } else {
      console.log("Third-party notices are up to date.");
    }
  } else {
    for (const file of targets) writeFileSync(file, expected, "utf8");
    if (stage) stageThirdPartyNotices(repoRoot);
    console.log(`Updated ${targets.length} third-party notice files.`);
  }
}
