/**
 * Markdown written as people and agents write it, so reading a file and saving it back doesn't rewrite lines nobody
 * touched (every save of a draft the agent wrote would otherwise be a diff of the whole file). As in the Annulo creator
 * template's mdExtensions, where the same problem came up first: tables are written compact (`| a | b |`) instead of
 * padded to the widest cell, only characters that would really be read as formatting are escaped, and a link that is
 * its own URL goes back bare.
 */
import { Extension } from "@tiptap/react";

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

export function compactTable(node: Json, h: Helpers) {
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
    })),
  );
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (!cols) return "";
  const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const head = rows[0].some((c) => c.header) ? rows[0] : [];
  const body = head.length ? rows.slice(1) : rows;
  const align = Array.from({ length: cols }, (_, i) => rows.find((r) => r[i]?.align)?.[i]?.align);
  const sep = `|${align.map((a) => (a === "left" ? ":---" : a === "right" ? "---:" : a === "center" ? ":---:" : "---")).join("|")}|`;
  return [line(head.map((c) => c.text)), sep, ...body.map((r) => line(r.map((c) => c.text)))].join("\n");
}

/** Escapes only what would be read as formatting (the stock one backslashes every \ ` * _ [ ] ~ and turns < & into entities). */
function escapeText(text: string) {
  return text
    .replace(/\\(?=[\\`*_[\]~<&])/g, "\\\\")
    .replace(/[`*]/g, "\\$&")
    .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (m) => m.replace("_", "\\_"))
    .replace(/~~/g, "\\~\\~")
    .replace(/\[([^\]]*)\]\(/g, "\\[$1\\](")
    .replace(/<(?=[A-Za-z/!?])/g, "&lt;")
    .replace(/&(?=#?\w+;)/g, "&amp;");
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
