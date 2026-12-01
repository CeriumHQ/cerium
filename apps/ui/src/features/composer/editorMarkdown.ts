// The Markdown the message box understands while the user writes: which characters to style (the
// editor draws them through the CSS Custom Highlight API, so its text stays plain), and what a new
// line in a list starts with. Offsets are into the editor's text, where a chip is one character.

/** How a run of the text is drawn; each has a `::highlight(md-<kind>)` rule in app.css. */
export type MarkdownKind =
  | "marker"
  | "strong"
  | "em"
  | "strike"
  | "code"
  | "codeblock"
  | "heading"
  | "quote"
  | "link"
  | "url"
  | "list";

export interface MarkdownSpan {
  readonly start: number;
  readonly end: number;
  readonly kind: MarkdownKind;
}

/** Past this, a draft is left plain: it is a pasted dump rather than something being written. */
export const MAX_STYLED_LENGTH = 40_000;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^( {0,3}#{1,6})([ \t]+)(.*)$/;
const QUOTE = /^( {0,3}(?:>[ \t]?)+)/;
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** A fence closes on a line of only its own character, at least as many as opened it. */
const closes = (fence: string, line: string, run: string | undefined): boolean =>
  run !== undefined && run[0] === fence[0] && run.length >= fence.length && line.trim() === run;

/** The runs to style in `text`, a draft as the editor holds it. */
export const markdownSpans = (text: string): ReadonlyArray<MarkdownSpan> => {
  if (text.length > MAX_STYLED_LENGTH) return [];
  const spans: Array<MarkdownSpan> = [];
  const add = (start: number, end: number, kind: MarkdownKind) => {
    if (end > start) spans.push({ start, end, kind });
  };
  let fence: string | undefined;
  let at = 0;
  for (const line of text.split("\n")) {
    const start = at;
    at += line.length + 1;
    const opening = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (closes(fence, line, opening)) {
        add(start, start + line.length, "marker");
        fence = undefined;
      } else add(start, start + line.length, "codeblock");
      continue;
    }
    if (opening !== undefined) {
      fence = opening;
      add(start, start + line.length, "marker");
      continue;
    }
    if (RULE.test(line)) {
      add(start, start + line.length, "marker");
      continue;
    }
    let content = 0;
    const heading = HEADING.exec(line);
    const quote = QUOTE.exec(line);
    if (heading?.[1] !== undefined && heading[2] !== undefined) {
      add(start, start + heading[1].length, "marker");
      content = heading[1].length + heading[2].length;
      add(start + content, start + line.length, "heading");
    } else if (quote?.[1] !== undefined) {
      add(start, start + quote[1].length, "marker");
      content = quote[1].length;
      add(start + content, start + line.length, "quote");
    }
    const list = LIST.exec(line.slice(content));
    if (list?.[1] !== undefined && list[2] !== undefined && list[3] !== undefined) {
      const marker = start + content + list[1].length;
      add(marker, marker + list[2].length, "list");
      content += list[0].length;
      if (list[4] !== undefined) {
        const box = marker + list[2].length + list[3].length;
        add(box, box + 3, "marker");
      }
    }
    inlineSpans(line.slice(content), start + content, add);
  }
  return spans;
};

