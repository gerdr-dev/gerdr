/**
 * Markdown written as people and agents write it, so reading a file and saving it back doesn't rewrite lines nobody
 * touched (every save of a draft the agent wrote would otherwise be a diff of the whole file). As in the Annulo creator
 * template's mdExtensions, where the same problem came up first: tables are written compact (`| a | b |`) instead of
 * padded to the widest cell, only characters that would really be read as formatting are escaped, and a link that is
 * its own URL goes back bare.
 */
import { Extension, Node } from "@tiptap/react";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";

export type Json = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: Json[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};
export type Helpers = { renderChildren: (nodes: Json | Json[], separator?: string) => string };
export type ParseHelpers = {
  applyMark: (mark: string, content: unknown, attrs: Record<string, unknown>) => unknown;
  parseInline: (tokens: unknown[]) => unknown;
};

/**
 * The document as Markdown. A link that is its own URL goes back bare, as it was typed: the link mark only knows how to
 * wrap ([url](url)), its text never reaches it (marks render as an opening and a closing in tiptap/markdown).
 */
export const toMarkdown = (editor: { getMarkdown: () => string }) => editor.getMarkdown().replace(/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, "$1");

function compactTable(node: Json, h: Helpers) {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) => ({
      text: (cell.content ?? [])
        .map((c) => h.renderChildren(c))
        .join("\n")
        .replace(/[ \t]*\r?\n[ \t]*/g, "<br>")
        .replace(/\s+/g, " ")
        // A | in a cell's text would split the cell, so the row came back with a column too many
        .replace(/(?<!\\)\|/g, "\\|")
        .trim(),
      header: cell.type === "tableHeader",
      align: cell.attrs?.align as string | undefined,
      width: (cell.attrs?.colwidth as number[] | null | undefined)?.[0],
    })),
  );
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (!cols) return "";
  const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const head = rows[0].some((c) => c.header) ? rows[0] : [];
  const body = head.length ? rows.slice(1) : rows;
  const align = Array.from({ length: cols }, (_, i) => rows.find((r) => r[i]?.align)?.[i]?.align);
  const sep = `|${align.map((a) => (a === "left" ? ":---" : a === "right" ? "---:" : a === "center" ? ":---:" : "---")).join("|")}|`;
  const widths = Array.from({ length: cols }, (_, i) => rows.find((r) => r[i]?.width)?.[i]?.width);
  const note = widths.some(Boolean) ? [`<!-- col-widths: ${widths.map((w) => w ?? "auto").join(", ")} -->`] : [];
  return [...note, line(head.map((c) => c.text)), sep, ...body.map((r) => line(r.map((c) => c.text)))].join("\n");
}

/** The line over a table whose columns were dragged to a width (px): `<!-- col-widths: 240, auto, 120 -->`. */
const WIDTHS = /^<!--\s*col-widths:([^\n]*?)-->[ \t]*\n(?=[^\n]*\|)/;

type TableToken = { type: string; raw: string; widths?: (number | null)[] };
type Tokenizer = {
  start: (src: string) => number;
  tokenize: (src: string, tokens: unknown[], helper: { blockTokens: (src: string) => TableToken[] }) => TableToken | undefined;
};
const tokenizer = (Table.config as unknown as { markdownTokenizer: Tokenizer }).markdownTokenizer;
const parseTable = (Table.config as unknown as { parseMarkdown: (token: unknown, h: unknown) => Json }).parseMarkdown;

/**
 * Tables, with column widths. A Markdown table has nowhere to say them, so they go in a comment on the line above: every
 * other reader ignores it, and one an agent drops or leaves with the wrong number of columns only loses widths. (Not the
 * number of dashes in the |---| line, as pandoc reads it: people's and formatters' padded tables would all get widths.)
 */
