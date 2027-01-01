import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

// At build time, follow the installed browser dependencies, including multiple
// versions. Group only identical license texts. No package code runs here.
function installed(name: string, parent = process.cwd()) {
  for (let dir = parent; dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, "node_modules", name);
    if (existsSync(path)) return realpathSync(path);
  }
  throw new Error("Missing package for notices: " + name);
}

export function websiteLicenses() {
  const seen = new Set<string>();
  const licenses = new Map<string, string[]>();
  function visit(dir: string, follow = true) {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const file = readdirSync(dir).find((name) => /^license(\.md|\.txt)?$/i.test(name));
    if (!file) throw new Error("Missing license for " + pkg.name);
    const license = readFileSync(join(dir, file), "utf8").trim();
    const names = licenses.get(license) ?? [];
    names.push(pkg.name + " " + pkg.version);
    licenses.set(license, names);
    if (follow) {
      for (const name of Object.keys(pkg.dependencies ?? {})) visit(installed(name, dir));
    }
  }
  for (const name of ["as-one", "motion", "react", "react-dom"]) visit(installed(name));
  // Include Astro's client runtime and React renderer, without the build toolchain.
  const astro = installed("astro");
  const react = installed("@astrojs/react");
  const renderer = installed("@astrojs/react-renderer", react);
  for (const dir of [astro, react, renderer, installed("@astrojs/internal-helpers", renderer)])
    visit(dir, false);
  visit(installed("@astrojs/runtime", renderer));
  return [...licenses].map(([text, names]) => ({ text, names: names.sort() }));
}
