import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fake = vi.hoisted(() => ({
  browserClosed: 0,
  closeRejects: false,
  document: undefined as string | undefined,
  navigateRejects: false,
  temporaryFolder: undefined as string | undefined,
}));

vi.mock("@cerium/browser", () => ({
  findBrowser: () => "/offline/browser",
  launchBrowser: async () => ({
    origin: "http://offline.browser",
    close: async () => {
      fake.browserClosed++;
      if (fake.closeRejects) throw new Error("close refused");
    },
  }),
  pickPage: async () => ({
    id: "page",
    url: "about:blank",
    title: "",
    webSocketDebuggerUrl: "ws://offline.browser/page",
  }),
  Page: {
    open: async () => ({
      cdp: {
        on: () => () => undefined,
        send: async () => ({}),
      },
      viewport: async () => undefined,
      navigate: async (url: string) => {
        const file = fileURLToPath(url);
        fake.document = readFileSync(file, "utf8");
        fake.temporaryFolder = dirname(file);
        if (fake.navigateRejects) throw new Error("navigation refused");
      },
      settle: async () => undefined,
      evaluate: async () => 10,
      screenshot: async () => new Uint8Array([1]),
      drainConsole: () => [],
      close: () => undefined,
    }),
  },
}));

import { previewArtifact } from "../src/preview.ts";

const reset = () => {
  fake.browserClosed = 0;
  fake.closeRejects = false;
  fake.document = undefined;
  fake.navigateRejects = false;
  fake.temporaryFolder = undefined;
};

describe("previewArtifact offline fixtures", () => {
  it("embeds a data file inside the thread folder when both are named through benign aliases", async () => {
    reset();
    const root = mkdtempSync(join(tmpdir(), "cerium-preview-fixture-"));
    try {
      const actual = join(root, "actual");
      const alias = join(root, "alias");
      mkdirSync(actual);
      symlinkSync(actual, alias, process.platform === "win32" ? "junction" : "dir");
      const data = join(alias, "fixture.csv");
      writeFileSync(join(actual, "fixture.csv"), "a,b\n1,2\n");

      const preview = await previewArtifact({
        html: `<script>fetch(${JSON.stringify(data)})</script>`,
        width: 320,
        mode: "dark",
        folder: realpathSync(actual),
      });

      const embedded = `data:text/csv;charset=utf-8;base64,${Buffer.from("a,b\n1,2\n").toString("base64")}`;
      assert.include(fake.document, embedded);
      assert.notInclude(fake.document, data);
      assert.isFalse(preview.console.some((entry) => entry.text.includes("Couldn't embed")));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes its temporary folder when navigation fails and closing the browser rejects", async () => {
    reset();
    fake.navigateRejects = true;
    fake.closeRejects = true;

    let thrown: unknown;
    try {
      await previewArtifact({ html: "<p>fixture</p>", width: 320, mode: "dark" });
    } catch (error) {
      thrown = error;
    }

    assert.instanceOf(thrown, Error);
    assert.strictEqual(fake.browserClosed, 1);
    assert.isString(fake.temporaryFolder);
    assert.isFalse(existsSync(fake.temporaryFolder!));
  });

  it("lets navigation failure reach the caller", async () => {
    reset();
    fake.navigateRejects = true;

    let thrown: unknown;
    try {
      await previewArtifact({ html: "<p>fixture</p>", width: 320, mode: "dark" });
    } catch (error) {
      thrown = error;
    }

    assert.instanceOf(thrown, Error);
    assert.match((thrown as Error).message, /navigation refused/);
    assert.isFalse(existsSync(fake.temporaryFolder!));
  });
});
