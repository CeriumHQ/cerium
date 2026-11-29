import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vite-plus/test";

const exec = promisify(execFile);
const next = "1.1.0-00000000-0000-0000-0000-000000000001";

async function stage(directory: string, cli: string) {
  const node = join(directory, "runtime", process.platform === "win32" ? "node.exe" : "bin/node");
  await mkdir(dirname(node), { recursive: true });
  if (process.platform === "win32") await copyFile(process.execPath, node);
  else await symlink(process.execPath, node);
  await mkdir(join(directory, "dist"), { recursive: true });
  await writeFile(join(directory, "dist", "cli.mjs"), cli);
}

it.each(["run", "ui"])("relaunches %s on the selected release under the same supervisor", async (command) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cerium-launcher-")));
  try {
    const launcher = join(root, "bin", "standalone.mjs");
    await mkdir(dirname(launcher));
    await copyFile(join(import.meta.dirname, "../bin/standalone.mjs"), launcher);
    const report = `console.log(JSON.stringify({
      supervisor: process.ppid,
      connected: process.connected && process.env.CERIUM_HOST_SUPERVISOR_PID === String(process.ppid),
      argv: process.argv.slice(2),
      file: process.argv[1],
    }));`;
    await stage(
      root,
      `import {writeFileSync} from 'node:fs';
      ${report}
      writeFileSync(${JSON.stringify(join(root, "current-version"))}, ${JSON.stringify(next)});
      process.exit(75);`,
    );
    const release = join(root, "releases", next);
    await stage(release, report);
    const argv = [command, "--name=Test host"];
    const { stdout } = await exec(process.execPath, [launcher, ...argv], { timeout: 10_000 });
    const [first, second] = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(first).toMatchObject({ argv, connected: true });
    expect(second).toEqual({ ...first, file: join(release, "dist", "cli.mjs") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
