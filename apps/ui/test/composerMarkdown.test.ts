import { describe, expect, it } from "@effect/vitest";

import {
  insideCodeFence,
  linkOver,
  listBreak,
  markdownSpans,
  outdentLength,
  wrapSelection,
} from "../src/features/composer/editorMarkdown.ts";
import { isLongPaste, lineCount, textKind } from "../src/features/composer/pastedText.ts";

/** Each styled run as `kind:text`, in order. */
const styled = (text: string) =>
  markdownSpans(text)
    .toSorted((a, b) => a.start - b.start || a.end - b.end)
    .map((span) => `${span.kind}:${text.slice(span.start, span.end)}`);

describe("listBreak", () => {
  it("numbers the next item on, keeping the indent and the delimiter", () => {
    expect(listBreak("1. First", "")).toEqual({ kind: "continue", prefix: "2. " });
    expect(listBreak("  9) Ninth", "")).toEqual({ kind: "continue", prefix: "  10) " });
  });

  it("continues bullets and task lists with an open box", () => {
    expect(listBreak("- item", "")).toEqual({ kind: "continue", prefix: "- " });
    expect(listBreak("* [x] done", "")).toEqual({ kind: "continue", prefix: "* [ ] " });
  });

  it("splits an item at the caret into this one and the next", () => {
    expect(listBreak("3. half", " and half")).toEqual({ kind: "continue", prefix: "4. " });
  });

  it("ends the list on an empty item, taking its marker away", () => {
    expect(listBreak("2. ", "")).toEqual({ kind: "end", length: 3 });
    expect(listBreak("  - [ ] ", "")).toEqual({ kind: "end", length: 8 });
  });

  it("leaves lines that aren't items alone", () => {
    expect(listBreak("Just words", "")).toBeUndefined();
    expect(listBreak("-5 degrees", "")).toBeUndefined();
    expect(listBreak("1.5x faster", "")).toBeUndefined();
  });
});

describe("outdentLength", () => {
  it("takes one level of indent", () => {
    expect(outdentLength("    - deep")).toBe(2);
    expect(outdentLength(" - one")).toBe(1);
    expect(outdentLength("\t- tab")).toBe(1);
    expect(outdentLength("- top")).toBe(0);
  });
});

describe("markdownSpans", () => {
  it("styles emphasis, keeping its marks as marks", () => {
    expect(styled("a **bold** and *it* and ~~gone~~")).toEqual([
      "marker:**",
      "strong:bold",
      "marker:**",
      "marker:*",
      "em:it",
      "marker:*",
      "marker:~~",
      "strike:gone",
      "marker:~~",
    ]);
  });

  it("styles inline code and nothing inside it", () => {
    expect(styled("run `a **b** c` now")).toEqual(["marker:`", "code:a **b** c", "marker:`"]);
  });

  it("leaves snake_case and lone stars as they are", () => {
    expect(styled("snake_case_name and 2 * 3 * 4 and foo__bar__baz")).toEqual([]);
  });

  it("styles headings, quotes and list markers", () => {
    expect(styled("# Title\n> quoted\n- item\n12. twelve")).toEqual([
      "marker:#",
      "heading:Title",
      "marker:> ",
      "quote:quoted",
      "list:-",
      "list:12.",
    ]);
  });

  it("styles links, their addresses and bare ones", () => {
    expect(styled("see [the docs](https://x.dev/a) or https://y.dev/b.")).toEqual([
      "marker:[",
      "link:the docs",
      "marker:](",
      "url:https://x.dev/a",
      "marker:)",
      "link:https://y.dev/b",
    ]);
  });

  it("styles a fenced block as code, an unclosed one to the end", () => {
    expect(styled("```ts\nconst **a** = 1\n```\nafter")).toEqual([
      "marker:```ts",
      "codeblock:const **a** = 1",
      "marker:```",
    ]);
    expect(styled("```\nopen")).toEqual(["marker:```", "codeblock:open"]);
  });
});

