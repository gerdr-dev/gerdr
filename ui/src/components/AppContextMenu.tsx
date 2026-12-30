import {
  AppWindow,
  Clipboard,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Puzzle,
  Scissors,
  TextSelect,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { openPath } from "@/lib/actions";
import { fail as addonFail, menuItems } from "@/lib/addons";
import { androidCan, androidCopyImage, isAndroid, isApp } from "@/lib/android";
import { leaves } from "@/lib/layout";
import { get } from "@/lib/store";
import { IS_MAC } from "@/lib/keys";
import { isNative, nativeOpenPath, nativeOpenURL } from "@/lib/native";
import { linkedFile } from "@/lib/mdPaths";
import { stripLineAnchor } from "@/lib/paths";
import { copyText as copyToClipboard } from "@/lib/clipboard";
import { copyInPlace, offerQuote } from "@/lib/copysel";
import { quoteSelection } from "@/lib/selectionQuote";
import { isPhone } from "@/lib/phone";
import { t as tr } from "@/lib/i18n"; // `t` is the event target below

/**
 * Right-click menu for the desktop App. Electron has no menu of its own, so a right-click did nothing: no copying a
 * selection, no copying or saving an image from the chat. It is drawn here rather than as a native Electron menu so it
 * looks like the rest of the app. A browser tab keeps the browser's own menu (spellcheck, translate, inspect).
 *
 * The Android App's WebView has no long-press menu either, so a long press on an image did nothing; there the menu
 * opens on long press (it arrives as contextmenu) for images, videos and links only. Text keeps the system's own
 * selection handles and copy bar, which work and which people expect. "Save" is left out there: WebView hands
 * downloads to the external browser (MainActivity), which isn't signed in and can't fetch the file. "Copy image"
 * goes through the shell (androidCopyImage) and only shows when the installed App says it can.
 *
 * Elements that draw their own menu (sidebar tabs, Radix ContextMenu) call preventDefault first and are left alone;
 * so are terminals, where xterm owns the mouse and its selection isn't a DOM selection.
 *
 * File paths in the chat (data-gerdr-file, set by the chat package) get this menu in a browser tab too: the browser's
 * own menu has nothing useful for a link to "#". It lists what a click and a ⌥-click do, with the modifier next to
 * each, since nobody finds ⌥-click (open beside the chat) on their own.
 */

/** hint: the click / key that does the same without the menu, shown greyed on the right. */
type Item = { label: string; icon: ReactNode; run: () => unknown; disabled?: boolean; hint?: string };
type Menu = { x: number; y: number; groups: Item[][] };

const icon = "size-3.5";

// On macOS, Chromium selects the word or element under the cursor before it fires contextmenu, so right-clicking an
// image painted it blue (user report). Remember the selection at pointerdown and put it back when the menu opens.
let saved: Range[] = [];

function restoreSelection() {
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  for (const r of saved) sel.addRange(r);
}

const selectedText = () => saved.map((r) => r.toString()).join("");

// Is the click on the selected text? Right-clicking elsewhere while something is selected shouldn't offer to copy it.
const onSelection = (x: number, y: number) =>
  saved.some((r) => Array.from(r.getClientRects()).some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom));

// A relative path is relative to its session's directory
const absPath = (p: string, cwd?: string) => (p.startsWith("/") || p.startsWith("~") || !cwd ? p : `${cwd.replace(/\/$/, "")}/${p.replace(/^\.\//, "")}`);

// Chat media from this machine is served as /api/fs/raw?path=…&cwd=… (ChatMedia). Someone copying it wants the file
// path, not a localhost URL that stops working when the port changes.
function localFile(src: string): string | null {
  const u = new URL(src, location.href);
  const p = u.searchParams.get("path");
  if (u.origin !== location.origin || u.pathname !== "/api/fs/raw" || !p) return null;
  return absPath(p, u.searchParams.get("cwd") ?? undefined);
}

const fail = (e: unknown) => {
  toast.error(e instanceof Error ? e.message : String(e));
};

async function copyText(text: string) {
  await copyToClipboard(text).catch(fail);
}

