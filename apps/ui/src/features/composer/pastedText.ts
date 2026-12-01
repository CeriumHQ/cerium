// A long paste (a log, a stack trace, a file's contents) goes with the message as a file rather than
// filling the box: named for what it looks like, so the agent and the tray know what it holds.

/** A paste with more characters or lines than these is attached instead of written in. */
export const LONG_PASTE_CHARS = 5_000;
export const LONG_PASTE_LINES = 100;

export const lineCount = (text: string): number => text.replace(/\n$/, "").split("\n").length;

/** Whether `text`, pasted, is long enough to attach. */
export const isLongPaste = (text: string): boolean =>
  text.trim() !== "" && (text.length > LONG_PASTE_CHARS || lineCount(text) > LONG_PASTE_LINES);

export interface TextKind {
  /** The file extension, without its dot. */
  readonly extension: string;
  readonly mediaType: string;
  /** What the tray calls it. */
  readonly label: string;
}

const kind = (extension: string, label: string, mediaType = "text/plain"): TextKind => ({
  extension,
  mediaType,
  label,
});

const TEXT = kind("txt", "text");

/** How many of the first lines are looked at; a paste's kind shows well before its end. */
const SAMPLE_LINES = 200;

const parses = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** The share of `lines` that `pattern` matches. */
const share = (lines: ReadonlyArray<string>, pattern: RegExp) =>
  lines.length === 0 ? 0 : lines.filter((line) => pattern.test(line)).length / lines.length;