const INLINE_CODE = /(`+)(?!`)([^\n]*?[^`\n]|[^`\n])\1(?!`)/g;
const LINK = /(!?\[)([^\]\n]+)(\]\()([^)\s]+)(\))/g;
const BARE_URL = /\bhttps?:\/\/[^\s<>()[\]]+[^\s<>()[\].,;:!?'"]/g;
const STRONG = /(\*\*|__)(?=\S)(.*?\S)\1/g;
const EM_STAR = /(?<![*\w\\])\*(?=[^\s*])([^*]*?[^\s*])\*(?![*\w])/g;
const EM_UNDERSCORE = /(?<![_\w\\])_(?=[^\s_])([^_]*?[^\s_])_(?![_\w])/g;
const STRIKE = /~~(?=\S)(.*?\S)~~/g;

/** Inline styles in one line of text, `offset` being where the line starts. */
const inlineSpans = (
  line: string,
  offset: number,
  add: (start: number, end: number, kind: MarkdownKind) => void,
) => {
  // Code is taken first and blanked out, so nothing inside it reads as emphasis or a link.
  let rest = line;
  const blank = (start: number, end: number, by = "\u0000") => {
    rest = rest.slice(0, start) + by.repeat(end - start) + rest.slice(end);
  };
  for (const match of line.matchAll(INLINE_CODE)) {
    const ticks = match[1]!.length;
    const start = match.index;
    const end = start + match[0].length;
    add(offset + start, offset + start + ticks, "marker");
    add(offset + start + ticks, offset + end - ticks, "code");
    add(offset + end - ticks, offset + end, "marker");
    blank(start, end);
  }
  for (const match of rest.matchAll(LINK)) {
    const [, open = "", label = "", middle = "", url = ""] = match;
    let at = match.index;
    add(offset + at, offset + at + open.length, "marker");
    at += open.length;
    add(offset + at, offset + at + label.length, "link");
    at += label.length;
    add(offset + at, offset + at + middle.length, "marker");
    at += middle.length;
    add(offset + at, offset + at + url.length, "url");
    at += url.length;
    add(offset + at, offset + at + 1, "marker");
    // The label can still be emphasised; the address can't.
    blank(match.index + open.length + label.length, match.index + match[0].length);
  }
  for (const match of rest.matchAll(BARE_URL)) {
    add(offset + match.index, offset + match.index + match[0].length, "link");
    blank(match.index, match.index + match[0].length);
  }
  const wrapped = (pattern: RegExp, marks: number, kind: MarkdownKind) => {
    for (const match of rest.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      // `__` only wraps whole words, as in Markdown; `snake__case__name` stays as it is.
      if (match[1] === "__" && (/\w/.test(line[start - 1] ?? "") || /\w/.test(line[end] ?? ""))) continue;
      add(offset + start, offset + start + marks, "marker");
      add(offset + start + marks, offset + end - marks, kind);
      add(offset + end - marks, offset + end, "marker");
      // The markers are spent; what they wrap can still hold other emphasis.
      blank(start, start + marks, "\u0001");
      blank(end - marks, end, "\u0001");
    }
  };
  wrapped(STRONG, 2, "strong");
  wrapped(STRIKE, 2, "strike");
  wrapped(EM_STAR, 1, "em");
  wrapped(EM_UNDERSCORE, 1, "em");
};

/**
 * Whether `before`, the text before the caret, leaves it inside a fenced code block. The caret's own
 * line counts: Enter right after an opening fence starts the block, and after a closing one, sends.
 */
export const insideCodeFence = (before: string): boolean => {
  let fence: string | undefined;
  for (const line of before.split("\n")) {
    const opening = FENCE.exec(line)?.[1];
    if (opening === undefined) continue;
    if (fence === undefined) fence = opening;
    else if (closes(fence, line, opening)) fence = undefined;
  }
  return fence !== undefined;
};

export interface ListItem {
  /** The spaces or tabs before the marker. */
  readonly indent: string;
  /** `-`, `*`, `+`, or a number with its `.` or `)`. */
  readonly marker: string;
  /** All of the line before its text: indent, marker, space and any task box. */
  readonly prefix: string;
  readonly task: boolean;
}

/** The list item `line` starts, if it starts one. */
export const listItem = (line: string): ListItem | undefined => {
  const match = LIST.exec(line);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { indent: match[1], marker: match[2], prefix: match[0], task: match[4] !== undefined };
};

/** What a new line in a list goes on with. */
export type ListBreak =
  /** The next item's prefix, after the line break. */
  | { readonly kind: "continue"; readonly prefix: string }
  /** The item is empty: its prefix (this many characters before the caret) goes, ending the list. */
  | { readonly kind: "end"; readonly length: number };

/**
 * What breaking the line does, given the line's text before and after the caret: the next item of
 * the list it is in, or the end of the list when the item is still empty. Undefined when the line
 * isn't a list item, or the caret is inside its marker.
 */
export const listBreak = (before: string, after: string): ListBreak | undefined => {
  const item = listItem(before);
  if (item === undefined) return undefined;
  if (before.trim() === item.prefix.trim() && after.trim() === "")
    return { kind: "end", length: before.length };
  const number = /^(\d+)([.)])$/.exec(item.marker);
  const marker = number ? `${Number(number[1]) + 1}${number[2]}` : item.marker;
  return { kind: "continue", prefix: `${item.indent}${marker} ${item.task ? "[ ] " : ""}` };
};

/** One level of a list's indent. */
export const LIST_INDENT = "  ";

/** How many characters Shift Tab takes from the start of `line`: up to one level of its indent. */
export const outdentLength = (line: string): number => {
  if (line.startsWith("\t")) return 1;
  return /^ {0,2}/.exec(line)?.[0].length ?? 0;
};

/** The markers a selection can be wrapped in by typing one of them over it. */
export const WRAPPERS: ReadonlySet<string> = new Set(["`", "*", "_", "~"]);

/**
 * `selected` wrapped in `marker`: a line or more of code goes in a fence of its own. The inner range
 * is where the selection goes back to, so typing the marker again makes `**` of a `*`.
 */
export const wrapSelection = (
  selected: string,
  marker: string,
): { readonly text: string; readonly inner: readonly [number, number] } => {
  if (marker === "`" && selected.includes("\n")) {
    const body = selected.replace(/\n$/, "");
    return { text: `\`\`\`\n${body}\n\`\`\``, inner: [4, 4 + body.length] };
  }
  return { text: `${marker}${selected}${marker}`, inner: [marker.length, marker.length + selected.length] };
};

const URL_ONLY = /^https?:\/\/\S+$/;

/**
 * The Markdown link pasting `pasted` over `selected` makes: undefined unless one address was pasted
 * over words on one line that aren't an address themselves.
 */
export const linkOver = (selected: string, pasted: string): string | undefined => {
  const url = pasted.trim();
  if (
    !URL_ONLY.test(url) ||
    selected.trim() === "" ||
    selected.includes("\n") ||
    URL_ONLY.test(selected.trim())
  )
    return undefined;
  return `[${selected}](${url})`;
};