// The clipboard only takes PNG, so redraw whatever the image is. Same-origin media can always be drawn; a remote
// image without CORS taints the canvas and fails, which the toast says.
async function copyImage(img: HTMLImageElement) {
  try {
    if (isApp() && androidCan("copyImage")) {
      // The phone's clipboard takes the file as it is (jpg, gif…); no need to redraw it as PNG
      const r = await fetch(img.currentSrc || img.src, { credentials: "same-origin" });
      if (!r.ok) throw new Error(tr("appContextMenu.imageReadFailed", { status: r.status }));
      await androidCopyImage(await r.blob());
      // Said here, not left to the system: HyperOS shows nothing when an app copies an image
      return void toast.success(tr("appContextMenu.imageCopied"));
    }
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d")!.drawImage(img, 0, 0);
    const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error(tr("appContextMenu.imageCopyFailed")))), "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast.success(tr("appContextMenu.imageCopied"));
  } catch (e) {
    fail(e);
  }
}

function saveFile(src: string, name: string) {
  const a = document.createElement("a");
  a.href = src;
  a.download = name;
  a.click();
}

const fileName = (src: string, alt?: string) => {
  const f = localFile(src) ?? new URL(src, location.href).pathname;
  return f.split(/[\\/]/).pop() || alt || "image.png";
};

// The system's own ways to a file of this machine; nothing outside the App, which is what can ask the system
const systemItems = (path: string, cwd?: string): Item[] =>
  isNative()
    ? [
        { label: tr("appContextMenu.openDefaultApp"), icon: <AppWindow className={icon} />, run: () => nativeOpenPath(path, cwd, false) },
        {
          label: IS_MAC ? tr("appContextMenu.revealFinder") : tr("appContextMenu.revealFolder"),
          icon: <FolderOpen className={icon} />,
          run: () => nativeOpenPath(path, cwd, true),
        },
      ]
    : [];

/** The file a link stands for: a path in the chat (data-gerdr-file), or a link to a file in the Markdown editor. */
function fileOf(t: Element | null): { path: string; cwd?: string; host?: string } | null {
  const link = t?.closest<HTMLElement>("[data-gerdr-file]");
  if (link) {
    // A session on another computer: its paths are that computer's files (docs/dev/MULTIHOST.md)
    const sid = link.dataset.gerdrSession ?? "";
    return {
      path: link.dataset.gerdrFile!,
      cwd: link.dataset.gerdrCwd || undefined,
      host: sid.includes(":") ? sid.slice(0, sid.indexOf(":")) : undefined,
    };
  }
  const href = t?.closest("a[href]")?.getAttribute("href");
  const doc = t?.closest<HTMLElement>("[data-md-dir]");
  const path = href && doc ? linkedFile(doc.dataset.mdDir!, href) : null;
  return path ? { path, host: doc!.dataset.mdHost || undefined } : null;
}

function fileItems({ path, cwd, host }: { path: string; cwd?: string; host?: string }): Item[] {
  const items: Item[] = [
    { label: tr("common.open"), icon: <FileText className={icon} />, run: () => openPath(path, cwd, { host }), hint: tr("appContextMenu.click") },
  ];
  // A phone shows one pane at a time: "beside" would be the same dialog
  if (!isPhone())
    items.push({
      label: tr("appContextMenu.openBeside"),
      icon: <Columns2 className={icon} />,
      run: () => openPath(path, cwd, { beside: true, host }),
      hint: IS_MAC ? tr("appContextMenu.altClickMac") : tr("appContextMenu.altClick"),
    });
  // The system app gets the path without a `:42` / `#L21` anchor, which it would read as part of the name
  if (!host) items.push(...systemItems(stripLineAnchor(path), cwd));
  items.push({ label: tr("appContextMenu.copyPath"), icon: <Copy className={icon} />, run: () => copyText(absPath(path, cwd)) });
  return items;
}

function editable(el: Element | null): HTMLElement | null {
  const e = el?.closest<HTMLElement>("input, textarea, [contenteditable]:not([contenteditable=false])");
  if (!e || (e instanceof HTMLInputElement && !/^(text|search|url|email|password|number|tel|)$/.test(e.type))) return null;
  return e;
}

// The session of the pane the click is in (for add-ons' menu items)
function paneSession(t: Element): string | undefined {
  const id = t.closest<HTMLElement>("[data-pane-id]")?.dataset.paneId;
  for (const w of get().layout.workspaces) for (const tab of w.tabs) for (const p of leaves(tab.root)) if (p.id === id) return p.sessionId;
  return undefined;
}

function safe(addon: string, f: () => boolean) {
  try {
    return f();
  } catch (e) {
    addonFail(addon, e);
    return false;
  }
}

/**
 * Paste from the menu as ⌘V would. execCommand("paste") is blocked in pages, so the clipboard is read and handed to the
 * field as a paste event carrying it: whoever handles ⌘V there (the composer taking an image as an attachment) gets it
 * the same way. Only text reached the field before, so a copied image pasted nothing. Unhandled: the text is typed in,
 * so undo still works.
 */
