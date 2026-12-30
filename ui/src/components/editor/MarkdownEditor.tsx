/**
 * Gerdr's one rich-text editor for Markdown files (tiptap + @tiptap/markdown), saved back as Markdown: the artifacts
 * folder's .md files and panels' pages (@gerdr/core MarkdownEditor; the content panel's notes). One editor so they all
 * behave the same: before, the content panel had its own copy and the folder's lagged behind (no pasted images, no
 * lightbox; the person, 2026-12-15: 「我们是不是有多个富文本编辑器…需要规整一下」).
 *
 * Notion-like to edit:
 * - `/` opens the block menu (headings, lists, to-dos, quote, code, table, image; a host adds its own items);
 * - a handle left of the block under the mouse: ⋮⋮ drags the block, + adds one below, a click opens its menu;
 * - a table has grips on its row and column (menu, drag to move), + strips to add one, column edges to drag (table.tsx);
 * - selecting text shows a small bar (bold, italic, strike, code, link), or a fixed bar on top (`toolbar`);
 * - Markdown shortcuts as you type (# , - , 1. , [] , > , ```), Notion's keys (⌘D, ⌘⇧↑↓, ⌘⌥4–8, ⌘Enter, ⌘K);
 * - pasted images are saved next to the file (.images/<random>.<ext>) and written as a relative link;
 * - a click on an image selects it, a double click opens the lightbox;
 * - a video or audio file (`![](cut.mp4)`, <video>, <audio>) plays in place (video.ts, audio.ts), a link to a local file
 *   opens it in the file viewer.
 *
 * A host brings what is its own (the content panel's [[ page links and page blocks) through props: extensions, menus,
 * blocks, readLink, onPaste, onLinkClick, onContextMenu, keys. Nothing of a panel's lives here.
 *
 * Everything tiptap is imported from @tiptap/react (which re-exports @tiptap/core) and the extension packages, never
 * @tiptap/core directly: each package comes from esm.sh, and a second copy of core under another URL breaks it. A
 * panel that builds extensions for it uses the same version (the host's package.json wins a version conflict).
 */
import { EditorContent, Extension, useEditor, type AnyExtension, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { Markdown } from "@tiptap/markdown";
import Image from "@tiptap/extension-image";
import { TableRow } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import Suggestion, { exitSuggestion } from "@tiptap/suggestion";
import { NodeSelection, PluginKey, type Transaction } from "@tiptap/pm/state";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { openLightbox } from "@gerdr/chat";
import { api, fileRawURL } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { openPath } from "@/lib/actions";
import { EXTERNAL_OR_API, linkedFile, resolveLocalPath } from "@/lib/mdPaths";
import { MdTable, MdTableCell, MdTableHeader, mdTweaks, toMarkdown, type Helpers, type Json, type ParseHelpers } from "./markdown";
import { audioName, audioPlayer, audioView, isAudio } from "./audio";
import { htmlNodes, imageHtml, onlyMedia } from "./html";
import { isVideo, playSelected, videoPlayer, videoView } from "./video";
import {
  BlockHandle,
  blockCommands,
  ImageZoom,
  duplicateBlock,
  match,
  Menu,
  moveBlock,
  SelectionBar,
  toggleLink,
  toggleTodo,
  Toolbar,
  URLBox,
  type AskURL,
  type EditorMenu,
  type EditorMenuItem,
  type MenuState,
} from "./parts";
import { TableControls } from "./table";

export type { EditorMenu, EditorMenuItem };

export type MarkdownEditorApi = { editor: Editor; markdown: () => string; focusStart: () => void };

/** A Markdown link as marked hands it over: `[text](href)`, or a bare URL (raw === text). */
export type MarkdownLink = { href: string; title?: string; text?: string; raw?: string };

export type MarkdownEditorProps = {
  /** The file being edited: relative image links are read from its folder, pasted images saved there (.images/). */
  path: string;
  /** The computer the file is on, when not this one. */
  host?: string;
  /** The Markdown when mounted (remount with a key to load another version). */
  value: string;
  /** The Markdown after an edit. Loading doesn't call it: onReady's markdown() is the loaded, normalized form. */
  onChange: (md: string) => void;
  onReady?: (api: MarkdownEditorApi) => void;
  /** A fixed format bar on top instead of the one over selected text. */
  toolbar?: boolean;
  /** The empty paragraph's hint. */
  placeholder?: string;
  /** The host's own nodes and marks (a page block). */
  extensions?: AnyExtension[];
  /** Items added to the / menu after the built-in blocks. */
  blocks?: EditorMenuItem[];
  /** Menus of the host's own, each opened by typing its char ([[). */
  menus?: EditorMenu[];
  /** A Markdown link read as one of the host's nodes (its JSON), or null to keep it a link. */
  readLink?: (link: MarkdownLink) => Json | null;
  /** Pasted (after images, which the editor saves): true when the host took it. */
  onPaste?: (editor: Editor, event: ClipboardEvent) => boolean;
  /** A link clicked: true when the host took it. Otherwise a web link opens in the browser, a local file in the viewer. */
  onLinkClick?: (href: string, event: MouseEvent) => boolean;
  /** A right click in the text: true when the host showed its own menu (call preventDefault). */
  onContextMenu?: (event: MouseEvent) => boolean;
  /** More keys (tiptap's names: "Mod-Alt-9"), on top of the built-in ones. */
  keys?: Record<string, (editor: Editor) => boolean>;
  className?: string;
};

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);

