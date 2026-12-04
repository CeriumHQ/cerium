import { portable } from "@cerium/harness";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "vite-plus/test";
import { Effect, FileSystem, Path } from "effect";
import { join } from "node:path";

import { makeCursorHub } from "../src/hub.ts";
import { listCursorSkills, readCursorSkills } from "../src/skills.ts";

it("uses Cursor's project disabled-server list while keeping server credentials in their config", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cerium-cursor-hub-" });
      const home = join(root, "home");
      const project = join(root, "checkout");
      const nested = join(project, "subdir");
      const other = join(root, "other");
      const data = join(root, "cursor-data");
      yield* fs.makeDirectory(join(home, ".cursor"), { recursive: true });
      yield* fs.makeDirectory(nested, { recursive: true });
      yield* fs.makeDirectory(join(project, ".git"));
      yield* fs.makeDirectory(other);
      const userFile = join(home, ".cursor", "mcp.json");
      yield* fs.writeFileString(
        userFile,
        JSON.stringify({
          mcpServers: { test: { command: "fixture", env: { TOKEN: "secret-fixture" } } },
        }),
      );
      const hub = makeCursorHub(platform, home, data);
      if (!hub.setServer || !hub.addServer) throw new Error("Missing Cursor Hub operation");
      const [server] = (yield* hub.read(nested)).servers;
      if (!server) throw new Error("Missing fixture server");
      expect(server).toMatchObject({ enabled: true, env: [{ name: "TOKEN", set: true }] });
      expect(JSON.stringify(server)).not.toContain("secret-fixture");
      yield* hub.setServer(nested, server, false);
      expect((yield* hub.read(project)).servers[0]?.enabled).toBe(false);
      expect((yield* hub.read(other)).servers[0]?.enabled).toBe(true);
      yield* hub.setServer(project, server, true);
      expect((yield* hub.read(project)).servers[0]?.enabled).toBe(true);
      expect(yield* fs.readFileString(userFile)).toContain("secret-fixture");
      const destination = yield* hub.addServer(nested, "project", portable(server));
      expect(destination).toBe(join(project, ".cursor", "mcp.json"));
      expect(JSON.parse(yield* fs.readFileString(destination))).toMatchObject({
        mcpServers: { test: { command: "fixture", env: { TOKEN: "" } } },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ));

const skill = (folder: string, name: string, description: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(join(folder, name), { recursive: true });
    yield* fs.writeFileString(
      join(folder, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`,
    );
  });

/** Runs with a home folder of its own, so the user's real skills stay out of it. */
const withHome = <A, E, R>(use: (home: string, project: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cerium-cursor-skills-" });
    const home = join(root, "home");
    const project = join(root, "project");
    yield* fs.makeDirectory(home);
    yield* fs.makeDirectory(project);
    return yield* use(home, project);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("Cursor skills", () => {
  it("reads the folders the SDK scans, the user's first, then the project's and Cursor's own", () =>
    Effect.runPromise(
      withHome((home, project) =>
        Effect.gen(function* () {
          yield* skill(join(home, ".cursor", "skills"), "review", "Review a diff");
          yield* skill(join(home, ".agents", "skills"), "deploy", "Ship it");
          yield* skill(join(project, ".cursor", "skills"), "local", "Project skill");
          yield* skill(join(project, ".agents", "skills"), "review", "Shadowed by the user's");
          yield* skill(join(home, ".cursor", "skills-cursor"), "create-rule", "Cursor's own");
          // Third-party folders load only when Cursor's setting allows them.
          yield* skill(join(home, ".claude", "skills"), "claude-only", "Not offered");

          const skills = yield* readCursorSkills(project, home);
          expect(skills.map(({ name, scope }) => `${scope}:${name}`)).toEqual([
            "bundled:create-rule",
            "user:deploy",
            "project:local",
            "user:review",
          ]);
          expect(yield* listCursorSkills(project, home)).toContainEqual({
            name: "review",
            description: "Review a diff",
            path: join(home, ".cursor", "skills", "review", "SKILL.md"),
          });
        }),
      ),
    ));

  it("finds none where no folder exists", () =>
    Effect.runPromise(
      withHome((home, project) =>
        Effect.map(listCursorSkills(project, home), (skills) => expect(skills).toEqual([])),
      ),
    ));
});