describe("insideCodeFence", () => {
  it("knows an open fence from a closed one", () => {
    expect(insideCodeFence("```\ncode")).toBe(true);
    expect(insideCodeFence("```\ncode\n```\n")).toBe(false);
    expect(insideCodeFence("text ```")).toBe(false);
    // On the fence's own line: Enter after the opening one starts the block, after the closing one sends.
    expect(insideCodeFence("```ts")).toBe(true);
    expect(insideCodeFence("```\ncode\n```")).toBe(false);
  });
});

describe("wrapSelection", () => {
  it("wraps words in the marker, and lines of code in a fence", () => {
    expect(wrapSelection("word", "*")).toEqual({ text: "*word*", inner: [1, 5] });
    expect(wrapSelection("a\nb\n", "`")).toEqual({ text: "```\na\nb\n```", inner: [4, 7] });
  });
});

describe("linkOver", () => {
  it("links words an address is pasted over", () => {
    expect(linkOver("the docs", " https://x.dev/a\n")).toBe("[the docs](https://x.dev/a)");
  });

  it("pastes as usual otherwise", () => {
    expect(linkOver("the docs", "not a url")).toBeUndefined();
    expect(linkOver("https://old.dev", "https://new.dev")).toBeUndefined();
    expect(linkOver("two\nlines", "https://x.dev")).toBeUndefined();
  });
});

describe("isLongPaste", () => {
  it("attaches past the character or line limit", () => {
    expect(isLongPaste("short")).toBe(false);
    expect(isLongPaste("x".repeat(5_001))).toBe(true);
    expect(isLongPaste("line\n".repeat(101))).toBe(true);
    expect(isLongPaste("line\n".repeat(100))).toBe(false);
    expect(lineCount("a\nb\n")).toBe(2);
  });
});

describe("textKind", () => {
  const extension = (text: string) => textKind(text).extension;

  it("knows data", () => {
    expect(extension('{"a": [1, 2], "b": {"c": true}}')).toBe("json");
    expect(extension('{"a":1}\n{"a":2}\n{"a":3}')).toBe("jsonl");
    expect(extension("name,age,city\nAda,36,London\nAlan,41,Wilmslow")).toBe("csv");
    expect(extension("<?xml version='1.0'?>\n<a/>")).toBe("xml");
  });

  it("knows logs and stack traces", () => {
    expect(
      extension(
        "2026-12-01T10:00:01Z INFO server started\n2026-12-01T10:00:02Z WARN slow query\n2026-12-01T10:00:03Z ERROR boom",
      ),
    ).toBe("log");
    expect(
      extension(
        "TypeError: x is undefined\n    at run (/app/src/index.ts:10:5)\n    at main (/app/src/index.ts:20:3)\n    at node:internal/main:1:1",
      ),
    ).toBe("log");
    expect(
      extension(
        'Traceback (most recent call last):\n  File "a.py", line 3, in <module>\n    boom()\nNameError: boom',
      ),
    ).toBe("log");
  });

  it("knows a diff", () => {
    expect(extension("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b")).toBe("diff");
  });

  it("knows code by its language", () => {
    expect(
      extension(
        'import { a } from "./a.ts";\n\nexport const b = (x: number): number => {\n  return a(x);\n};',
      ),
    ).toBe("ts");
    expect(
      extension(
        'export function App() {\n  return (\n    <div className="app">\n      <Header />\n    </div>\n  );\n}',
      ),
    ).toBe("tsx");
    expect(
      extension(
        "from os import path\n\nclass A:\n    def run(self, x):\n        if x:\n            return self.y",
      ),
    ).toBe("py");
    expect(extension('package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}')).toBe("go");
    expect(extension("use std::io;\n\nfn main() {\n    let mut s = String::new();\n}")).toBe("rs");
    expect(extension("SELECT id, name\nFROM users\nWHERE active = 1\nORDER BY name;")).toBe("sql");
  });

  it("leaves prose as text", () => {
    expect(
      extension(
        "I tried the build again this morning and it still fails.\nThe error mentions a missing import, but the file is there.\nAny idea what changed since Friday?",
      ),
    ).toBe("txt");
  });
});