const TIMESTAMP =
  /^\s*(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\[?\d{2}:\d{2}:\d{2}|\[?[A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}|\d{10,13}\b)/;
const LEVEL = /\b(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|ERR|FATAL|CRITICAL|PANIC)\b/;
const STACK_FRAME =
  /^\s+at .+[(:]\d+|^\s+File ".+", line \d+|^Traceback \(most recent call last\)|^\s+at [\w$.<>]+\(/;

/** Signals of each language: the language wins with the most lines that show one of its own. */
const LANGUAGES: ReadonlyArray<{ readonly kind: TextKind; readonly signals: ReadonlyArray<RegExp> }> = [
  {
    kind: kind("tsx", "TSX"),
    signals: [/^\s*return \(\s*$/, /^\s*<[A-Z][\w.]*[\s>/]/, /\bclassName=/, /^\s*<\/[A-Za-z][\w.]*>\s*$/],
  },
  {
    kind: kind("ts", "TypeScript"),
    signals: [
      /^\s*import .+ from ["'][^"']+["'];?$/,
      /^\s*import type /,
      /^\s*export (?:default |declare )?(?:async )?(?:const|let|function|class|interface|type|enum)\b/,
      /^\s*(?:interface|type) [A-Z]\w*(?:<[^>]*>)? (?:=|\{)/,
      /\b(?:const|let) \w+(?:: [\w<>[\], |]+)? = /,
      /\): (?:Promise<|void|string|number|boolean|[A-Z]\w*)\b.* \{$/,
      /=> \{$/,
    ],
  },
  {
    kind: kind("py", "Python"),
    signals: [
      /^\s*def \w+\(.*\)(?: -> .+)?:\s*$/,
      /^\s*class \w+(?:\(.*\))?:\s*$/,
      /^\s*from [\w.]+ import /,
      /^import \w+(?:\.\w+)*(?: as \w+)?$/,
      /^\s*(?:if|elif|for|while|with|try|except.*|else|finally) ?.*:\s*$/,
      /\bself\./,
      /^\s*@\w+/,
    ],
  },
  {
    kind: kind("rs", "Rust"),
    signals: [
      /^\s*(?:pub(?:\(crate\))? )?fn \w+/,
      /\blet mut\b/,
      /^\s*use [\w:]+(?:::\{.*\})?;$/,
      /^\s*impl\b/,
      /^\s*#\[derive/,
      /&'?\w*\s*(?:mut )?self/,
    ],
  },
  {
    kind: kind("go", "Go"),
    signals: [
      /^package \w+$/,
      /^\s*func (?:\(.+\) )?\w+\(/,
      /:= /,
      /^\s*import \($/,
      /\bfmt\.\w+\(/,
      /^\s*if err != nil \{$/,
    ],
  },
  {
    kind: kind("java", "Java"),
    signals: [
      /^\s*(?:public|private|protected)(?: static)?(?: final)? [\w<>[\]]+ \w+\(/,
      /^\s*(?:public )?class \w+/,
      /^import java\./,
      /System\.out\.print/,
      /^\s*@Override$/,
    ],
  },
  {
    kind: kind("cpp", "C++"),
    signals: [
      /^#include [<"]/,
      /\bstd::/,
      /^\s*(?:int|void|char|bool|auto) \w+\(.*\)\s*\{?$/,
      /^\s*#define /,
      /->\w+/,
    ],
  },
  {
    kind: kind("sh", "Shell"),
    signals: [
      /^#!.*\b(?:ba|z)?sh\b/,
      /^\s*\$ \S/,
      /^\s*(?:export \w+=|echo |cd |sudo |npm |bun |git |curl |brew )/,
      /^\s*fi$|^\s*done$|; then$/,
    ],
  },
  {
    kind: kind("sql", "SQL", "application/sql"),
    signals: [
      /^\s*(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE (?:TABLE|INDEX|VIEW)|ALTER TABLE|WITH)\b/i,
      /^\s*(?:FROM|WHERE|JOIN|LEFT JOIN|GROUP BY|ORDER BY)\b/i,
    ],
  },
  {
    kind: kind("css", "CSS", "text/css"),
    signals: [/^\s*[.#@:]?[\w-][\w\s.#:>,()[\]="'-]*\{\s*$/, /^\s*[\w-]+: [^;]+;\s*$/],
  },
  {
    kind: kind("yaml", "YAML", "application/yaml"),
    signals: [/^\s*[\w-]+:(?: [^{};]*)?$/, /^\s*- [\w-]+:/, /^---$/],
  },
  {
    kind: kind("md", "Markdown", "text/markdown"),
    signals: [/^#{1,6} \S/, /^\s*[-*] \S/, /^\s*\d+\. \S/, /^```/, /\[[^\]]+\]\([^)]+\)/, /\*\*\S.*\S\*\*/],
  },
];

/** What `text` looks like: data, a log, a language, or plain text. */
export const textKind = (text: string): TextKind => {
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed) && parses(trimmed)) return kind("json", "JSON", "application/json");
  const lines = trimmed
    .split("\n")
    .slice(0, SAMPLE_LINES)
    .filter((line) => line.trim() !== "");
  if (lines.length > 1 && lines.every((line) => /^\s*[[{]/.test(line) && parses(line)))
    return kind("jsonl", "JSON Lines", "application/jsonl");
  if (
    /^(?:diff --git |--- \S|Index: |From [0-9a-f]{40} )/.test(trimmed) &&
    share(lines, /^(?:@@ |[+-])/) > 0.3
  )
    return kind("diff", "diff", "text/x-diff");
  if (/^<\?xml\b/.test(trimmed)) return kind("xml", "XML", "application/xml");
  if (/^<!doctype html|^<html[\s>]/i.test(trimmed)) return kind("html", "HTML", "text/html");

  // Logs: lines that start with a time or name a level, and stack traces.
  if (share(lines, TIMESTAMP) > 0.4 || share(lines, LEVEL) > 0.4 || share(lines, STACK_FRAME) > 0.3)
    return kind("log", "log");

  // A table: the same number of commas (or tabs) on every line, at least one per line.
  for (const [separator, extension, label, mediaType] of [
    ["\t", "tsv", "TSV", "text/tab-separated-values"],
    [",", "csv", "CSV", "text/csv"],
  ] as const) {
    const counts = lines.slice(0, 50).map((line) => line.split(separator).length - 1);
    if (lines.length > 2 && counts[0]! > 0 && counts.every((count) => count === counts[0]))
      return kind(extension, label, mediaType);
  }

  /** The share of lines showing any of `signals`. */
  const showing = (signals: ReadonlyArray<RegExp>) =>
    lines.filter((line) => signals.some((signal) => signal.test(line))).length / lines.length;
  let best: { readonly kind: TextKind; readonly score: number } | undefined;
  for (const language of LANGUAGES) {
    const score = showing(language.signals);
    if (score > (best?.score ?? 0)) best = { kind: language.kind, score };
  }
  // A few telling lines make it code; prose that mentions a keyword or two stays text.
  if (best === undefined || best.score < 0.12) return TEXT;
  // TSX is TypeScript with markup in it.
  const [tsx, ts] = LANGUAGES;
  if (tsx && ts && (best.kind === tsx.kind || best.kind === ts.kind))
    return showing(tsx.signals) > 0.08 ? tsx.kind : ts.kind;
  return best.kind;
};

/** The file a long paste is attached as. */
export const pastedFile = (text: string): File => {
  const { extension, mediaType } = textKind(text);
  return new File([text], `pasted.${extension}`, { type: mediaType });
};