async function pasteInto(field: HTMLElement) {
  let text = "";
  const files: File[] = [];
  try {
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        if (type === "text/plain" && !text) text = await (await item.getType(type)).text();
        else if (/^(image|video)\//.test(type)) {
          const blob = await item.getType(type);
          files.push(new File([blob], `pasted-${Date.now()}.${type.split("/")[1].replace(/\W.*$/, "") || "png"}`, { type }));
        }
      }
    }
  } catch {
    // clipboard.read refused (no permission, an older WebView): text only, as before
    text = (await navigator.clipboard.readText().catch(fail)) || "";
  }
  field.focus();
  if (files.length) {
    const data = new DataTransfer();
    for (const f of files) data.items.add(f);
    if (text) data.setData("text/plain", text);
    const ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    if (!field.dispatchEvent(ev)) return;
  }
  if (text) document.execCommand("insertText", false, text);
}

// The image or player under the pointer. The editor's audio is a box with its name over the player: the whole box is it
const mediaOf = (t: Element | null) =>
  t?.closest<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>("img, video, audio") ?? t?.closest("[data-md-audio]")?.querySelector("audio");

/** What can be done with the thing under the pointer itself: a file, a link, an image or a player. */
function thingItems(t: Element | null, touch: boolean): Item[][] {
  const groups: Item[][] = [];
  const linked = fileOf(t);
  if (linked) groups.push(fileItems(linked));
  const a = t?.closest<HTMLAnchorElement>("a[href]");
  if (a && /^(https?|mailto):/i.test(a.href) && new URL(a.href).origin !== location.origin) {
    const href = a.href;
    groups.push([
      { label: tr("appContextMenu.openLink"), icon: <ExternalLink className={icon} />, run: () => nativeOpenURL(href) },
      { label: tr("appContextMenu.copyLink"), icon: <Copy className={icon} />, run: () => copyText(href) },
    ]);
  }
  const media = mediaOf(t);
  const src = media?.currentSrc || media?.getAttribute("src");
  if (media && src) {
    const file = localFile(src);
    const isImg = media instanceof HTMLImageElement;
    groups.push([
      ...(isImg && (!touch || androidCan("copyImage"))
        ? [{ label: tr("appContextMenu.copyImage"), icon: <ImageIcon className={icon} />, run: () => copyImage(media) }]
        : []),
      ...(touch
        ? []
        : [
            {
              label: isImg ? tr("appContextMenu.saveImage") : tr("appContextMenu.save"),
              icon: <Download className={icon} />,
              run: () => saveFile(src, fileName(src, isImg ? media.alt : undefined)),
            },
          ]),
      ...(file && !touch ? systemItems(file) : []),
      file
        ? { label: tr("appContextMenu.copyFilePath"), icon: <FileText className={icon} />, run: () => copyText(file) }
        : {
            label: isImg ? tr("appContextMenu.copyImageAddress") : tr("appContextMenu.copyAddress"),
            icon: <Copy className={icon} />,
            run: () => copyText(new URL(src, location.href).href),
          },
    ]);
  }
  return groups;
}

function buildMenu(e: MouseEvent, touch: boolean): Item[][] {
  const t = e.target instanceof Element ? e.target : null;
  const groups: Item[][] = [];
  const field = editable(t);
  if (field && !touch) {
    // In the Markdown editor a video, an image or a link to a file is in editable text, but it is still a file: with
    // only the text's menu there was no way to find where it is (user report)
    groups.push(...thingItems(t, touch));
    const ro = field.matches("[readonly], [disabled]");
    const hasSel =
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? (field.selectionStart ?? 0) !== (field.selectionEnd ?? 0)
        : !window.getSelection()?.isCollapsed;
    const exec = (cmd: string) => () => {
      field.focus();
      document.execCommand(cmd);
    };
    const edit: Item[] = [
      { label: tr("appContextMenu.cut"), icon: <Scissors className={icon} />, run: exec("cut"), disabled: ro || !hasSel },
      { label: tr("common.copy"), icon: <Copy className={icon} />, run: exec("copy"), disabled: !hasSel },
    ];
    // On a player or an image, pasting would replace it
    if (!mediaOf(t))
      edit.push(
        {
          label: tr("appContextMenu.paste"),
          icon: <Clipboard className={icon} />,
          disabled: ro,
          // execCommand("paste") is blocked in pages; read the clipboard and type it in so undo still works
          run: () => pasteInto(field),
        },
        { label: tr("appContextMenu.selectAll"), icon: <TextSelect className={icon} />, run: exec("selectAll") },
      );
    groups.push(edit);
    return groups;
  }
  if (!touch && selectedText().trim() && onSelection(e.clientX, e.clientY)) {
    groups.push([
      {
        label: tr("common.copy"),
        icon: <Copy className={icon} />,
        // execCommand keeps the formatting (a pasted table stays a table); writeText is the fallback
        run: () => {
          restoreSelection();
          const quote = quoteSelection();
          const at = { x: e.clientX, y: e.clientY };
          if (copyInPlace()) offerQuote(quote, at);
          else void copyToClipboard(selectedText()).then(() => offerQuote(quote, at), fail);
        },
      },
    ]);
  }
  // Add-ons' items (g.contextMenu), for the selected text by default
  const ctx = { selection: selectedText(), sessionId: t?.closest<HTMLElement>("[data-pane-id]") ? paneSession(t) : undefined };
  const extra = menuItems.filter((m) => (m.when ? safe(m.addon, () => m.when!(ctx)) : !!ctx.selection.trim()));
  if (extra.length)
    groups.push(
      extra.map((m) => ({ label: m.title, icon: <Puzzle className={icon} />, run: () => Promise.resolve(m.run(ctx)).catch((e) => addonFail(m.addon, e)) })),
    );
  groups.push(...thingItems(t, touch));
  return groups;
}