/** An image's, video's or audio's src as written → a URL the page can load: relative ones are read from the file's folder. */
function imageURL(src: string, dir: string, host?: string) {
  if (!src || EXTERNAL_OR_API.test(src)) return src;
  return fileRawURL(resolveLocalPath(dir, src), false, host);
}

/** An address as it goes in the ( ) of a link or image: one with a space or a lone bracket is only read back in < >. */
function destination(url: string) {
  let depth = 0;
  for (const c of url) if ((depth += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) break;
  return /\s/.test(url) || depth ? `<${url}>` : url;
}

// The bytes stay next to the Markdown, under a dot folder (listings of pages skip it), and the link is relative, so
// the file and its folder move together and any Markdown viewer shows the image.
async function saveImage(dir: string, file: File, host?: string) {
  const ext = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/i.exec(file.type)?.[1]?.replace("+xml", "");
  if (!ext) throw new Error(t("editor.badImage", { type: file.type }));
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, "0")).join("");
  const src = `.images/${id}.${ext}`;
  await api.fsPut(dir + src, file, "none", host);
  return { type: "image", attrs: { src } };
}

async function pasteImages(editor: Editor, dir: string, files: File[], host?: string) {
  // Keep the paste at the original selection if the person moves on while a file is being written.
  let { from, to } = editor.state.selection;
  const track = ({ transaction: tr }: { transaction: Transaction }) => {
    from = tr.mapping.map(from, -1);
    to = tr.mapping.map(to, -1);
  };
  editor.on("transaction", track);
  try {
    const images = await Promise.all(files.map((file) => saveImage(dir, file, host)));
    if (editor.isDestroyed) return;
    const sel = editor.state.selection;
    const here = sel.from === from && sel.to === to;
    editor.commands.insertContentAt({ from, to }, images, { updateSelection: here });
    // At the end tiptap selects the last image. Typing would replace it instead of using the trailing paragraph.
    const after = editor.state.selection;
    if (here && after instanceof NodeSelection && after.node.type.name === "image" && after.$to.nodeAfter?.isTextblock) {
      editor.commands.setTextSelection(after.to + 1);
    }
  } catch (err) {
    toast.error(t("editor.pasteFailed", { error: (err as Error).message }));
  } finally {
    editor.off("transaction", track);
  }
}

