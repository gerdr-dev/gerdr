import type { Editor } from "@tiptap/react";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import {
  Bold,
  Code,
  Copy,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Link2,
  Maximize2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  SquareCode,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Type,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { selectedBox } from "./table";

export type Range = { from: number; to: number };

/** An item of the / menu or of a host's own menu ([[ in the content panel): picked, it runs on the typed range. */
export type EditorMenuItem = { key: string; label: string; hint?: string; icon?: ReactNode; words?: string; run: (editor: Editor, range: Range) => void };

/** A menu opened by typing `char` (the content panel's [[ for a page link): its items for what was typed after it. */
export type EditorMenu = { char: string; title: string; empty: string; allowSpaces?: boolean; items: (query: string) => EditorMenuItem[] };

export type MenuState = { title: string; empty: string; items: (EditorMenuItem & { pick: () => void })[]; index: number; rect: DOMRect | null };

/** Asks for an address (a link's, an image's) in a box under the selection: the text, or null. */
export type AskURL = (placeholder: string) => Promise<string | null>;

const ic = "size-4";

export const match = (q: string, ...hay: (string | undefined)[]) => {
  const s = q.trim().toLowerCase();
  return !s || hay.some((h) => h?.toLowerCase().includes(s));
};

/** The built-in / menu: the blocks Markdown has. */
export function blockCommands(ask: AskURL): EditorMenuItem[] {
  const c = (e: Editor, r: Range) => e.chain().focus().deleteRange(r);
  return [
    { key: "p", label: t("editor.text"), icon: <Type className={ic} />, words: "text paragraph zhengwen wenben", run: (e, r) => c(e, r).setParagraph().run() },
    {
      key: "h1",
      label: t("editor.h1"),
      hint: "#",
      icon: <Heading1 className={ic} />,
      words: "h1 heading title biaoti",
      run: (e, r) => c(e, r).setHeading({ level: 1 }).run(),
    },
    {
      key: "h2",
      label: t("editor.h2"),
      hint: "##",
      icon: <Heading2 className={ic} />,
      words: "h2 heading biaoti",
      run: (e, r) => c(e, r).setHeading({ level: 2 }).run(),
    },
    {
      key: "h3",
      label: t("editor.h3"),
      hint: "###",
      icon: <Heading3 className={ic} />,
      words: "h3 heading biaoti",
      run: (e, r) => c(e, r).setHeading({ level: 3 }).run(),
    },
    {
      key: "ul",
      label: t("editor.bullet"),
      hint: "-",
      icon: <List className={ic} />,
      words: "bullet list ul liebiao",
      run: (e, r) => c(e, r).toggleBulletList().run(),
    },
    {
      key: "ol",
      label: t("editor.ordered"),
      hint: "1.",
      icon: <ListOrdered className={ic} />,
      words: "number ordered list ol liebiao",
      run: (e, r) => c(e, r).toggleOrderedList().run(),
    },
    {
      key: "todo",
      label: t("editor.task"),
      hint: "[]",
      icon: <ListChecks className={ic} />,
      words: "todo task check daiban",
      run: (e, r) => c(e, r).toggleTaskList().run(),
    },
    {
      key: "quote",
      label: t("editor.quote"),
      hint: ">",
      icon: <Quote className={ic} />,
      words: "quote blockquote yinyong",
      run: (e, r) => c(e, r).toggleBlockquote().run(),
    },
    {
      key: "code",
      label: t("editor.codeBlock"),
      hint: "```",
      icon: <SquareCode className={ic} />,
      words: "code block daima",
      run: (e, r) => c(e, r).toggleCodeBlock().run(),
    },
    {
      key: "hr",
      label: t("editor.hr"),
      hint: "---",
      icon: <Minus className={ic} />,
      words: "divider hr line fengexian",
      run: (e, r) => c(e, r).setHorizontalRule().run(),
    },
    {
      key: "table",
      label: t("editor.table"),
      icon: <TableIcon className={ic} />,
      words: "table biaoge",
      run: (e, r) => c(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    {
      key: "image",
      label: t("editor.image"),
      hint: t("editor.imageHint"),
      icon: <ImageIcon className={ic} />,
      words: "image picture tupian",
      run: (e, r) => {
        c(e, r).run();
        void ask(t("editor.imageUrl")).then((src) => src && e.chain().focus().setImage({ src }).run());
      },
    },
  ];
}

// ---- Notion's keys ----

/** The block the selection is in: a list item when in a list (so ⌘D / ⌘⇧↑ act on the item), else the top-level block. */
function blockOfSel(state: EditorState): { pos: number; size: number; node: import("@tiptap/pm/model").Node } | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection) return { pos: sel.from, size: sel.node.nodeSize, node: sel.node };
  const $f = sel.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (n.type.name === "listItem" || n.type.name === "taskItem") return { pos: $f.before(d), size: n.nodeSize, node: n };
  }
  if ($f.depth < 1) return null;
  const n = $f.node(1);
  return { pos: $f.before(1), size: n.nodeSize, node: n };
}