export const MdTable = Table.extend({
  renderMarkdown: (node: Json, h: Helpers) => compactTable(node, h),
  markdownTokenizer: {
    ...tokenizer,
    start: (src: string) => (WIDTHS.test(src) ? 0 : tokenizer.start(src)),
    tokenize: (src: string, tokens: unknown[], helper: Parameters<Tokenizer["tokenize"]>[2]) => {
      const note = WIDTHS.exec(src);
      if (!note) return tokenizer.tokenize(src, tokens, helper);
      // Only up to the blank line that ends the table, so nothing after it is read twice
      const table = helper.blockTokens(src.slice(note[0].length).split("\n\n", 1)[0])[0];
      if (table?.type !== "table") return undefined;
      const widths = note[1].split(",").map((w) => (parseInt(w, 10) > 0 ? parseInt(w, 10) : null));
      return { ...table, raw: note[0] + table.raw, widths };
    },
  },
  parseMarkdown: (token: TableToken, h: unknown) => {
    const table = parseTable(token, h);
    if (token.widths)
      for (const row of table.content ?? [])
        row.content?.forEach((cell, i) => {
          if (token.widths![i]) cell.attrs = { ...cell.attrs, colwidth: [token.widths![i]] };
        });
    return table;
  },
  // Widths are on the cells alone, not in the stock view's <colgroup>: that never clears a column's old width (undo, back
  // to automatic), nor moves it along with the column
  addNodeView: () => null,
  renderHTML: ({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) => ["table", HTMLAttributes, ["tbody", 0]],
} as never);

/** A cell as wide as its column was dragged. min and max too: the table's automatic layout takes width as a wish. */
export const widthStyle = (px: number) => `width: ${px}px; min-width: ${px}px; max-width: ${px}px`;

function sized<T extends typeof TableCell | typeof TableHeader>(cell: T): T {
  return cell.extend({
    renderHTML({ node, HTMLAttributes }: { node: { attrs: Record<string, unknown> }; HTMLAttributes: Record<string, unknown> }) {
      const px = (node.attrs.colwidth as number[] | null)?.[0];
      const style = [HTMLAttributes.style, px && widthStyle(px)].filter(Boolean).join("; ");
      return [cell.name === "tableHeader" ? "th" : "td", { ...HTMLAttributes, ...(style && { style }) }, 0];
    },
  } as never) as T;
}
export const MdTableCell = sized(TableCell);
export const MdTableHeader = sized(TableHeader);

type CommentToken = { type: string; raw: string; text?: string; tokens?: unknown[] };

/**
 * HTML comments (`<!-- … -->`), kept as written: the stock parser reads them as HTML with nothing in it, so opening a file
 * and saving any edit deleted the notes people and agents leave in it. Shown small and grey rather than hidden, so one
 * isn't deleted along with its neighbours unnoticed.
 */
const comment = (name: string, inline: boolean) => {
  const tag = inline ? "span" : "div";
  return Node.create({
    name,
    group: inline ? "inline" : "block",
    inline,
    atom: true,
    addAttributes: () => ({ text: { default: "", rendered: false } }),
    parseHTML: () => [{ tag: `${tag}[data-md-comment]`, getAttrs: (el: HTMLElement) => ({ text: el.textContent }) }],
    renderHTML: ({ node }: { node: { attrs: { text: string } } }) => [tag, { "data-md-comment": "" }, node.attrs.text],
    renderMarkdown: (node: Json) => String(node.attrs?.text ?? ""),
    parseMarkdown: (token: CommentToken) => ({ type: name, attrs: { text: token.text } }),
    markdownTokenizer: inline
      ? {
          name,
          level: "inline",
          start: (src: string) => src.indexOf("<!--"),
          tokenize: (src: string) => {
            const raw = /^<!--[\s\S]*?-->/.exec(src)?.[0];
            return raw && { type: name, raw, text: raw };
          },
        }
      : {
          name,
          level: "block",
          start: () => -1, // marked already ends a paragraph at a line starting with <!--
          tokenize: (src: string, _tokens: unknown, helper: { inlineTokens: (src: string) => unknown[] }) => {
            const [raw, text, rest] = /^ {0,3}(<!--[\s\S]*?-->)([^\n]*)(?:\n+|$)/.exec(src) ?? [];
            if (!raw) return undefined;
            if (!rest.trim()) return { type: name, raw, text };
            // Text after it on the same line: a paragraph starting with an inline one
            const line = (text + rest).trimEnd();
            return { type: "paragraph", raw, text: line, tokens: helper.inlineTokens(line) };
          },
        },
  } as never);
};
export const MdComment = comment("mdComment", false);
export const MdInlineComment = comment("mdInlineComment", true);

/** Escapes only what would be read as formatting (the stock one backslashes every \ ` * _ [ ] ~ and turns < & into entities). */
function escapeText(text: string) {
  return (
    text
      .replace(/\\(?=[\\`*_[\]~<&])/g, "\\\\")
      .replace(/[`*]/g, "\\$&")
      .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (m) => m.replace("_", "\\_"))
      .replace(/~~/g, "\\~\\~")
      .replace(/\[([^\]]*)\]\(/g, "\\[$1\\](")
      // & before <: the other way round the & of a new &lt; was escaped too, and "<b" came back as "&lt;b"
      .replace(/&(?=#?\w+;)/g, "&amp;")
      .replace(/<(?=[A-Za-z/!?])/g, "&lt;")
  );
}

type MdApi = {
  codeTypes: Set<string>;
  encodeTextForMarkdown: (text: string, node: { marks?: (string | { type: string })[] }, parent?: { type?: string }) => string;
};

export const mdTweaks = Extension.create({
  name: "mdTweaks",
  priority: 1, // after Markdown has set up editor.markdown
  onBeforeCreate() {
    const m = (this.editor as unknown as { markdown?: MdApi }).markdown;
    if (!m) return;
    m.encodeTextForMarkdown = (text, node, parent) => {
      const inCode = (parent?.type && m.codeTypes.has(parent.type)) || (node.marks ?? []).some((x) => m.codeTypes.has(typeof x === "string" ? x : x.type));
      return inCode ? text : escapeText(text);
    };
  },
});
