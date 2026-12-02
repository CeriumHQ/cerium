import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, realpath, rm } from "node:fs/promises";
import { resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const supplied = process.env["CERIUM_CLI_UI_DIR"];
const ui = supplied ? resolve(supplied) : resolve(root, "../ui/dist-local");
if (!supplied && !existsSync(resolve(ui, "index.html")))
  execFileSync("bun", ["run", "build:local"], { cwd: resolve(root, "../ui"), stdio: "inherit" });
for (const page of ["index.html", "artifact.html", "assets"])
  if (!existsSync(resolve(ui, page))) throw new Error(`Missing ${page} in the local UI build at ${ui}.`);
const destination = resolve(root, "ui");
const source = await realpath(ui);
const target = existsSync(destination) ? await realpath(destination) : destination;
if (source !== target) {
  if (source.startsWith(target + sep) || target.startsWith(source + sep))
    throw new Error("The CLI UI source and output directories overlap.");
  await rm(destination, { recursive: true, force: true });
  await cp(source, destination, { recursive: true });
}
const migrations = resolve(root, "migrations");
await rm(migrations, { recursive: true, force: true });
await cp(resolve(root, "../../packages/store/migrations"), migrations, { recursive: true });
await copyFile(resolve(root, "../../LICENSE"), resolve(root, "LICENSE"));
await copyFile(resolve(root, "../../THIRD_PARTY_NOTICES.md"), resolve(root, "THIRD_PARTY_NOTICES.md"));