/** Right-clicking an image selects it first, as a left click would: Gerdr's menu enables Cut / Copy only on a selection. */
function selectImage(editor: Editor, img: HTMLElement) {
  const view = editor.view;
  // posAtDOM on a leaf node view may land just before or just inside it; take the one whose DOM is this image
  const at = view.posAtDOM(img, 0);
  const pos = [at, at - 1].find((p) => p >= 0 && view.nodeDOM(p) === img);
  if (pos === undefined) return;
  const sel = view.state.selection;
  view.focus();
  if (!(sel instanceof NodeSelection && sel.from === pos)) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  // The menu reads the DOM selection, and ProseMirror's state can already be this image while the DOM's isn't: a file
  // that starts with an image opens with it node-selected and the caret elsewhere. Put the DOM's on it too (the same
  // range ProseMirror writes for a node selection).
  const dom = view.dom.ownerDocument.getSelection();
  if (dom?.isCollapsed) {
    const range = view.dom.ownerDocument.createRange();
    range.selectNode(img);
    dom.removeAllRanges();
    dom.addRange(range);
  }
}

/** A click on an image: the lightbox, paging through the document's images. */
function zoomImage(editor: Editor, img: HTMLImageElement) {
  const imgs = Array.from(editor.view.dom.querySelectorAll("img"));
  const items = imgs.map((el) => {
    const url = new URL(el.currentSrc || el.src, location.href);
    const file = url.origin === location.origin && url.pathname === "/api/fs/raw" ? url.searchParams.get("path") : null;
    return { url: el.currentSrc || el.src, alt: el.alt || undefined, path: file ?? undefined };
  });
  openLightbox(items, imgs.indexOf(img), img);
}

