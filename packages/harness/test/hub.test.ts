import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, PlatformError } from "effect";

import {
  editJsonc,
  editJsoncPruned,
  fromMcpJson,
  portable,
  rewriteFile,
  secretsOf,
  skillFrontMatter,
  toMcpJson,
  unfilled,
} from "../src/hub.ts";

const platformError = (tag: "NotFound" | "PermissionDenied", method: string, file: string) =>
  PlatformError.systemError({ _tag: tag, module: "FileSystem", method, pathOrDescriptor: file });

const memoryFiles = (readFileString?: FileSystem.FileSystem["readFileString"]) => {
  const files = new Map<string, string>();
  const mutations: Array<string> = [];
  const fs = FileSystem.makeNoop({
    readFileString:
      readFileString ??
      ((file) =>
        files.has(file)
          ? Effect.succeed(files.get(file)!)
          : Effect.fail(platformError("NotFound", "readFileString", file))),
    makeDirectory: (directory) =>
      Effect.sync(() => {
        mutations.push(`makeDirectory:${directory}`);
      }),
    makeTempFileScoped: (options) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const scratch = `${options?.directory ?? ""}/${options?.prefix ?? ""}scratch${options?.suffix ?? ""}`;
          mutations.push(`makeTempFileScoped:${scratch}`);
          files.set(scratch, "");
          return scratch;
        }),
        (scratch) => Effect.sync(() => void files.delete(scratch)),
      ),
    writeFileString: (file, text) =>
      Effect.sync(() => {
        mutations.push(`writeFileString:${file}`);
        files.set(file, text);
      }),
    rename: (from, to) =>
      Effect.sync(() => {
        mutations.push(`rename:${from}:${to}`);
        files.set(to, files.get(from)!);
        files.delete(from);
      }),
  });
  return { files, fs, mutations };
};

describe("secretsOf", () => {
  it("treats a harness's redacted names as set secrets", () => {
    expect(secretsOf(["REDACTED"])).toEqual([{ name: "REDACTED", set: true }]);
  });
});

describe("the mcpServers format", () => {
  it("reads stdio and http servers, keeping only the names of their secrets", () => {
    const stdio = fromMcpJson(
      "gh",
      { command: "npx", args: ["-y", "gh"], env: { TOKEN: "secret" } },
      "user",
      "f",
    );
    expect(stdio).toEqual({
      name: "gh",
      scope: "user",
      transport: "stdio",
      command: "npx",
      args: ["-y", "gh"],
      env: [{ name: "TOKEN", set: true }],
      headers: [],
      enabled: true,
      disabledTools: [],
      file: "f",
    });
    expect(JSON.stringify(stdio)).not.toContain("secret");
    expect(fromMcpJson("web", { url: "https://x" }, "project", undefined)?.transport).toBe("http");
    expect(fromMcpJson("old", { type: "sse", url: "https://x" }, "project", undefined)?.transport).toBe(
      "sse",
    );
    expect(fromMcpJson("broken", { args: [] }, "user", undefined)).toBeUndefined();
  });

  it("copies a server's shape with its secrets blank", () => {
    const server = fromMcpJson(
      "web",
      { type: "http", url: "https://x", headers: { Authorization: "Bearer t" }, env: { UNUSED: "" } },
      "user",
      undefined,
    )!;
    const shape = portable(server);
    expect(toMcpJson(shape)).toEqual({ type: "http", url: "https://x", headers: { Authorization: "" } });
    expect(unfilled(shape)).toEqual(["Authorization"]);
  });
});

describe("editJsonc", () => {
  it("changes one value and keeps comments and indentation", () => {
    const text = '{\n    // mine\n    "a": 1\n}\n';
    expect(editJsonc(text, ["b"], true)).toBe('{\n    // mine\n    "a": 1,\n    "b": true\n}\n');
    expect(editJsonc("", ["a", "b"], 1)).toBe('{\n  "a": {\n    "b": 1\n  }\n}\n');
  });

  it("drops a value left empty, and the objects it emptied", () => {
    const text = '{\n  "keep": 1,\n  "permissions": {\n    "deny": ["x"]\n  }\n}\n';
    expect(editJsoncPruned(text, ["permissions", "deny"], [])).toBe('{\n  "keep": 1\n}\n');
  });
});

describe("skillFrontMatter", () => {
  it("reads the name and description, quoted or folded", () => {
    expect(skillFrontMatter('---\nname: review\ndescription: "Reviews code"\n---\nbody')).toEqual({
      name: "review",
      description: "Reviews code",
    });
    expect(skillFrontMatter("---\r\nname: x\r\ndescription: >\r\n  Two\r\n  lines\r\n---\r\n")).toEqual({
      name: "x",
      description: "Two lines",
    });
    expect(skillFrontMatter("no front matter")).toEqual({});
  });

  it("keeps a skill's name free of its YAML comment", () => {
    expect(skillFrontMatter('---\nname: review # comment\ndescription: "Reviews \\"code\\""\n---\n')).toEqual(
      {
        name: "review",
        description: 'Reviews "code"',
      },
    );
  });

  it("ignores malformed or non-mapping front matter and non-string fields", () => {
    expect(skillFrontMatter("---\nname: [unterminated\n---\n")).toEqual({});
    expect(skillFrontMatter("---\n- list\n---\n")).toEqual({});
    expect(skillFrontMatter("---\nname: 42\ndescription: false\n---\n")).toEqual({});
    expect(skillFrontMatter("---\nname: a\nname: b\n---\n")).toEqual({});
  });
});

describe("rewriteFile", () => {
  it.effect("writes a config that was missing, cleaning its scratch file up", () => {
    const memory = memoryFiles();
    return Effect.gen(function* () {
      yield* rewriteFile("/config.json", (before) => {
        assert.strictEqual(before, "");
        return '{"a":1}\n';
      });
      assert.deepEqual([...memory.files.keys()], ["/config.json"]);
      assert.strictEqual(memory.files.get("/config.json"), '{"a":1}\n');
    }).pipe(Effect.provideService(FileSystem.FileSystem, memory.fs), Effect.provide(Path.layer));
  });

  it.effect("does not edit or write when the file cannot be read", () => {
    const failure = platformError("PermissionDenied", "readFileString", "/config.json");
    const memory = memoryFiles(() => Effect.fail(failure));
    let edited = false;
    return Effect.gen(function* () {
      const error = yield* rewriteFile("/config.json", () => {
        edited = true;
        return "after";
      }).pipe(Effect.flip);
      assert.strictEqual(error, failure);
      assert.strictEqual(edited, false);
      assert.deepEqual(memory.mutations, []);
    }).pipe(Effect.provideService(FileSystem.FileSystem, memory.fs), Effect.provide(Path.layer));
  });
});
