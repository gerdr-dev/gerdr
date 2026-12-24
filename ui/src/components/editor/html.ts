/**
 * HTML in a Markdown file, kept as it was written. The stock parser turns HTML into what the editor has a node for and
 * drops the rest: opening a README and saving any edit deleted its comments, <details>, <kbd>, <div align>… So nothing is
 * translated here, every piece of HTML is a node that holds its source and writes it back:
 * - a block (<details>, <div>…, a comment on its own line): its source, editable as text (mdHtml);
 * - a pair of tags inside text (<kbd>K</kbd>): drawn as that element, what is inside editable (mdTag);
 * - any other tag or comment inside text: its source, small and grey (mdRaw); <br> a line break (mdBr);
 * - an <img>, <video> or <audio> on its own: an image / a player, its source kept until it is resized (imageHtml).
 */
import { Node, type AnyExtension } from "@tiptap/react";
import type { Helpers, Json, ParseHelpers } from "./markdown";
import { audioName, audioPlayer } from "./audio";
import { videoPlayer, videoSrc } from "./video";

type Token = { type: string; raw: string; text?: string; html?: string; open?: string; close?: string; tokens?: unknown[] };
type Lexer = { inlineTokens: (src: string) => unknown[] };

const COMMENT = /^<!--[\s\S]*?-->/;
/** One tag as CommonMark reads it (so not <https://…>, nor a < b), or a declaration. */
const TAG = /^<(\/?)([a-z][a-z0-9-]*)(?:\s+[\w:@.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*(\/?)>/i;
const OTHER = /^(?:<\?[\s\S]*?\?>|<![a-z]+\s[^>]*>|<!\[CDATA\[[\s\S]*?\]\]>)/i;
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** Drawn as themselves, without their attributes (a file's style / onclick has no business in Gerdr's page). */
const DRAWN = /^(kbd|sub|sup|u|b|strong|i|em|s|del|ins|mark|small|code|var|samp|q|cite|abbr|dfn)$/i;

/** Where the tag opened at the start of `src` (its source ends at `from`) closes: [start, end] of the closing tag. */
function closing(src: string, name: string, from: number): [number, number] | null {
  const tags = new RegExp(`<(/?)${name}(?=[\\s/>])[^>]*>`, "gi");
  tags.lastIndex = from;
  let depth = 1;
  for (let m = tags.exec(src); m; m = tags.exec(src)) {
    depth += m[1] ? -1 : 1;
    if (!depth) return [m.index, tags.lastIndex];
  }
  return null;
}

function inlineHtml(src: string, lexer: Lexer): Token | undefined {
  const other = COMMENT.exec(src)?.[0] ?? OTHER.exec(src)?.[0];
  if (other) return { type: "mdRaw", raw: other };
  const m = TAG.exec(src);
  if (!m) return undefined;
  const [open, slash, name, self] = m;
  if (/^br$/i.test(name) && !slash) return { type: "mdBr", raw: open };
  const end = slash || self || VOID.test(name) ? null : closing(src, name, open.length);
  if (!end) return { type: "mdRaw", raw: open };
  const inner = src.slice(open.length, end[0]);
  const raw = src.slice(0, end[1]);
  // An image is a block in this editor and can't sit inside text: the whole pair (a linked badge, a <video>) stays one piece
  if (/^(?:video|audio)$/i.test(name) || /<(?:img|video|audio)\b|!\[/i.test(inner)) return { type: "mdRaw", raw };
  return { type: "mdTag", raw, open, close: src.slice(end[0], end[1]), tokens: lexer.inlineTokens(inner) };
}

/** The one <img>, <video> or <audio> a piece of HTML is, or null. */
export function onlyMedia(html: string): Element | null {
  if (!/^\s*(?:<img\b[^>]*>|<(?:video|audio)\b[^>]*\/>|<(video|audio)\b[^>]*>(?:(?!<\/?\1\b)[\s\S])*<\/\1\s*>)\s*$/i.test(html)) return null;
  const el = media(html)[0];
  return el && srcOf(el) ? el : null;
}

/** The images, videos and audio in a piece of HTML, from a document of their own: nothing in it runs or loads. */
const media = (html: string) => Array.from(new DOMParser().parseFromString(html, "text/html").querySelectorAll("img:not(video img, audio img), video, audio"));
const srcOf = (el: Element) => (el.localName === "img" ? (el.getAttribute("src") ?? "") : videoSrc(el));

/** An image read from <img>, written back: as it was, or with its new width once resized. */
export function imageHtml(html: string, width: unknown) {
  const was = onlyMedia(html)?.getAttribute("width") ?? null;
  if (String(width ?? "") === String(was ?? "")) return html;
  const bare = html.replace(/\s+(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi, "");
  return width ? bare.replace(/\s*(\/?)>\s*$/, (_, slash: string) => ` width="${width}"${slash && " /"}>`) : bare;
}

const source = { default: "", rendered: false };

/** The nodes. `url` turns an image's src as written into one the page can load. */
export function htmlNodes(url: (src: string) => string): AnyExtension[] {
  // The images, videos and audio in the source, shown as well: a README's centered logo is a <p align> around an <img>
  const draw = (box: HTMLElement, html: string) =>
    box.replaceChildren(
      ...media(html)
        .filter(srcOf)
        .map((img) => {
          if (img.localName === "video") return videoPlayer(url(srcOf(img)), img, url);
          if (img.localName === "audio") return audioPlayer(url(srcOf(img)), audioName(srcOf(img), img.getAttribute("title")), img);
          const el = document.createElement("img");
          el.src = url(srcOf(img));
          el.alt = img.getAttribute("alt") ?? "";
          // As styles: the editor's own img rule (height: auto) wins over the attributes
          for (const k of ["width", "height"] as const) {
            const v = /^(\d+)(%|px)?$/.exec(img.getAttribute(k) ?? "");
            if (v) el.style[k] = v[1] + (v[2] ?? "px");
          }
          return el;
        }),
    );

  const block = Node.create({
    name: "mdHtml",
    group: "block",
    content: "text*",
    marks: "",
    code: true,
    defining: true,
    parseHTML: () => [{ tag: "div[data-md-html]", preserveWhitespace: "full" }],
    renderHTML: () => ["div", { "data-md-html": "" }, 0],
    addNodeView:
      () =>
      ({ node }: { node: { textContent: string } }) => {
        const dom = document.createElement("div");
        dom.dataset.mdHtml = "";
        const contentDOM = dom.appendChild(document.createElement("div"));
        const shown = document.createElement("div");
        shown.contentEditable = "false";
        let html = node.textContent;
        const update = () => {
          draw(shown, html);
          if (shown.childNodes.length) dom.append(shown);
          else shown.remove();
        };
        update();
        return {
          dom,
          contentDOM,
          update: (next: { type: { name: string }; textContent: string }) => {
            if (next.type.name !== "mdHtml") return false;
            if (next.textContent !== html) {
              html = next.textContent;
              update();
            }
            return true;
          },
          ignoreMutation: (m: { target: globalThis.Node; type: string }) => m.type !== "selection" && !contentDOM.contains(m.target),
        };
      },
    renderMarkdown: (node: Json) => (node.content ?? []).map((c) => c.text ?? "").join(""),
    markdownTokenName: "html",
    parseMarkdown: (token: Token) => {
      const html = token.raw.replace(/\s+$/, "");
      const img = onlyMedia(html);
      if (img) {
        const attr = (k: string) => img.getAttribute(k);
        return { type: "image", attrs: { src: srcOf(img), alt: attr("alt"), title: attr("title"), width: attr("width"), height: attr("height"), html } };
      }
      return html ? { type: "mdHtml", content: [{ type: "text", text: html }] } : null;
    },
    // marked reads the other blocks itself. A comment's block it ends at the end of the line, text after it included;
    // a <video …></video> (or <audio>) on one line it takes for text, and one with a blank line inside it cuts in two
    markdownTokenizer: {
      name: "html",
      level: "block",
      start: () => -1, // marked already ends a paragraph at a line starting with <!--
      tokenize: (src: string, _tokens: unknown, lexer: Lexer) => {
        const player = /^ {0,3}<(video|audio)\b[^>]*>(?:(?!<\/?\1\b)[\s\S])*<\/\1\s*>(?=[ \t]*(?:\n[ \t]*\n|\n?$))[ \t]*\n*/i.exec(src)?.[0];
        if (player) return { type: "html", raw: player, text: player };
        const [raw, text, rest] = /^ {0,3}(<!--[\s\S]*?-->)([^\n]*)(?:\n+|$)/.exec(src) ?? [];
        if (!raw) return undefined;
        if (!rest.trim()) return { type: "html", raw, text };
        const line = (text + rest).trimEnd();
        return { type: "paragraph", raw, text: line, tokens: lexer.inlineTokens(line) };
      },
    },
  } as never);

  const raw = Node.create({
    name: "mdRaw",
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => ({ html: source }),
    parseHTML: () => [{ tag: "span[data-md-raw]", getAttrs: (el: HTMLElement) => ({ html: el.dataset.mdRaw }) }],
    renderHTML: ({ node }: { node: { attrs: { html: string } } }) => ["span", { "data-md-raw": node.attrs.html }, node.attrs.html],
    addNodeView:
      () =>
      ({ node }: { node: { attrs: { html: string } } }) => {
        const dom = document.createElement("span");
        dom.dataset.mdRaw = dom.title = node.attrs.html;
        draw(dom, node.attrs.html);
        if (!dom.childNodes.length) dom.textContent = node.attrs.html;
        return { dom };
      },
    renderMarkdown: (node: Json) => String(node.attrs?.html ?? ""),
    parseMarkdown: (token: Token) => ({ type: "mdRaw", attrs: { html: token.raw } }),
    markdownTokenizer: {
      name: "mdRaw",
      level: "inline",
      start: (src: string) => src.search(/<[a-z/!?]/i),
      tokenize: (src: string, _: unknown, l: Lexer) => inlineHtml(src, l),
    },
  } as never);

  const br = Node.create({
    name: "mdBr",
    group: "inline",
    inline: true,
    atom: true,
    selectable: false,
    addAttributes: () => ({ html: source }),
    // Before the stock <br> (a line break written as two spaces, which can't end a paragraph or follow another)
    parseHTML: () => [{ tag: "br[data-md-br]", priority: 60, getAttrs: (el: HTMLElement) => ({ html: el.dataset.mdBr }) }],
    renderHTML: ({ node }: { node: { attrs: { html: string } } }) => ["br", { "data-md-br": node.attrs.html }],
    renderMarkdown: (node: Json) => String(node.attrs?.html ?? ""),
    parseMarkdown: (token: Token) => ({ type: "mdBr", attrs: { html: token.raw } }),
  } as never);

  const tag = Node.create({
    name: "mdTag",
    group: "inline",
    inline: true,
    content: "inline*",
    addAttributes: () => ({ open: source, close: source }),
    parseHTML: () => [{ tag: "[data-md-open]", priority: 60, getAttrs: (el: HTMLElement) => ({ open: el.dataset.mdOpen, close: el.dataset.mdClose }) }],
    renderHTML: ({ node }: { node: { attrs: { open: string; close: string } } }) => {
      const { open, close } = node.attrs;
      const name = /^<([\w-]+)/.exec(open)?.[1].toLowerCase() ?? "";
      const href = name === "a" ? /\shref\s*=\s*["']?(https?:[^\s"'>]+)/i.exec(open)?.[1] : undefined;
      const el = href ? "a" : DRAWN.test(name) ? name : "span";
      return [el, { "data-md-open": open, "data-md-close": close, title: open, ...(href && { href }) }, 0];
    },
    renderMarkdown: (node: Json, h: Helpers) => `${node.attrs?.open ?? ""}${h.renderChildren(node.content ?? [])}${node.attrs?.close ?? ""}`,
    parseMarkdown: (token: Token, h: ParseHelpers) => ({
      type: "mdTag",
      attrs: { open: token.open, close: token.close },
      content: h.parseInline(token.tokens ?? []),
    }),
  } as never);

  return [block, raw, br, tag];
}
