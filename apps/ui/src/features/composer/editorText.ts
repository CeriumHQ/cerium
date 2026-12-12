import { markdownSpans, type MarkdownKind } from "./editorMarkdown.ts";

// The message box's DOM as one string, and back: its text nodes as they are, a line break for each
// `br` (and before a line Chrome wrapped in a `div`), and one character for each chip. Lets the
// editor reason about lines and offsets while the DOM stays the source of truth.

/** A chip in the editor's text: one character, which reads as a word. */
export const CHIP_CHAR = "￼";

const MENTION = "mention";

interface Piece {
  readonly node: Node;
  readonly start: number;
  /** A text node's text, or the one character an element stands for. */
  readonly kind: "text" | "atom" | "line";
  readonly length: number;
}

export interface EditorText {
  readonly text: string;
  readonly pieces: ReadonlyArray<Piece>;
}

export const isChip = (node: Node): boolean =>
  node instanceof HTMLElement && node.dataset[MENTION] !== undefined;

/** `root`'s content (an element, or a fragment cloned from it) as text. */
export const editorText = (root: Node): EditorText => {
  let text = "";
  const pieces: Array<Piece> = [];
  const walk = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.textContent ?? "";
        pieces.push({ node, start: text.length, kind: "text", length: value.length });
        text += value;
      } else if (node instanceof HTMLElement) {
        if (isChip(node) || node.tagName === "BR") {
          pieces.push({ node, start: text.length, kind: "atom", length: 1 });
          text += isChip(node) ? CHIP_CHAR : "\n";
        } else {
          if ((node.tagName === "DIV" || node.tagName === "P") && text !== "" && !text.endsWith("\n")) {
            pieces.push({ node, start: text.length, kind: "line", length: 1 });
            text += "\n";
          }
          walk(node);
        }
      }
    }
  };
  walk(root);
  return { text, pieces };
};

/** Where `offset` in `root`'s text falls in its DOM. */
export const pointAt = (
  root: HTMLElement,
  model: EditorText,
  offset: number,
): { readonly node: Node; readonly offset: number } => {
  const before = (node: Node) => ({
    node: node.parentNode ?? root,
    offset: node.parentNode ? [...node.parentNode.childNodes].indexOf(node as ChildNode) : 0,
  });
  let after: { readonly node: Node; readonly offset: number } | undefined;
  for (const piece of model.pieces) {
    if (piece.kind === "text") {
      if (offset >= piece.start && offset <= piece.start + piece.length)
        return { node: piece.node, offset: offset - piece.start };
    } else if (offset === piece.start) return before(piece.node);
    else if (offset === piece.start + 1) {
      const { node, offset: index } = before(piece.node);
      after = piece.kind === "line" ? { node: piece.node, offset: 0 } : { node, offset: index + 1 };
    }
  }
  return after ?? { node: root, offset: root.childNodes.length };
};

/** The offset in `root`'s text of a DOM position inside it. */
export const offsetOf = (root: HTMLElement, node: Node, offset: number): number => {
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return editorText(range.cloneContents()).text.length;
};

/** A range over `start` to `end` of `root`'s text. */
export const rangeOf = (root: HTMLElement, model: EditorText, start: number, end = start): Range => {
  const range = document.createRange();
  const from = pointAt(root, model, start);
  const to = end === start ? from : pointAt(root, model, end);
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
};

/** The selection inside `root`, as offsets into its text; undefined while it is elsewhere. */
export const selectionIn = (
  root: HTMLElement,
): { readonly start: number; readonly end: number; readonly collapsed: boolean } | undefined => {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return undefined;
  const start = offsetOf(root, range.startContainer, range.startOffset);
  const end = range.collapsed ? start : offsetOf(root, range.endContainer, range.endOffset);
  return { start, end, collapsed: range.collapsed };
};

/** Puts the selection over `start` to `end` of `root`'s text, as it is now. */
export const select = (root: HTMLElement, start: number, end = start) => {
  const range = rangeOf(root, editorText(root), start, end);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
};

// Markdown styling, drawn with the CSS Custom Highlight API: it styles ranges of text without
// touching the DOM, so typing, the browser's own undo and an IME work as they do in plain text.
// One highlight per kind holds the ranges of every message box on screen.

const registry = (): HighlightRegistry | undefined =>
  typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
    ? CSS.highlights
    : undefined;

/** Later kinds draw over earlier ones where they overlap: code over the emphasis around it. */
const PRIORITY: ReadonlyArray<MarkdownKind> = [
  "quote",
  "heading",
  "list",
  "link",
  "url",
  "em",
  "strong",
  "strike",
  "marker",
  "code",
  "codeblock",
];

const highlightFor = (highlights: HighlightRegistry, kind: MarkdownKind): Highlight => {
  const name = `md-${kind}`;
  const existing = highlights.get(name);
  if (existing) return existing;
  const highlight = new Highlight();
  highlight.priority = PRIORITY.indexOf(kind);
  highlights.set(name, highlight);
  return highlight;
};

export type Decorations = Array<readonly [Highlight, Range]>;

/** Styles `root`'s Markdown, replacing `owned`, the ranges it styled before. */
export const decorate = (root: HTMLElement, owned: Decorations) => {
  const highlights = registry();
  if (!highlights) return;
  undecorate(owned);
  const model = editorText(root);
  const texts = model.pieces.filter((piece) => piece.kind === "text" && piece.length > 0);
  if (texts.length === 0) return;
  for (const span of markdownSpans(model.text)) {
    const highlight = highlightFor(highlights, span.kind);
    // Binary search for the first text piece ending after `span.start`, then scan only overlapping pieces.
    let lo = 0;
    let hi = texts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const piece = texts[mid]!;
      if (piece.start + piece.length <= span.start) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < texts.length; i++) {
      const piece = texts[i]!;
      if (piece.start >= span.end) break;
      const start = Math.max(span.start, piece.start);
      const end = Math.min(span.end, piece.start + piece.length);
      if (start >= end) continue;
      const range = document.createRange();
      range.setStart(piece.node, start - piece.start);
      range.setEnd(piece.node, end - piece.start);
      highlight.add(range);
      owned.push([highlight, range]);
    }
  }
};

export const undecorate = (owned: Decorations) => {
  for (const [highlight, range] of owned) highlight.delete(range);
  owned.length = 0;
};