export default function MarkdownEditor(props: MarkdownEditorProps) {
  const { path, host, value, toolbar, className } = props;
  const dir = dirOf(path);
  // Callbacks read through a ref: the extensions are made once per file, the host's functions change every render
  const p = useRef(props);
  p.current = props;

  // The open menu (/ or a host's), driven by the suggestion plugins through refs (they're made once)
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<MenuState | null>(null);
  const show = (m: MenuState | null) => {
    menuRef.current = m;
    setMenu(m);
  };
  // The address box (a link, an image) open, and who waits for its answer
  const [asking, setAsking] = useState<{ placeholder: string; done: (v: string | null) => void } | null>(null);
  const ask: AskURL = (placeholder) =>
    new Promise((resolve) =>
      setAsking({
        placeholder,
        done: (v) => {
          setAsking(null);
          resolve(v);
        },
      }),
    );
  const askRef = useRef(ask);
  askRef.current = ask;

  // The menus' plugin keys, to close them on Esc
  const menuKeys = useRef<PluginKey[]>([]);
  const extensions = useMemo(() => {
    menuKeys.current = [];
    const builtin = blockCommands((ph) => askRef.current(ph));
    const keys = (e: { event: KeyboardEvent }) => {
      const m = menuRef.current;
      if (!m) return false;
      const n = m.items.length;
      if (e.event.key === "ArrowDown") return n ? (show({ ...m, index: (m.index + 1) % n }), true) : true;
      if (e.event.key === "ArrowUp") return n ? (show({ ...m, index: (m.index - 1 + n) % n }), true) : true;
      if (e.event.key === "Enter" || e.event.key === "Tab") {
        const it = m.items[m.index];
        if (!it) return false;
        it.pick();
        return true;
      }
      if (e.event.key === "Escape") return (show(null), true);
      return false;
    };
    type P = { items: EditorMenuItem[]; command: (it: unknown) => void; clientRect?: (() => DOMRect | null) | null };
    const renderer = (title: string, empty: string) => () => {
      const draw = (s: P, fresh: boolean) =>
        show({
          title,
          empty,
          items: s.items.map((it) => ({ ...it, pick: () => s.command(it) })),
          index: fresh ? 0 : Math.min(menuRef.current?.index ?? 0, Math.max(0, s.items.length - 1)),
          rect: s.clientRect?.() ?? null,
        });
      return { onStart: (s: P) => draw(s, true), onUpdate: (s: P) => draw(s, false), onExit: () => show(null), onKeyDown: keys };
    };
    const suggestion = (name: string, m: EditorMenu) =>
      Extension.create({
        name,
        addProseMirrorPlugins() {
          const pluginKey = new PluginKey(name);
          menuKeys.current.push(pluginKey);
          return [
            Suggestion({
              editor: this.editor,
              pluginKey,
              char: m.char,
              allowSpaces: m.allowSpaces,
              allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
              items: ({ query }) => m.items(query),
              command: ({ editor, range, props: it }) => (it as EditorMenuItem).run(editor, range),
              render: renderer(m.title, m.empty) as never,
            }),
          ];
        },
      });
    const slash: EditorMenu = {
      char: "/",
      title: t("editor.blocks"),
      empty: t("editor.noBlock"),
      items: (q) => [...builtin, ...(p.current.blocks ?? [])].filter((c) => match(q, c.label, c.words, c.key)),
    };
    return [
      StarterKit.configure({ link: false }),
      // Not inclusive: typing right after a link writes plain text, not more of the link
      Link.extend({
        inclusive: () => false,
        parseMarkdown: (token: MarkdownLink & { tokens?: unknown[] }, h: ParseHelpers) => {
          const own = p.current.readLink?.(token);
          if (own) return own;
          // A bare URL (GFM autolink) runs on to the next space, so "https://gerdr.dev；Creght 等" took the Chinese after
          // it into the link and saving wrote it back as [https://gerdr.dev；Creght](…): the link ends at the last ASCII
          // character, the rest stays text
          if (token.raw && token.raw === token.text && /^https?:\/\//.test(token.raw)) {
            const url = /^https?:\/\/[!-~]+/.exec(token.raw)![0];
            const rest = token.raw.slice(url.length);
            const link = { type: "text", text: url, marks: [{ type: "link", attrs: { href: url, title: null } }] };
            return (rest ? [link, { type: "text", text: rest }] : [link]) as never;
          }
          return h.applyMark("link", h.parseInline(token.tokens || []), { href: token.href, title: token.title || null });
        },
        renderMarkdown: (node: Json, h: Helpers) => {
          const { href, title } = (node.attrs ?? {}) as Record<string, string | null>;
          return `[${h.renderChildren(node as Json)}](${destination(href ?? "")}${title ? ` "${title}"` : ""})`;
        },
      } as never).configure({
        openOnClick: false,
        autolink: true,
        isAllowedUri: (url, { defaultValidate }) => defaultValidate(url) || /^file:\/\//i.test(url),
      }),
      Markdown.configure({ markedOptions: { gfm: true } }),
      mdTweaks,
      // Shown through Gerdr's file URL; copying a block and saving Markdown both keep the src as written. A resized one
      // (ImageZoom's handle) has a width, which Markdown's ![]() can't say: it is written as <img width>, the form
      // GitHub and most Markdown viewers honour, and read back by html.ts.
      Image.extend({
        addAttributes() {
          // The <img>, <video> or <audio> it was read from, if it was one (html.ts); in the HTML too, so a copied one keeps it
          const html = {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute("data-md-source"),
            renderHTML: (a: { html?: string | null }) => (a.html ? { "data-md-source": a.html } : {}),
          };
          return { ...this.parent?.(), html };
        },
        renderMarkdown: (node: Json) => {
          const { src, alt, title, width, html } = (node.attrs ?? {}) as Record<string, string | number | null>;
          if (html) return imageHtml(String(html), width);
          if (!width) return `![${alt ?? ""}](${destination(String(src ?? ""))}${title ? ` "${title}"` : ""})`;
          const attr = (v: unknown) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
          return `<img src="${attr(src ?? "")}"${alt ? ` alt="${attr(alt)}"` : ""}${title ? ` title="${attr(title)}"` : ""} width="${attr(width)}">`;
        },
        addNodeView:
          () =>
          ({ HTMLAttributes, node }) => {
            const { src, ...attrs } = HTMLAttributes;
            const tag = node.attrs.html ? onlyMedia(node.attrs.html) : null;
            if (tag?.localName === "video" || isVideo(String(src ?? ""))) {
              const url = (s: string) => imageURL(s, dir, host);
              return videoView(videoPlayer(url(String(src ?? "")), tag, url));
            }
            if (tag?.localName === "audio" || isAudio(String(src ?? ""))) {
              const name = audioName(String(src ?? ""), node.attrs.alt || node.attrs.title);
              return audioView(audioPlayer(imageURL(String(src ?? ""), dir, host), name, tag));
            }
            const img = document.createElement("img");
            for (const [key, v] of Object.entries(attrs)) if (v != null) img.setAttribute(key, String(v));
            img.src = imageURL(String(src ?? ""), dir, host);
            return { dom: img };
          },
      }),
      // Before the table: the one registered last reads first, and the line of column widths over a table is a comment too
      ...htmlNodes((src) => imageURL(src, dir, host)),
      MdTable,
      TableRow,
      MdTableHeader,
      MdTableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === "heading"
            ? t("editor.heading", { level: node.attrs.level })
            : node.type.name === "paragraph"
              ? (p.current.placeholder ?? t("editor.placeholder"))
              : "",
      }),
      suggestion("slashMenu", slash),
      ...(p.current.menus ?? []).map((m, i) => suggestion(`hostMenu${i}`, m)),
      // Notion's editor keys, beside what tiptap already has (⌘B/I/U/E, ⌘⇧S, ⌘⌥0–3 text / headings, ⌘⇧7/8/9 lists,
      // Tab / ⇧Tab in lists): the person, 2026-12-14: 「cmd+d 是复制一行…notion 在编辑器还有什么快捷键，常见的都加上」
      Extension.create({
        name: "notionKeys",
        addKeyboardShortcuts() {
          const ed = this.editor as Editor;
          const own = Object.fromEntries(Object.entries(p.current.keys ?? {}).map(([k, f]) => [k, () => f(ed)]));
          return {
            "Mod-d": () => duplicateBlock(ed),
            "Mod-Shift-ArrowUp": () => moveBlock(ed, -1),
            "Mod-Shift-ArrowDown": () => moveBlock(ed, 1),
            "Mod-Alt-4": () => ed.chain().focus().toggleTaskList().run(),
            "Mod-Alt-5": () => ed.chain().focus().toggleBulletList().run(),
            "Mod-Alt-6": () => ed.chain().focus().toggleOrderedList().run(),
            "Mod-Alt-8": () => ed.chain().focus().toggleCodeBlock().run(),
            "Mod-Enter": () => toggleTodo(ed),
            Space: () => playSelected(ed),
            "Mod-k": () => toggleLink(ed, (ph) => askRef.current(ph)),
            ...own,
          };
        },
      }),
      ...(p.current.extensions ?? []),
    ];
    // Made once per file: the host's extensions and menus are read when the editor is made
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir, host]);

  const editorRef = useRef<Editor | null>(null);
  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    shouldRerenderOnTransaction: true, // the bars' active states
    onUpdate: ({ editor }) => p.current.onChange(toMarkdown(editor)),
    editorProps: {
      // The browser makes a copied relative link absolute (n7.md → http://<this host>/n7.md): back to the relative one
      transformPastedHTML: (html) => html.split(`href="${location.origin}/`).join('href="'),
      handlePaste: (_view, event, slice) => {
        const ed = editorRef.current;
        const data = event.clipboardData;
        if (!data || !ed) return false;
        // A copied picture often carries HTML too. Leave rich selections containing actual text to ProseMirror.
        const images = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
        const html = data.getData("text/html");
        if (images.length && !(html && slice.content.textBetween(0, slice.content.size).trim())) {
          void pasteImages(ed, dir, images, host);
          return true;
        }
        return p.current.onPaste?.(ed, event) ?? false;
      },
      handleDOMEvents: {
        contextmenu: (_view, event) => {
          const ed = editorRef.current;
          const el = event.target as HTMLElement | null;
          const target = el?.closest?.<HTMLElement>("[data-md-audio]") ?? el;
          if (
            ed &&
            (target instanceof HTMLImageElement || target instanceof HTMLVideoElement || target?.dataset.mdAudio !== undefined) &&
            ed.view.dom.contains(target)
          ) {
            selectImage(ed, target);
            return false;
          }
          return p.current.onContextMenu?.(event) ?? false;
        },
      },
      // A click on an image selects it (to cut, delete, drag), as everywhere else in the text. A double click, or the
      // ⤢ button on it, opens the lightbox: a click that always opened it left no way to select one (the person,
      // 2026-12-15: 「有时候点击是要选中图片」)
      handleDoubleClick: (view, _pos, event) => {
        const ed = editorRef.current;
        if (!ed || !(event.target instanceof HTMLImageElement) || !view.dom.contains(event.target)) return false;
        zoomImage(ed, event.target);
        return true;
      },
      handleClick: (_view, _pos, event) => {
        // Only a plain left click: a right click (or ⌃-click, the Mac's right click) is for the menu
        if (event.button !== 0 || event.ctrlKey) return false;
        const href = (event.target as HTMLElement | null)?.closest?.("a")?.getAttribute("href");
        if (!href) return false;
        if (p.current.onLinkClick?.(href, event)) return true;
        if (/^https?:\/\//.test(href)) {
          window.open(href, "_blank", "noopener");
          return true;
        }
        // A file: opened as a path in the chat is, ⌥-click beside
        const file = linkedFile(dir, href);
        if (file === null) return false;
        void openPath(file, undefined, { beside: event.altKey, host });
        return true;
      },
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    p.current.onReady?.({ editor, markdown: () => toMarkdown(editor), focusStart: () => editor.chain().focus("start").run() });
  }, [editor]);

  if (!editor) return null;
  return (
    <div className={cn("flex min-h-full flex-col", className)}>
      {toolbar && <Toolbar editor={editor} ask={ask} />}
      {/* Keys Gerdr has a meaning for that are the editor's while typing here (⌘D duplicate, ⌘K link, ⌘E code, ⌘S
          save; core commands.ts data-own-keys). Touch screens don't need a gutter for the hover-only block handle. */}
      <div
        className={cn("relative", toolbar && "mx-auto w-full max-w-[860px] flex-1 py-4 pr-4 pl-14 pointer-coarse:px-3")}
        data-own-keys="meta+s ctrl+s meta+d ctrl+d meta+k ctrl+k meta+e ctrl+e meta+shift+arrowup meta+shift+arrowdown"
      >
        <BlockHandle editor={editor} />
        <TableControls editor={editor} />
        <ImageZoom editor={editor} onZoom={(img) => zoomImage(editor, img)} />
        {/* data-md-dir / -host: what a relative link in it is relative to, for the right-click menu (AppContextMenu) */}
        <EditorContent editor={editor} className="gerdr-editor" data-md-dir={dir} data-md-host={host} />
        {/* The space under the text, as in Notion: a click there writes on a new empty line at the end (the last one
            when it is empty already), instead of only reaching the end of the last line */}
        <div
          className="h-12 cursor-text"
          onMouseDown={(e) => {
            e.preventDefault();
            const last = editor.state.doc.lastChild;
            if (last?.type.name === "paragraph" && !last.content.size) editor.chain().focus("end").run();
            else editor.chain().insertContentAt(editor.state.doc.content.size, { type: "paragraph" }).focus("end").run();
          }}
        />
        {!toolbar && <SelectionBar editor={editor} ask={ask} />}
        {menu && (
          <Menu
            state={menu}
            onHover={(i) => show({ ...menu, index: i })}
            onEscape={() => {
              show(null);
              for (const k of menuKeys.current) if (k.getState(editor.state)?.active) exitSuggestion(editor.view, k);
            }}
          />
        )}
        {asking && <URLBox editor={editor} placeholder={asking.placeholder} done={asking.done} />}
      </div>
    </div>
  );
}