export function AppContextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const touch = isAndroid();
    // A browser tab keeps the browser's menu everywhere but on chat file paths
    const web = !isNative() && !touch;
    const down = (e: PointerEvent) => {
      if (e.button !== 2) return;
      const sel = window.getSelection();
      saved = sel ? Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i).cloneRange()) : [];
    };
    const open = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || t?.closest(".xterm") || (web && !t?.closest("[data-gerdr-file]"))) return;
      const groups = buildMenu(e, touch);
      // Nothing to offer on Android: let the long press go on to the system's text selection
      if (touch && !groups.length) return;
      e.preventDefault();
      if (!touch && !editable(t)) restoreSelection();
      setPos(null);
      setMenu(groups.length ? { x: e.clientX, y: e.clientY, groups } : null);
    };
    // Android's WebView starts dragging an image on the same long press that opens this menu. While that drag is on
    // it swallows every tap: the menu couldn't be picked over the file viewer, and afterwards even the lightbox
    // wouldn't open (user report). Nothing on the phone takes a dropped image, so images don't drag there at all.
    const noDrag = (e: DragEvent) => touch && e.target instanceof HTMLImageElement && e.preventDefault();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("contextmenu", open);
    document.addEventListener("dragstart", noDrag, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("contextmenu", open);
      document.removeEventListener("dragstart", noDrag, true);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof PointerEvent && box.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    // preventDefault: says it was taken, so a phone's back (lib/android.ts closeTop) stops at closing the menu
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), setMenu(null));
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key, true);
    };
  }, [menu]);

  // Open at the cursor, flipped back inside the window when it would run off the right or bottom edge
  useLayoutEffect(() => {
    const el = box.current;
    if (!menu || !el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = menu.x + width + 4 > innerWidth ? Math.max(4, menu.x - width) : menu.x;
    const top = menu.y + height + 4 > innerHeight ? Math.max(4, menu.y - height) : menu.y;
    setPos({ left, top });
  }, [menu]);

  if (!menu) return null;
  // Above everything, the lightbox (z-200) included: right-clicking the enlarged image has to show the menu too.
  // pointer-events-auto: an open modal dialog (the file viewer) sets pointer-events: none on <body>, and this menu is
  // outside it, so without it a tap on "复制图片" went nowhere — no copy, no error (user report)
  return (
    <div
      ref={box}
      role="menu"
      data-app-context-menu
      data-over-page
      style={pos ?? { left: menu.x, top: menu.y, visibility: "hidden" }}
      className="pointer-events-auto fixed z-[300] min-w-40 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md select-none"
      onContextMenu={(e) => e.preventDefault()}
      // Keep focus and the selection where they were: clicking an item must not clear what it is about to copy
      onMouseDown={(e) => e.preventDefault()}
    >
      {menu.groups.map((g, i) => (
        <div key={i} className={i ? "mt-1 border-t pt-1" : undefined}>
          {g.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:text-muted-foreground"
              onClick={() => {
                setMenu(null);
                it.run();
              }}
            >
              {it.icon}
              {it.label}
              {it.hint && <span className="ml-auto pl-6 text-xs text-muted-foreground">{it.hint}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