/** ⌘D: the block copied right below it, the cursor moving along into the copy. */
export function duplicateBlock(editor: Editor) {
  const { state, view } = editor;
  const b = blockOfSel(state);
  if (!b) return false;
  const tr = state.tr.insert(b.pos + b.size, b.node.copy(b.node.content));
  const sel = state.selection;
  tr.setSelection(
    sel instanceof NodeSelection ? NodeSelection.create(tr.doc, b.pos + b.size) : TextSelection.create(tr.doc, sel.from + b.size, sel.to + b.size),
  );
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** ⌘⇧↑ / ⌘⇧↓: the block swaps places with the one above / below it (among its siblings). */
export function moveBlock(editor: Editor, dir: -1 | 1) {
  const { state, view } = editor;
  const b = blockOfSel(state);
  if (!b) return false;
  const $p = state.doc.resolve(b.pos);
  const sib = $p.parent.maybeChild($p.index() + dir);
  if (!sib) return true;
  const shift = dir < 0 ? -sib.nodeSize : sib.nodeSize;
  const tr = state.tr.delete(b.pos, b.pos + b.size);
  tr.insert(dir < 0 ? b.pos - sib.nodeSize : b.pos + sib.nodeSize, b.node);
  const sel = state.selection;
  tr.setSelection(sel instanceof NodeSelection ? NodeSelection.create(tr.doc, b.pos + shift) : TextSelection.create(tr.doc, sel.from + shift, sel.to + shift));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** ⌘Enter in a to-do: tick / untick it. */
export function toggleTodo(editor: Editor) {
  const { state, view } = editor;
  const $f = state.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (n.type.name === "taskItem") {
      view.dispatch(state.tr.setNodeMarkup($f.before(d), undefined, { ...n.attrs, checked: !n.attrs.checked }));
      return true;
    }
  }
  return false;
}

/** ⌘K and the bars' link button: a link on the selected text, or off on a link. */
export function toggleLink(editor: Editor, ask: AskURL) {
  const c = () => editor.chain().focus().extendMarkRange("link");
  if (editor.isActive("link")) return c().unsetLink().run();
  if (editor.state.selection.empty) return false;
  void ask(t("editor.linkUrl")).then((href) => href && c().setLink({ href }).run());
  return true;
}

/**
 * Runs `f` with the editor's DOM once its view exists, and its cleanup on unmount. tiptap 3 makes the view when
 * EditorContent mounts it, which can be after a sibling's effect runs (the editor is lazy-loaded): editor.view then
 * throws, and the whole page went to the error screen.
 */
function withView(editor: Editor, f: (dom: HTMLElement) => () => void) {
  let undo: (() => void) | undefined;
  const attach = () => void (undo ??= f(editor.view.dom));
  let ready = false;
  try {
    ready = !!editor.view.dom; // tiptap's placeholder view throws until then
  } catch {
    // not mounted yet
  }
  if (ready) attach();
  else editor.on("mount", attach);
  return () => {
    editor.off("mount", attach);
    undo?.();
  };
}

/** A rectangle Radix's popper can hang a popover from (a caret, a selection): its virtualRef. */
const virtualAt = (rect: () => DOMRect | null) => ({ current: { getBoundingClientRect: () => rect() ?? new DOMRect() } });

/** The selection's rectangle on screen, or null. */
function selectionRect(editor: Editor, from: number, to: number) {
  try {
    const a = editor.view.coordsAtPos(from);
    const b = editor.view.coordsAtPos(to);
    const top = Math.min(a.top, b.top);
    const left = Math.min(a.left, b.left);
    return new DOMRect(left, top, Math.max(a.left, b.left) - left || 1, Math.max(a.bottom, b.bottom) - top);
  } catch {
    return null;
  }
}

/**
 * The / menu and a host's own menus under the caret, in Gerdr's popover (its look and opening animation; it flips above
 * the caret near the window's bottom). The typing stays in the editor: the suggestion plugin moves and picks (↑↓
 * Enter), closes it (Esc, the caret leaving), and an item's pick runs its command (which removes the typed /query).
 */
export function Menu({ state, onHover, onEscape }: { state: MenuState; onHover: (i: number) => void; onEscape: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const rect = useRef(state.rect);
  rect.current = state.rect;
  const anchor = useMemo(() => virtualAt(() => rect.current ?? null), []);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(`[data-i="${state.index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [state.index]);
  return (
    <Popover open>
      <PopoverAnchor virtualRef={anchor as never} />
      <PopoverContent
        ref={box}
        side="bottom"
        align="start"
        sideOffset={6}
        updatePositionStrategy="always"
        className="max-h-80 w-64 overflow-y-auto p-1"
        // The popover takes Esc first (and marks it handled, so the editor's suggestion plugin never sees it): the menu
        // stayed open. Close it from here
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          onEscape();
        }}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
      >
        <div className="px-2 pt-1 pb-1 text-[11px] text-muted-foreground">{state.title}</div>
        {!state.items.length && <div className="px-2 py-1.5 text-[12px] text-muted-foreground">{state.empty}</div>}
        {state.items.map((it, i) => (
          <button
            key={it.key}
            data-i={i}
            type="button"
            onMouseEnter={() => onHover(i)}
            onClick={it.pick}
            className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px]", i === state.index && "bg-accent")}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-sm border bg-background text-muted-foreground">{it.icon}</span>
            <span className="min-w-0 flex-1 truncate">{it.label}</span>
            {it.hint && <span className="shrink-0 text-[11px] text-muted-foreground">{it.hint}</span>}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** The address box (a link's, an image's) under the selection: Enter takes it, Esc or a click away drops it. */
export function URLBox({ editor, placeholder, done }: { editor: Editor; placeholder: string; done: (v: string | null) => void }) {
  const [value, setValue] = useState("");
  const { from, to } = editor.state.selection;
  const anchor = useMemo(() => virtualAt(() => selectionRect(editor, from, to)), [editor, from, to]);
  return (
    <Popover open onOpenChange={(o) => !o && done(null)}>
      <PopoverAnchor virtualRef={anchor as never} />
      <PopoverContent side="bottom" align="start" sideOffset={6} className="w-80 p-1.5" onCloseAutoFocus={(e) => e.preventDefault()}>
        <input
          autoFocus
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              done(value.trim() || null);
            }
          }}
          className="w-full rounded-md border bg-background px-2 py-1 text-[13px] outline-none focus:border-ring"
        />
      </PopoverContent>
    </Popover>
  );
}

// ---- the block handle ----

/** The top-level block at height y (client coordinates), or null. */
function blockAt(editor: Editor, y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const el of Array.from(editor.view.dom.children) as HTMLElement[]) {
    const r = el.getBoundingClientRect();
    if (y >= r.top - 4 && y <= r.bottom + 4) return el;
    if (r.top > y) break;
    best = el;
  }
  return best && y - best.getBoundingClientRect().bottom < 12 ? best : null;
}

/** The position before top-level block element `el`. */
function blockPos(editor: Editor, el: HTMLElement): number | null {
  try {
    const p = editor.view.posAtDOM(el, 0);
    const $p = editor.state.doc.resolve(p);
    return $p.depth === 0 ? p : $p.before(1);
  } catch {
    return null;
  }
}

/**
 * Left of the block under the mouse: + adds a block below (with / typed, the menu open), ⋮⋮ drags it, a click on ⋮⋮
 * opens its menu. Drawn in the editor's left margin (52px of it): the editor's box must leave that much room.
 */
export function BlockHandle({ editor }: { editor: Editor }) {
  const [hover, setHover] = useState<{ el: HTMLElement; top: number } | null>(null);
  // Where the text starts inside the box this is placed in: 0 when the host's box is the text's (the content panel),
  // 56px under MarkdownEditor's `toolbar` (its pl-14 gutter, the room for this handle). Placed from the box's edge, the
  // handle sat 52px left of the gutter, outside the pane, and never showed in the task folder (user report).
  const [inset, setInset] = useState(0);
  const [menuAt, setMenuAt] = useState<{ pos: number; top: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = wrap.current?.parentElement;
    if (!host) return;
    const move = (e: MouseEvent) => {
      if (menuAt || e.buttons) return;
      const el = blockAt(editor, e.clientY);
      if (!el) return setHover(null);
      const hr = host.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      setInset(editor.view.dom.getBoundingClientRect().left - hr.left);
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
      setHover({ el, top: r.top - hr.top + Math.max(0, (Math.min(lh, r.height) - 24) / 2) });
    };
    const leave = () => !menuAt && setHover(null);
    host.addEventListener("mousemove", move);
    host.addEventListener("mouseleave", leave);
    return () => {
      host.removeEventListener("mousemove", move);
      host.removeEventListener("mouseleave", leave);
    };
  }, [editor, menuAt]);

  const add = () => {
    if (!hover) return;
    const pos = blockPos(editor, hover.el);
    if (pos == null) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const at = pos + node.nodeSize;
    // An empty paragraph: type / in it. Otherwise a new paragraph below with / in it, opening the menu
    if (node.type.name === "paragraph" && !node.textContent)
      editor
        .chain()
        .focus()
        .setTextSelection(pos + 1)
        .insertContent("/")
        .run();
    else
      editor
        .chain()
        .focus()
        .insertContentAt(at, { type: "paragraph" })
        .setTextSelection(at + 1)
        .insertContent("/")
        .run();
  };

  // A block dragged by its handle is dropped by us, anywhere in the editor's box: between the blocks nearest the
  // pointer's height, the pointer over the margin on the left or the space under the last block included (the text's
  // own drop only took the pointer over the text: the person, 2026-12-14 录屏, 拖到最后、鼠标在左侧也要能放)
  const dragging = useRef<number | null>(null);
  const [line, setLine] = useState<number | null>(null);
  useEffect(() => {
    const host = wrap.current?.parentElement;
    if (!host) return;
    const slot = (y: number) => {
      const kids = Array.from(editor.view.dom.children) as HTMLElement[];
      const hr = host.getBoundingClientRect();
      for (let i = 0; i < kids.length; i++) {
        const r = kids[i].getBoundingClientRect();
        if (y < r.top + r.height / 2) return { i, top: r.top - hr.top - 2 };
      }
      const last = kids[kids.length - 1];
      return { i: kids.length, top: last ? last.getBoundingClientRect().bottom - hr.top + 1 : 0 };
    };
    const over = (e: DragEvent) => {
      if (dragging.current == null) return;
      e.preventDefault();
      e.stopPropagation(); // not the text's drop cursor too
      setLine(slot(e.clientY).top);
    };
    const drop = (e: DragEvent) => {
      const from = dragging.current;
      if (from == null) return;
      e.preventDefault();
      e.stopPropagation(); // the text doesn't drop it a second time
      dragging.current = null;
      setLine(null);
      const { state, view } = editor;
      const node = state.doc.nodeAt(from);
      if (!node) return;
      const { i } = slot(e.clientY);
      const kids = Array.from(view.dom.children) as HTMLElement[];
      const at = i < kids.length ? blockPos(editor, kids[i]) : state.doc.content.size;
      (view as unknown as { dragging: unknown }).dragging = null;
      if (at == null || (at >= from && at <= from + node.nodeSize)) return;
      const tr = state.tr.delete(from, from + node.nodeSize);
      const to = at > from ? at - node.nodeSize : at;
      tr.insert(to, node);
      tr.setSelection(NodeSelection.create(tr.doc, to));
      view.dispatch(tr.scrollIntoView());
      view.focus();
    };
    const end = () => ((dragging.current = null), setLine(null));
    host.addEventListener("dragover", over, true);
    host.addEventListener("drop", drop, true);
    window.addEventListener("dragend", end);
    return () => {
      host.removeEventListener("dragover", over, true);
      host.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", end);
    };
  }, [editor]);

  const dragStart = (e: React.DragEvent) => {
    if (!hover) return;
    const pos = blockPos(editor, hover.el);
    if (pos == null) return;
    dragging.current = pos;
    editor.commands.setNodeSelection(pos);
    const slice = editor.state.selection.content();
    (editor.view as unknown as { dragging: unknown }).dragging = { slice, move: true };
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", hover.el.textContent ?? "");
    e.dataTransfer.setDragImage(hover.el, 0, 0);
  };

  const openMenu = () => {
    if (!hover) return;
    const pos = blockPos(editor, hover.el);
    if (pos == null) return;
    editor.commands.setNodeSelection(pos);
    setMenuAt({ pos, top: hover.top + 26 });
  };

  return (
    <div ref={wrap}>
      {/* The margin left of the text counts as the editor: the pointer on its way to + / ⋮⋮ (outside the text's box)
          crossed a gap there and the handle hid before it could be clicked (the person, 2026-12-14) */}
      <div className="absolute top-0 bottom-0 w-[60px]" style={{ left: inset - 60 }} />
      {hover && (
        <div className="absolute z-10 flex items-center" style={{ top: hover.top, left: inset - 52 }}>
          <button
            type="button"
            title={t("editor.addBelow")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={add}
            className="flex size-6 items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-accent hover:text-foreground"
          >
            <Plus className="size-4" />
          </button>
          <button
            type="button"
            title={t("editor.handle")}
            draggable
            onDragStart={dragStart}
            onDragEnd={() => setHover(null)}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={openMenu}
            className="flex h-6 w-5 cursor-grab items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-accent hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-4" />
          </button>
        </div>
      )}
      {line != null && <div className="pointer-events-none absolute right-0 left-0 z-10 h-0.5 rounded-full bg-brand" style={{ top: line }} />}
      {menuAt && <BlockMenu editor={editor} pos={menuAt.pos} top={menuAt.top} left={inset - 32} onClose={() => (setMenuAt(null), setHover(null))} />}
    </div>
  );
}

/**
 * What an image under the mouse (or the selected one: a phone has no hover, a tap selects it) gets: the ⤢ button at its
 * top-right corner, opening the lightbox, and a handle on its right edge that drags its width. The width is the node's
 * `width` attribute (saved as <img width>, MarkdownEditor's renderMarkdown); dragged back out to full size it is cleared,
 * so an image nobody shrank stays a plain ![]().
 */
export function ImageZoom({ editor, onZoom }: { editor: Editor; onZoom: (img: HTMLImageElement) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<HTMLImageElement | null>(null);
  // The drag in progress: the image is resized live through its style, the document only on release
  const drag = useRef<{ img: HTMLImageElement; x: number; width: number; max: number } | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    const host = wrap.current?.parentElement;
    if (!host) return;
    const move = (e: MouseEvent) => {
      if (drag.current) return;
      const t = e.target as HTMLElement;
      if (t.closest?.("[data-image-zoom]")) return; // on the button / handle: keep it
      setHovered(t instanceof HTMLImageElement && editor.view.dom.contains(t) ? t : null);
    };
    const leave = () => !drag.current && setHovered(null);
    host.addEventListener("mousemove", move);
    host.addEventListener("mouseleave", leave);
    return () => {
      host.removeEventListener("mousemove", move);
      host.removeEventListener("mouseleave", leave);
    };
  }, [editor]);
  const sel = editor.state.selection;
  let selected: HTMLImageElement | null = null;
  if (sel instanceof NodeSelection && sel.node.type.name === "image") {
    try {
      const dom = editor.view.nodeDOM(sel.from);
      if (dom instanceof HTMLImageElement) selected = dom;
    } catch {
      // the view isn't mounted yet
    }
  }
  const img = drag.current?.img ?? (hovered?.isConnected ? hovered : selected);
  const host = wrap.current?.parentElement;
  let r: { top: number; left: number; right: number; height: number } | null = null;
  if (img && host) {
    const hr = host.getBoundingClientRect();
    const ir = img.getBoundingClientRect();
    r = { top: ir.top - hr.top, left: ir.left - hr.left, right: ir.right - hr.left, height: ir.height };
  }

  const start = (e: React.PointerEvent) => {
    if (!img || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { img, x: e.clientX, width: img.getBoundingClientRect().width, max: editor.view.dom.clientWidth };
  };
  const resize = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.img.style.width = `${Math.round(Math.min(d.max, Math.max(48, d.width + e.clientX - d.x)))}px`;
    redraw((n) => n + 1);
  };
  const end = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const width = Math.round(d.img.getBoundingClientRect().width);
    const view = editor.view;
    const at = view.posAtDOM(d.img, 0);
    const pos = [at, at - 1].find((p) => p >= 0 && view.nodeDOM(p) === d.img);
    const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
    if (pos === undefined || !node || node.type.name !== "image") {
      d.img.style.width = "";
      return redraw((n) => n + 1);
    }
    // As wide as it can show (its own size, or the column): no width, the image just fills what it can
    const full = width >= Math.min(d.img.naturalWidth || Infinity, d.max) - 4;
    d.img.style.width = "";
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, width: full ? null : width, height: null }));
    setHovered(null);
  };

  return (
    <div ref={wrap}>
      {img && r && (
        <>
          <button
            type="button"
            data-image-zoom
            title={t("editor.zoom")}
            onMouseDown={(e) => e.preventDefault()} // keep the selection
            onClick={() => onZoom(img)}
            style={{ top: r.top + 8, left: r.right - 8 - 28 }}
            className="absolute z-10 flex size-7 items-center justify-center rounded-md bg-background/80 text-foreground shadow-sm backdrop-blur hover:bg-background"
          >
            <Maximize2 className="size-4" />
          </button>
          <div
            data-image-zoom
            title={t("editor.resizeImage")}
            onPointerDown={start}
            onPointerMove={resize}
            onPointerUp={end}
            onPointerCancel={end}
            style={{ top: r.top + r.height / 2 - 24, left: r.right - 10 }}
            className="absolute z-10 flex h-12 w-5 cursor-ew-resize touch-none items-center justify-center"
          >
            <div className="h-10 w-1.5 rounded-full border border-background bg-foreground/60 shadow-sm" />
          </div>
        </>
      )}
    </div>
  );
}

/** How long Gerdr's menus take to animate closed. */
const LEAVE_MS = 160;

/**
 * A block's menu (a click on its ⋮⋮): Gerdr's dropdown menu, hanging from the handle. Mounted while open; closed, it
 * plays its closing animation before telling onClose.
 */
function BlockMenu({ editor, pos, top, left, onClose }: { editor: Editor; pos: number; top: number; left: number; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    setTimeout(onClose, LEAVE_MS);
  };
  const node = editor.state.doc.nodeAt(pos);
  const turn = (f: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) =>
    f(
      editor
        .chain()
        .focus()
        .setTextSelection(pos + 1),
    ).run();
  const textual = node && ["paragraph", "heading"].includes(node.type.name);
  const row = (label: string, icon: ReactNode, run: () => void, danger?: boolean) => (
    <DropdownMenuItem variant={danger ? "destructive" : "default"} onSelect={run} className="text-[13px]">
      {icon}
      {label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu open={open} onOpenChange={(o) => !o && close()} modal={false}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute size-0" style={{ top: top - 2, left }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52" onCloseAutoFocus={(e) => e.preventDefault()}>
        {row(t("editor.delete"), <Trash2 className={ic} />, () => editor.chain().focus().setNodeSelection(pos).deleteSelection().run(), true)}
        {row(t("editor.duplicate"), <Copy className={ic} />, () => {
          if (node)
            editor
              .chain()
              .focus()
              .insertContentAt(pos + node.nodeSize, node.toJSON())
              .run();
        })}
        {textual && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="py-1 text-[11px] font-normal text-muted-foreground">{t("editor.turnInto")}</DropdownMenuLabel>
            {row(t("editor.text"), <Type className={ic} />, () => turn((c) => c.setParagraph()))}
            {row(t("editor.h1"), <Heading1 className={ic} />, () => turn((c) => c.setHeading({ level: 1 })))}
            {row(t("editor.h2"), <Heading2 className={ic} />, () => turn((c) => c.setHeading({ level: 2 })))}
            {row(t("editor.h3"), <Heading3 className={ic} />, () => turn((c) => c.setHeading({ level: 3 })))}
            {row(t("editor.bullet"), <List className={ic} />, () => turn((c) => c.toggleBulletList()))}
            {row(t("editor.task"), <ListChecks className={ic} />, () => turn((c) => c.toggleTaskList()))}
            {row(t("editor.quote"), <Quote className={ic} />, () => turn((c) => c.toggleBlockquote()))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- the format bars ----

/** The text formats both bars offer. */
function formats(editor: Editor, ask: AskURL) {
  const c = () => editor.chain().focus();
  return [
    { key: "b", title: t("editor.bold"), icon: Bold, on: editor.isActive("bold"), run: () => c().toggleBold().run() },
    { key: "i", title: t("editor.italic"), icon: Italic, on: editor.isActive("italic"), run: () => c().toggleItalic().run() },
    { key: "s", title: t("editor.strike"), icon: Strikethrough, on: editor.isActive("strike"), run: () => c().toggleStrike().run() },
    { key: "c", title: t("editor.code"), icon: Code, on: editor.isActive("code"), run: () => c().toggleCode().run() },
    { key: "l", title: t("editor.link"), icon: Link2, on: editor.isActive("link"), run: () => toggleLink(editor, ask) },
  ];
}

const barButton = "flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground";

/**
 * The format bar over selected text, in Gerdr's popover: it hangs over the selection (under it when there's no room
 * above) and comes and goes with Gerdr's animation. Focus stays in the text.
 */
export function SelectionBar({ editor, ask }: { editor: Editor; ask: AskURL }) {
  // During a backwards drag the bar would appear directly under the pointer, covering the previous line.
  const [selecting, setSelecting] = useState(false);
  useEffect(
    () =>
      withView(editor, (dom) => {
        let frame = 0;
        let pressed = false;
        const start = (e: PointerEvent) => {
          if (e.button !== 0) return;
          cancelAnimationFrame(frame);
          pressed = true;
          setSelecting(true);
        };
        const end = () => {
          if (!pressed) return;
          pressed = false;
          // Clicking inside a selection collapses it on mouseup, after pointerup. Don't reopen on the old range.
          frame = requestAnimationFrame(() => setSelecting(false));
        };
        dom.addEventListener("pointerdown", start, true);
        window.addEventListener("pointerup", end, true);
        window.addEventListener("pointercancel", end, true);
        window.addEventListener("blur", end);
        return () => {
          cancelAnimationFrame(frame);
          dom.removeEventListener("pointerdown", start, true);
          window.removeEventListener("pointerup", end, true);
          window.removeEventListener("pointercancel", end, true);
          window.removeEventListener("blur", end);
        };
      }),
    [editor],
  );
  const { selection, doc } = editor.state;
  const { from, to, empty } = selection;
  // A block, an atom or just a paragraph break has no text to format. The native range can already be collapsed while
  // ProseMirror is still waiting for selectionchange.
  const isText =
    !selecting &&
    editor.isFocused &&
    !empty &&
    !(selection instanceof NodeSelection) &&
    !document.getSelection()?.isCollapsed &&
    !!doc.textBetween(from, to).trim();
  const sel = useRef({ from, to });
  if (isText) sel.current = { from, to };
  const anchor = useMemo(() => virtualAt(() => selectedBox(editor) ?? selectionRect(editor, sel.current.from, sel.current.to)), [editor]);
  return (
    <Popover open={isText}>
      <PopoverAnchor virtualRef={anchor as never} />
      <PopoverContent
        side="top"
        sideOffset={8}
        updatePositionStrategy="always"
        className="flex w-auto items-center gap-0.5 p-0.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
      >
        {formats(editor, ask).map(({ key, title, icon: Icon, on, run }) => (
          <button key={key} type="button" title={title} onClick={run} className={cn(barButton, on && "bg-accent text-foreground")}>
            <Icon className="size-4" />
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The fixed bar over the text (the artifacts folder's editor): the text formats, then the blocks. It sticks under the
 * host's own bar, whose height the host gives as --md-bar.
 */
export function Toolbar({ editor, ask }: { editor: Editor; ask: AskURL }) {
  const c = () => editor.chain().focus();
  const items = [
    ...formats(editor, ask),
    { key: "h1", title: t("editor.h1"), icon: Heading1, on: editor.isActive("heading", { level: 1 }), run: () => c().toggleHeading({ level: 1 }).run() },
    { key: "h2", title: t("editor.h2"), icon: Heading2, on: editor.isActive("heading", { level: 2 }), run: () => c().toggleHeading({ level: 2 }).run() },
    { key: "h3", title: t("editor.h3"), icon: Heading3, on: editor.isActive("heading", { level: 3 }), run: () => c().toggleHeading({ level: 3 }).run() },
    { key: "ul", title: t("editor.bullet"), icon: List, on: editor.isActive("bulletList"), run: () => c().toggleBulletList().run() },
    { key: "ol", title: t("editor.ordered"), icon: ListOrdered, on: editor.isActive("orderedList"), run: () => c().toggleOrderedList().run() },
    { key: "todo", title: t("editor.task"), icon: ListChecks, on: editor.isActive("taskList"), run: () => c().toggleTaskList().run() },
    { key: "quote", title: t("editor.quote"), icon: Quote, on: editor.isActive("blockquote"), run: () => c().toggleBlockquote().run() },
    { key: "pre", title: t("editor.codeBlock"), icon: SquareCode, on: editor.isActive("codeBlock"), run: () => c().toggleCodeBlock().run() },
    { key: "hr", title: t("editor.hr"), icon: Minus, on: false, run: () => c().setHorizontalRule().run() },
    {
      key: "table",
      title: t("editor.table"),
      icon: TableIcon,
      on: editor.isActive("table"),
      // Not inside a table: Markdown has no nested ones
      run: () => !editor.isActive("table") && c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
  ];
  // One row on a phone, swiped sideways: wrapped to two it took another strip off a screen already short on room
  // px-2.5 + the button's own 6px puts the icons on the 16px line the file header and the text share (px-4)
  return (
    <div className="sticky top-[var(--md-bar,33px)] z-10 flex flex-wrap items-center gap-0.5 border-b bg-background px-2.5 py-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:[scrollbar-width:none]">
      {items.map(({ key, title, icon: Icon, on, run }) => (
        <button
          key={key}
          type="button"
          title={title}
          onMouseDown={(e) => e.preventDefault()} // keep the selection in the editor
          onClick={run}
          className={cn(barButton, on && "bg-accent text-foreground")}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
