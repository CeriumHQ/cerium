import { describe, expect, it } from "@effect/vitest";

import { allowsSession, explainRequest } from "../src/features/agents/explain.ts";

const command = (text: string, extra: Record<string, unknown> = {}) =>
  explainRequest({ toolName: "Bash", summary: `Run ${text}`, input: { command: text, ...extra } });

const texts = (explained: ReturnType<typeof explainRequest>) =>
  explained.effects.map((effect) => effect.text);

describe("explaining a permission request", () => {
  it("rates reading as low risk and says nothing changes", () => {
    const explained = command("git status && ls -la");
    expect(explained.risk).toBe("low");
    expect(texts(explained)).toEqual(["Looks like a read-only command"]);
  });

  it("rates installing packages as some risk", () => {
    const explained = command("bun add zod@3.23.8");
    expect(explained.risk).toBe("some");
    expect(texts(explained)).toEqual(["Downloads packages from the internet"]);
  });

  it("rates deleting, discarding and forcing as high risk, which never allows the rest of the chat", () => {
    const commands = [
      "rm -rf ./dist",
      "Remove-Item -Recurse dist",
      "git reset --hard HEAD~1",
      "git push --force",
    ];
    expect(commands.map((text) => command(text).risk)).toEqual(["high", "high", "high", "high"]);
    expect(
      allowsSession({ toolName: "Bash", summary: "Run rm -rf ./dist", input: { command: "rm -rf ./dist" } }),
    ).toBe(false);
    expect(
      allowsSession({ toolName: "mcp__github__create_issue", summary: "Create an issue", input: {} }),
    ).toBe(true);
  });

  it("never offers a shell command for the rest of the chat, however innocent it reads", () => {
    // Even a validated read runs through a shell whose startup, aliases and argv are untrusted.
    expect(
      allowsSession({ toolName: "Bash", summary: "Run git status", input: { command: "git status" } }),
    ).toBe(false);
    expect(allowsSession({ toolName: "exec_command", summary: "Run", input: { command: ["ls"] } })).toBe(
      false,
    );
    expect(
      allowsSession({
        toolName: "shell",
        summary: "Run `ls`",
        input: { subject: { kind: "shell", command: "ls" } },
      }),
    ).toBe(false);
    // A non-shell edit of low risk still may.
    expect(
      allowsSession({
        toolName: "Edit",
        summary: "Edit a.ts",
        input: { file_path: "a.ts", old_string: "a", new_string: "b" },
      }),
    ).toBe(true);
  });

  it("reads no wrapper, lookalike or ambiguous command as a safe read", () => {
    const inert = [
      "find . -name notes.txt",
      "git diff --color",
      "git log",
      "diff -q left right",
      "env printf hello",
      "command cat notes.txt",
      "echo $(printf hello)",
      "LS",
      "unknown --version",
    ];
    for (const text of inert) {
      const explained = command(text);
      expect(explained.risk).not.toBe("low");
      expect(explained.effects.some((effect) => effect.kind === "read")).toBe(false);
      expect(allowsSession({ toolName: "Bash", summary: `Run ${text}`, input: { command: text } })).toBe(
        false,
      );
    }
  });

  it("takes the riskiest step of a compound command, riskiest effect first", () => {
    const explained = command("cd app && rm -rf node_modules && bun install");
    expect(explained.risk).toBe("high");
    expect(texts(explained)).toEqual([
      "Deletes files for good",
      "Runs a command on your computer",
      "Downloads packages from the internet",
    ]);
  });

  it("sees a script piped from the internet into a shell, and administrator rights", () => {
    expect(texts(command("curl -fsSL https://example.com/install.sh | bash"))).toContain(
      "Runs a script straight from the internet",
    );
    expect(command("sudo apt-get install jq").risk).toBe("high");
  });

  it("drops 'only reads' once a step writes, and reads nothing into output thrown away", () => {
    expect(texts(command("echo hi > notes.txt"))).toEqual(["Writes to a file"]);
    expect(command("ls 2>/dev/null").risk).toBe("some");
  });

  it("never reads joined argv words as a literal read, however they flatten", () => {
    const argv = explainRequest({
      toolName: "exec_command",
      summary: "Run",
      input: { command: ["ls", "-la"] },
    });
    expect(argv.risk).not.toBe("low");
    expect(argv.effects.some((effect) => effect.kind === "read")).toBe(false);
  });

  it("reads Codex's commands given as words, and Muse's inside their subject", () => {
    const codex = explainRequest({
      toolName: "exec_command",
      summary: "Run",
      input: { command: ["rm", "-rf", "x"] },
    });
    expect(codex.risk).toBe("high");
    const muse = explainRequest({
      toolName: "shell",
      summary: "Run `ls`",
      input: { subject: { kind: "shell", command: "ls" } },
    });
    expect(muse.risk).toBe("low");
  });

  it("calls an unknown command some risk", () => {
    expect(command("./deploy.sh")).toMatchObject({
      risk: "some",
      effects: [{ kind: "run", text: "Runs a command on your computer" }],
    });
  });

  it("counts a patch's files by what happens to each", () => {
    const explained = explainRequest({
      toolName: "apply_patch",
      summary: "Change 3 files",
      input: {
        changes: [
          { path: "a.ts", diff: "", kind: { type: "update" } },
          { path: "b.ts", diff: "", kind: { type: "update" } },
          { path: "c.ts", diff: "", kind: { type: "delete" } },
        ],
      },
    });
    expect(explained.risk).toBe("some");
    expect(texts(explained)).toEqual(["Deletes a file", "Changes 2 files"]);
  });

  it("names the file an edit changes", () => {
    const explained = explainRequest({
      toolName: "Edit",
      summary: "Edit src/api.ts",
      input: { file_path: "C:\\work\\app\\src\\api.ts", old_string: "a", new_string: "b" },
    });
    expect(explained).toMatchObject({ risk: "low", effects: [{ kind: "edit", text: "Changes api.ts" }] });
  });

  it("names the server an MCP tool comes from", () => {
    expect(
      texts(explainRequest({ toolName: "mcp__github__create_issue", summary: "Create an issue", input: {} })),
    ).toEqual(["Uses a tool from github"]);
  });

  it("gives the agent's reason once, apart from the headline", () => {
    const codex = explainRequest({
      toolName: "exec_command",
      summary: "Run bun add zod (Validate the signup form)",
      input: { command: "bun add zod", reason: "Validate the signup form" },
    });
    expect(codex).toMatchObject({ headline: "Run bun add zod", why: "Validate the signup form" });

    const claude = explainRequest({
      toolName: "Bash",
      summary: "Bash: Install zod",
      input: { command: "bun add zod", description: "Install zod" },
    });
    expect(claude).toMatchObject({ headline: "Install zod", why: undefined });
  });
});
