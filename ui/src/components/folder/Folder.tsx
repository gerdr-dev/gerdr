import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  FileText,
  Film,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  FilePlus,
  Image as ImageIcon,
  Link2,
  MoreHorizontal,
  Music,
  Pencil,
  Plus,
  ListPlus,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Component,
  lazy,
  Suspense,
  type ErrorInfo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, ApiError, fileRawURL, type ArtifactsInfo, type FileStat, type FsEntry } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { navBackInPane, replacing } from "@/lib/actions/nav";
import { AT_ROOT, folderAt, setFolderAt, useFolderAt, type FolderAt } from "@/lib/folderAt";
import { fmtSize } from "@/lib/fmtSize";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { canNativeDragOut, isNative, nativeFilePath, nativeOpenPath, nativeStartDrag } from "@/lib/native";
import { cn } from "@/lib/utils";
import { FileContent } from "../FileViewer";
import { COL_EDGE, startColResize } from "../SidebarChrome";
import { openLightbox } from "@gerdr/chat";
import { forgetScroll, KeptScroll } from "./KeptScroll";
import { RecordDetail, Records } from "./Records";
import { useScreenFile } from "@/core/screen";
import { when } from "@/lib/when";

const MdEditor = lazy(() => import("@/components/editor/MarkdownEditor"));

/** The left column's width once the person dragged it (px, every folder's); without one it is LIST_AUTO. */
const LIST_W = "gerdr.folder.listW";
const LIST_AUTO = "minmax(180px,30%)";

/** Re-listed this often while shown: an agent writes into the folder while the person looks at it. */
const POLL_MS = 3000;

const join = (a: string, b: string) => (a.endsWith("/") ? a + b : `${a}/${b}`);
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
/**
 * The link "Copy link" gives: a file:// one, which opens in a browser or another app on this computer and which a Gerdr
 * chat draws as the file. Not /api/fs/raw (needs this page's cookie) nor /api/fs/link's (open to whoever has it, and
 * dead after minutes: server/filelink.go). Parentheses are escaped too, they would end a Markdown link early.
 */
const fileLink = (p: string) =>
  "file://" +
  p
    .replace(/\\/g, "/")
    .replace(/^(?=[A-Za-z]:)/, "/")
    .split("/")
    .map((s) => (/^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s).replace(/\(/g, "%28").replace(/\)/g, "%29")))
    .join("/");
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
/** The folders between `root` and `p`, the outermost first; neither of them included. */
const above = (root: string, p: string) => {
  const out: string[] = [];
  for (let d = parentOf(p); d.length > root.length; d = parentOf(d)) out.unshift(d);
  return out;
};
const isMd = (name: string) => /\.(md|markdown)$/i.test(name);
/** The scratch folder a task folder keeps (drafts/): listed last and dimmed, it is the agent's, not the result. */
const isDrafts = (e: FsEntry) => e.dir && /^(草稿|drafts?)$/i.test(e.name);
/**
 * What a listing shows, in its order: the newest first (an agent writes into the folder while the person looks: what
 * they open it for is what changed), the drafts folder last, dotfiles (.gerdrignore) left out.
 */
const arrange = (es: FsEntry[]) => es.filter((e) => !e.name.startsWith(".")).sort((a, b) => Number(isDrafts(a)) - Number(isDrafts(b)) || b.mtime - a.mtime);

/**
 * Drag a file out of the folder. In the desktop App the OS carries the file itself (into Finder, another app, or the
 * composer, which then attaches it by its path); elsewhere the page can only carry text: its path, which a composer
 * takes as typed, and a DownloadURL Chrome turns into a file when it lands on the desktop.
 */
function dragOut(ev: DragEvent, path: string, e: FsEntry, host?: string) {
  if (e.dir) return ev.preventDefault();
  if (!host && canNativeDragOut()) {
    ev.preventDefault();
    nativeStartDrag(path);
    return;
  }
  ev.dataTransfer.effectAllowed = "copy";
  ev.dataTransfer.setData("text/plain", path);
  ev.dataTransfer.setData("DownloadURL", `${e.mime || "application/octet-stream"}:${e.name}:${new URL(fileRawURL(path, true, host), location.href)}`);
}

/** When it last changed, short enough for the tree's column: the one way every list writes it (lib/when.ts). */
const ago = (ms: number) => when(ms, { short: true });

function EntryIcon({ e, open, className }: { e: FsEntry; open?: boolean; className?: string }) {
  const kind = e.mime?.split("/")[0];
  const Icon = e.dir
    ? open
      ? FolderOpen
      : FolderIcon
    : kind === "image"
      ? ImageIcon
      : kind === "video"
        ? Film
        : kind === "audio"
          ? Music
          : kind === "text" || isMd(e.name)
            ? FileText
            : File;
  return <Icon className={cn("size-4 shrink-0", e.dir ? "text-brand" : "text-muted-foreground", className)} />;
}

/**
 * An artifacts folder (docs/dev/ARTIFACTS.md): its records on top, then its files as a tree with the selected file
 * (or folder) beside it. Markdown files are edited in place, everything else previewed like FileViewer. by: a session
 * (its folder: may not exist yet) or a folder by path. host: the folder is on another computer. pane: the pane it fills
 * and which folder that is (lib/folderAt.ts), so what is picked here is a step for back / forward; without one (a
 * panel's page) it is kept here only.
 */
export function Folder({ by, host, pane }: { by: { session: string } | { dir: string }; host?: string; pane?: { id: string; of: string } }) {
  const [info, setInfo] = useState<ArtifactsInfo | null>(null);
  const [err, setErr] = useState("");
  const [lists, setLists] = useState<Record<string, FsEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [own, setOwn] = useState<FolderAt | undefined>();
  const kept = useFolderAt((s) => (pane && s[pane.id]?.of === pane.of ? s[pane.id].at : undefined));
  const at = pane ? kept : own;
  // sel: a file's or folder's path; null = the root. rec: a record picked in the list, shown on the right in full, in
  // place of the selected file (a record is one line on the left, too short to read)
  const { sel, rec: recSel } = at ?? AT_ROOT;
  const atRef = useRef(at);
  atRef.current = at;
  const byKey = JSON.stringify(by);
  const uid = useId();
  const scrollId = (x: FolderAt) => JSON.stringify([pane ? pane.id : uid, pane?.of ?? byKey, x.sel, x.rec]);
  // replace: not somewhere the person went (the first file opened for them, a renamed or deleted one), so not a step
  // return: going back to it, so scrolled where it was; anything else opens at its top
  const show = (to: Partial<FolderAt>, how?: "replace" | "return") => {
    const was = (pane ? folderAt(pane.id, pane.of) : atRef.current) ?? AT_ROOT;
    const next = { ...was, ...to };
    if (how !== "return" && scrollId(next) !== scrollId(was)) forgetScroll(scrollId(next));
    atRef.current = next;
    if (!pane) setOwn(next);
    else if (how === "replace") replacing(() => setFolderAt(pane.id, pane.of, next));
    else setFolderAt(pane.id, pane.of, next);
  };
  const showRef = useRef(show);
  showRef.current = show;
  const [width, setWidth] = useState(1000);
  const [listW, setListW] = useState(() => Number(localStorage.getItem(LIST_W)) || 0);
  const list = useRef<HTMLDivElement>(null);
  const [creating, setCreating] = useState<{ kind: "file" | "folder"; dir: string } | null>(null);
  const recShown = recSel ? info?.items.find((it) => it.id === recSel) : undefined;
  const recCrumb = recShown ? recShown.label || (recShown.url ?? recShown.path ?? recShown.text ?? "").split("\n")[0] : undefined;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const upload = useRef<HTMLInputElement>(null);

  const root = info?.exists ? info.dir : null;
  const selPath = sel ?? root;
  const entryOf = useCallback((p: string): FsEntry | undefined => lists[parentOf(p)]?.find((e) => e.name === baseName(p)), [lists]);
  const selEntry = sel ? entryOf(sel) : undefined;
  const selIsDir = !sel || !!selEntry?.dir;
  const targetDir = selPath ? (selIsDir ? selPath : parentOf(selPath)) : null;

  // On a panel's page: the file open here is part of what the user has on screen, sent along with what they say to the
  // conversation beside it (core/screen.ts), so "this file" needs no path pasted. A record shown takes the file's place
  const openFile = sel && selEntry && !selEntry.dir ? sel : null;
  useScreenFile(recShown ? null : openFile);

  // What to keep listed: the root, every open folder, the selected one and those above it (back can land in a folder
  // folded since)
  const want = useRef<string[]>([]);
  want.current = root ? [root, ...expanded, ...(sel ? above(root, sel) : []), ...(sel && selIsDir ? [sel] : [])] : [];

  // New since the person last looked (a dot on the row): files changed after the newest one listed when they last
  // opened this folder, or after they opened the file itself here. In the folder's own mtimes, not this clock, as the
  // folder may be on another computer.
  const [seen, setSeen] = useState<number>(Infinity);
  const [openedAt, setOpenedAt] = useState<Record<string, number>>({});
  const rootList = root ? lists[root] : undefined;
  const firstLook = useRef<string | null>(null);
  useEffect(() => {
    if (!root || !rootList || firstLook.current === root) return;
    firstLook.current = root;
    const key = `gerdr.folder.seen:${host ?? ""}:${root}`;
    const now = Math.max(0, ...rootList.map((e) => e.mtime));
    const before = Number(localStorage.getItem(key));
    setSeen(before > 0 ? before : now); // never opened here: only what arrives while it is open is "new"
    localStorage.setItem(key, String(now));
    // Open on what the agent wrote last, not on a copy of the tree: that file is what the person came to see. Not on
    // a narrow box, where an open file takes the whole height and the list would be one tap away.
    const newest = arrange(rootList).find((e) => !e.dir);
    if (newest && !atRef.current && (box.current?.clientWidth ?? 0) >= 640) showRef.current({ sel: join(root, newest.name) }, "replace");
  }, [root, rootList, host]);
  // Wherever the selection came from (a click, a record, back / forward), its row is in sight
  useEffect(() => {
    if (!root || !sel) return;
    const up = above(root, sel);
    setExpanded((s) => (up.every((d) => s.has(d)) ? s : new Set([...s, ...up])));
  }, [root, sel]);
  useEffect(() => {
    if (openFile && selEntry) setOpenedAt((m) => (m[openFile] === selEntry.mtime ? m : { ...m, [openFile]: selEntry.mtime }));
  }, [openFile, selEntry]);
  // Not under the drafts folder: the agent's scratch, which only buried the dots that mattered under dozens more
  const inDrafts = (p: string) =>
    !!root &&
    p
      .slice(root.length + 1)
      .split("/")
      .slice(0, -1)
      .some((n) => isDrafts({ name: n, dir: true } as FsEntry));
  const fresh = (p: string, e: FsEntry) => !e.dir && p !== sel && !inDrafts(p) && e.mtime > Math.max(seen, openedAt[p] ?? 0);

  const reload = useCallback(async () => {
    const was = atRef.current;
    try {
      const i = await api.artifacts(JSON.parse(byKey), host);
      setInfo((old) => (JSON.stringify(old) === JSON.stringify(i) ? old : i));
      setErr("");
      if (!i.exists) return;
      const dirs = [...new Set([i.dir, ...want.current.filter((d) => d !== i.dir)])];
      const got = await Promise.all(
        dirs.map((d) =>
          api.fsList(d, host).then(
            (r) => [d, r.entries] as const,
            () => [d, null] as const,
          ),
        ),
      );
      setLists((old) => {
        const next = { ...old };
        let changed = false;
        for (const [d, es] of got) {
          if (!es) {
            if (d in next) (delete next[d], (changed = true));
            continue;
          }
          if (JSON.stringify(next[d]) !== JSON.stringify(es)) ((next[d] = es), (changed = true));
        }
        return changed ? next : old;
      });
      // What is shown is gone (deleted here or by an agent; back can land on it too): the nearest folder still there.
      // Only by lists that did load, and only if nothing else was picked meanwhile
      if (!was || atRef.current !== was) return;
      const rec = was.rec && i.items.some((it) => it.id === was.rec) ? was.rec : null;
      let sel = was.sel;
      if (sel) {
        const path = [...above(i.dir, sel), sel];
        const gone = path.findIndex((p) => {
          const es = got.find(([d]) => d === parentOf(p))?.[1];
          return es && !es.some((e) => e.name === baseName(p));
        });
        if (gone >= 0) sel = gone ? path[gone - 1] : null;
      }
      if (rec !== was.rec || sel !== was.sel) showRef.current({ sel, rec }, "replace");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [byKey, host]);

  useEffect(() => {
    setInfo(null);
    setLists({});
    setOwn(undefined);
    setExpanded(new Set());
    setSeen(Infinity);
    setOpenedAt({});
    firstLook.current = null;
  }, [byKey, host]);
  useEffect(() => {
    void reload();
    const tick = () => document.visibilityState === "visible" && void reload();
    const id = setInterval(tick, POLL_MS);
    return () => clearInterval(id);
  }, [reload]);
  useEffect(() => void reload(), [expanded, sel, reload]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width < 640;
  // The width asked for is kept as it is; what fits is worked out per box, so a small pane doesn't shrink it for good
  const fitList = (w: number) => Math.round(Math.max(160, Math.min(w, width * 0.6)));
  const dragList = (e: ReactPointerEvent) => {
    const w0 = list.current?.offsetWidth ?? 0;
    startColResize(
      e,
      (dx) => setListW(fitList(w0 + dx)),
      "x",
      (dx) => dx && localStorage.setItem(LIST_W, String(fitList(w0 + dx))),
    );
  };

  const toggle = (p: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  const pick = (p: string, dir: boolean) => {
    show({ sel: p, rec: null });
    if (dir) setExpanded((s) => new Set(s).add(p));
  };
  const openRel = (rel: string) => {
    if (!root) return;
    show({ sel: join(root, rel), rec: null });
  };

  const ensure = async () => {
    if (!info) return;
    setBusy(true);
    try {
      await api.fsMkdir(info.dir, host);
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const putFiles = async (files: File[], dir: string) => {
    let n = 0;
    for (const f of files) {
      const dot = f.name.lastIndexOf(".");
      const stem = dot > 0 ? f.name.slice(0, dot) : f.name;
      const ext = dot > 0 ? f.name.slice(dot) : "";
      for (let i = 1; i < 50; i++) {
        const name = i === 1 ? f.name : `${stem} ${i}${ext}`;
        try {
          await api.fsPut(join(dir, name), f, "none", host);
          n++;
          break;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 412)) {
            toast.error((e as Error).message);
            break;
          }
        }
      }
    }
    if (n) toast.message(t("folder.uploaded", { n }));
    setExpanded((s) => new Set(s).add(dir));
    await reload();
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDropping(false);
    // A file dragged out of this folder and let go over it again: nothing to copy (it would come back as "name 2")
    const into = targetDir ?? info?.dir;
    const files = [...e.dataTransfer.files].filter((f) => {
      const from = nativeFilePath(f);
      return !from || parentOf(from) !== into;
    });
    if (!files.length) return;
    void (async () => {
      if (!root && info) await api.fsMkdir(info.dir, host).catch(() => {});
      await putFiles(files, targetDir ?? info!.dir);
    })();
  };

  // The name box is a row of the tree, so the folder it is in has to be unfolded
  const startCreate = (kind: "file" | "folder", dir: string | null) => {
    if (!dir) return;
    setExpanded((s) => new Set([...s, ...(root ? above(root, dir) : []), dir]));
    setCreating({ kind, dir });
  };
  const create = async (name: string) => {
    const at = creating;
    setCreating(null);
    if (!name.trim() || !at) return;
    const p = join(at.dir, name.trim());
    try {
      if (at.kind === "folder") await api.fsMkdir(p, host);
      else await api.fsPut(p, "", "none", host);
      show({ sel: p, rec: null });
      await reload();
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 412 ? t("folder.exists", { name: name.trim() }) : (e as Error).message);
    }
  };
  const rename = async (p: string, name: string) => {
    setRenaming(null);
    if (!name.trim() || name.trim() === baseName(p)) return;
    const to = join(parentOf(p), name.trim());
    try {
      await api.fsMove(p, to, host);
      if (sel && (sel === p || sel.startsWith(p + "/"))) show({ sel: to + sel.slice(p.length) }, "replace");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const trash = async (p: string) => {
    try {
      await api.fsTrash(p, host);
      if (sel && (sel === p || sel.startsWith(p + "/"))) show({ sel: null }, "replace");
      toast.message(t("folder.deleted"));
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const pin = (p: string) =>
    root &&
    api
      .recordArtifact(by, { kind: "file", path: p.slice(root.length + 1) }, host)
      .then(reload)
      .catch((e) => toast.error(e.message));

  const copyLink = (p: string) =>
    copyText(fileLink(p)).then(
      () => toast.success(t("folder.linkCopied")),
      () => toast.error(t("common.copyFailed")),
    );

  const actions = (p: string, e: FsEntry): EntryActions => ({
    onNew: (kind) => startCreate(kind, e.dir ? p : parentOf(p)),
    onRename: () => setRenaming(p),
    onTrash: () => trash(p),
    onPin: e.dir ? undefined : () => pin(p),
    onCopyLink: host ? undefined : () => copyLink(p),
    onReveal: isNative() && !host ? () => nativeOpenPath(p, undefined, true) : undefined,
  });

  const toolbar = (
    <div className="flex min-h-[37px] shrink-0 items-center gap-0.5 border-b px-3 py-1">
      {info && <Crumbs dir={info.dir} root={root} sel={sel} selIsDir={selIsDir} record={recCrumb} onPick={(p) => show({ sel: p, rec: null })} />}
      {root && isNative() && !host && (
        <Tool title={IS_MAC ? t("folder.reveal") : t("folder.revealOther")} onClick={() => nativeOpenPath(selPath ?? root, undefined, true)}>
          <FolderOpen />
        </Tool>
      )}
    </div>
  );

  const tree = root && (
    <div className="min-h-0 overflow-auto py-1">
      {/* The files' own heading and "+", like the records' above it: in the path bar the "+" was across the view from the
          tree it adds to, one of two that looked the same (user report). Its label is on the records' label's line. */}
      <div className="flex items-center py-[3px] pr-3 pl-8 text-[13px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{t("folder.files")}</span>
        {/* Not modal: a modal menu keeps the focus while it closes, and the name box it opens lost its autofocus */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title={t("folder.add")}
              className="flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DropdownMenuItem onClick={() => startCreate("file", targetDir)}>
              <FilePlus /> {t("folder.newFile")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => startCreate("folder", targetDir)}>
              <FolderPlus /> {t("folder.newFolder")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => upload.current?.click()}>
              <Upload /> {t("folder.upload")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          ref={upload}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const fs = [...(e.target.files ?? [])];
            e.target.value = "";
            if (fs.length && targetDir) void putFiles(fs, targetDir);
          }}
        />
      </div>
      {creating?.dir === root && <NameInput depth={0} folder={creating.kind === "folder"} onDone={create} />}
      <Tree
        dir={root}
        depth={0}
        lists={lists}
        expanded={expanded}
        sel={recSel ? null : sel}
        renaming={renaming}
        creatingIn={creating?.dir ?? null}
        creatingFolder={creating?.kind === "folder"}
        onToggle={toggle}
        onPick={pick}
        onCreate={create}
        onRename={rename}
        actions={actions}
        fresh={fresh}
        host={host}
      />
    </div>
  );

  // On a narrow box an open file takes the whole height: the path bar and records step aside, and the way back
  // sits in the file's own bar (Markdown) or a slim row above it, so a phone isn't left half a screen of chrome.
  const recItem = recShown;
  const fileOpenNarrow = narrow && !!root && ((!!sel && !selIsDir) || !!recItem);
  // Back to where it was opened from is a step back, not a new one: on a phone the back key would open the file again
  const goBack = () => {
    const to = recItem ? { sel, rec: null } : { sel: sel && parentOf(sel) !== root ? parentOf(sel) : null, rec: null };
    if (!pane || !navBackInPane(to)) show(to, "return");
  };
  const back = (recItem || sel) && (
    <button
      type="button"
      onClick={goBack}
      className="flex min-w-0 items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
      title={t("folder.back")}
    >
      <ArrowLeft className="size-3.5 shrink-0" />
      <span className="truncate font-medium text-foreground">{recItem ? recItem.label || t("folder.records") : baseName(sel!)}</span>
    </button>
  );
  const mdLead = fileOpenNarrow && !recItem && selEntry && isMd(selEntry.name);

  const records = info && !fileOpenNarrow && (
    <Records key={byKey} selected={recItem?.id} onSelect={(id) => show({ rec: id })} items={info.items} by={by} host={host} onChanged={() => void reload()} />
  );

  let right: ReactNode = null;
  if (recItem && info)
    right = (
      <RecordDetail
        key={recItem.id}
        it={recItem}
        by={by}
        host={host}
        onChanged={() => void reload()}
        onOpenFile={openRel}
        onBrowse={(p) =>
          root && p.startsWith(root + "/") ? openRel(p.slice(root.length + 1)) : import("@/lib/actions").then((a) => a.openFolderPane({ dir: p }, host))
        }
        onRemove={() =>
          api
            .removeArtifacts(by, [recItem.id], host)
            .then(() => (show({ rec: null }, "replace"), reload()))
            .catch((e) => toast.error(e.message))
        }
      />
    );
  else if (root && selPath) {
    if (!selIsDir && selEntry)
      right = <FileView key={selPath} path={selPath} entry={selEntry} siblings={lists[parentOf(selPath)]} host={host} lead={mdLead ? back : undefined} />;
    else if (selIsDir) right = <Listing dir={selPath} entries={lists[selPath]} host={host} onOpen={(p, d) => pick(p, d)} actions={actions} fresh={fresh} />;
  }

  return (
    <div
      ref={box}
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !box.current?.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={onDrop}
    >
      {!fileOpenNarrow && toolbar}
      {records && !root && <div className="max-h-[40%] shrink-0 overflow-y-auto">{records}</div>}
      {err && <div className="px-3 py-2 text-[12px] text-bad">{err}</div>}
      {!info && !err && <div className="py-16 text-center text-[13px] text-muted-foreground">…</div>}
      {info && !info.exists && (
        <div className="mx-auto flex max-w-sm flex-col items-center gap-3 px-6 py-14 text-center">
          <FolderIcon className="size-8 text-muted-foreground" />
          <div className="text-[14px] font-medium">{t("folder.notYet")}</div>
          <div className="text-[12px] leading-relaxed text-muted-foreground">{t("folder.notYetHint")}</div>
          <div className="font-mono text-[11px] break-all text-muted-foreground">{info.dir.replace(/^\/(?:Users|home)\/[^/]+/, "~")}</div>
          <Button size="sm" variant="outline" disabled={busy} onClick={ensure}>
            {t("folder.create")}
          </Button>
        </div>
      )}
      {root &&
        (narrow ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {recItem || (sel && !selIsDir) ? (
              <>
                {!mdLead && <div className="flex shrink-0 border-b px-4 py-1.5">{back}</div>}
                <KeptScroll key={scrollId({ sel, rec: recSel })} at={scrollId({ sel, rec: recSel })} className="min-h-0 flex-1 overflow-auto">
                  {right}
                </KeptScroll>
              </>
            ) : (
              // Narrow: records and tree scroll together as one page, so a long record list scrolls away.
              <KeptScroll at={`list:${scrollId(AT_ROOT)}`} className="min-h-0 flex-1 overflow-y-auto">
                {records}
                {tree}
              </KeptScroll>
            )}
          </div>
        ) : (
          <div className="relative grid min-h-0 flex-1" style={{ gridTemplateColumns: `${listW ? `${fitList(listW)}px` : LIST_AUTO} minmax(0,1fr)` }}>
            {/* The records head the left column, scrolling with the tree: across the top they grew with every record and
                squeezed the open file into a strip (user report) */}
            <div ref={list} className="min-h-0 overflow-y-auto border-r">
              {records}
              {tree}
            </div>
            {/* On the line between the two, outside the list's scroller; the same cell as the file, so it follows the line */}
            <div className="pointer-events-none relative z-30 col-start-2 row-start-1">
              <div
                className={cn(
                  "pointer-events-auto absolute inset-y-0 -left-1 w-2 px-[3px] pointer-coarse:-left-3 pointer-coarse:w-6 pointer-coarse:px-[11px]",
                  COL_EDGE,
                )}
                title={t("nav.dragResize")}
                onPointerDown={dragList}
                onDoubleClick={() => (localStorage.removeItem(LIST_W), setListW(0))}
              />
            </div>
            <KeptScroll key={scrollId({ sel, rec: recSel })} at={scrollId({ sel, rec: recSel })} className="col-start-2 row-start-1 min-h-0 overflow-auto">
              {right}
            </KeptScroll>
          </div>
        ))}
      {dropping && (
        <div className="pointer-events-none absolute inset-1 flex items-center justify-center rounded-md border-2 border-dashed border-brand bg-brand/5 text-[13px] text-brand">
          {t("folder.dropHere", { dir: baseName(targetDir ?? info?.dir ?? "") })}
        </div>
      )}
    </div>
  );
}

/**
 * The path as a breadcrumb from the task folder down (the levels above it are the same for every task and crowded the
 * bar out; the full path is its tooltip and what the copy button takes). Deep selections fold their middle into "…".
 * The task folder selects its listing, a folder under it selects that folder.
 */
function Crumbs({
  dir,
  root,
  sel,
  selIsDir,
  record,
  onPick,
}: {
  dir: string;
  root: string | null;
  sel: string | null;
  selIsDir: boolean;
  /** A record shown on the right: what it is called, in place of the file's path (which is not what is open) */
  record?: string;
  onPick: (p: string | null) => void;
}) {
  const below = !record && root && sel && sel.startsWith(root + "/") ? sel.slice(root.length + 1).split("/") : [];
  // Fold to the first level and the last one when deeper than two
  const shown = below.map((name, i) => ({ name, path: join(root ?? dir, below.slice(0, i + 1).join("/")), i }));
  const folded = shown.length > 2 ? [shown[0], null, shown[shown.length - 1]] : shown;
  const copy = () => {
    void navigator.clipboard.writeText(sel ?? dir);
    toast.success(t("folder.copied"));
  };
  const seg = "min-w-0 truncate rounded-sm px-1 py-0.5 hover:bg-accent hover:text-foreground";
  const sep = <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />;
  return (
    <div className="group/crumbs flex min-w-0 flex-1 items-center gap-0.5 text-[12px] text-muted-foreground" title={sel ?? dir}>
      <button
        type="button"
        className={cn(seg, "max-w-[14rem] shrink-0", !below.length && !record && "text-foreground")}
        disabled={!root}
        onClick={() => onPick(null)}
      >
        {baseName(dir)}
      </button>
      {folded.map((c) => (
        // The last one gives way first: it is the long one, and the short names before it would lose half a character
        <span key={c ? c.path : "fold"} className={cn("flex min-w-0 items-center gap-0.5", c && c.i === below.length - 1 && "shrink-[99]")}>
          {sep}
          {!c ? (
            <span className="px-0.5">…</span>
          ) : c.i === below.length - 1 && !selIsDir ? (
            <span className="min-w-0 truncate px-1 text-foreground">{c.name}</span>
          ) : (
            <button type="button" className={cn(seg, c.i === below.length - 1 && "text-foreground")} onClick={() => onPick(c.path)}>
              {c.name}
            </button>
          )}
        </span>
      ))}
      {record !== undefined && (
        <>
          {sep}
          <span className="shrink-0 px-1">{t("folder.records")}</span>
          {sep}
          <span className="min-w-0 truncate px-1 text-foreground">{record}</span>
        </>
      )}
      <button
        type="button"
        className="ml-0.5 shrink-0 rounded-sm p-1 opacity-0 group-hover/crumbs:opacity-100 hover:bg-accent hover:text-foreground [@media(hover:none)]:opacity-100"
        title={t("folder.copyPath")}
        onClick={copy}
      >
        <Copy className="size-3" />
      </button>
    </div>
  );
}

function Tool({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="ghost" size="icon" className="size-7 shrink-0 [&_svg]:size-3.5!" title={title} onClick={onClick}>
      {children}
    </Button>
  );
}

type EntryActions = {
  /** In the folder the row is, or beside the file it is */
  onNew: (kind: "file" | "folder") => void;
  onRename: () => void;
  onTrash: () => void;
  onPin?: () => void;
  onCopyLink?: () => void;
  onReveal?: () => void;
};

/** What a row's menu offers, the same from its "…" button and from a right click on the row. */
function EntryItems({ a, menu }: { a: EntryActions; menu: "dropdown" | "context" }) {
  const Item = menu === "context" ? ContextMenuItem : DropdownMenuItem;
  const Separator = menu === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
  return (
    <>
      <Item onClick={() => a.onNew("file")}>
        <FilePlus /> {t("folder.newFile")}
      </Item>
      <Item onClick={() => a.onNew("folder")}>
        <FolderPlus /> {t("folder.newFolder")}
      </Item>
      <Separator />
      {a.onPin && (
        <Item onClick={a.onPin}>
          <ListPlus /> {t("folder.pin")}
        </Item>
      )}
      <Item onClick={a.onRename}>
        <Pencil /> {t("folder.rename")}
      </Item>
      {a.onCopyLink && (
        <Item onClick={a.onCopyLink}>
          <Link2 /> {t("folder.copy.link")}
        </Item>
      )}
      {a.onReveal && (
        <Item onClick={a.onReveal}>
          <FolderOpen /> {IS_MAC ? t("folder.reveal") : t("folder.revealOther")}
        </Item>
      )}
      <Separator />
      <Item className="text-bad focus:text-bad [&_svg]:text-bad" onClick={a.onTrash}>
        <Trash2 /> {t("folder.delete")}
      </Item>
    </>
  );
}

/** `tight`: takes no room until pointed at, for the narrow tree, where the name needs it (a list's columns would jump). */
function EntryMenu({ a, tight }: { a: EntryActions; tight?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "size-5 shrink-0 items-center justify-center rounded-sm hover:bg-accent",
            tight
              ? // -my-1: taller than the name's line, it would push the rows below down half a pixel as it appears
                "-my-1 hidden group-hover:flex data-[state=open]:flex [@media(hover:none)]:flex"
              : "flex opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      {/* React events come up through the portal to the row: a click would open the file, a right click the row's menu */}
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => e.preventDefault()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => (e.preventDefault(), e.stopPropagation())}
      >
        <EntryItems a={a} menu="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The row's menu on a right click (a long press on a phone). children: the row itself, one element. */
function RowMenu({ a, children }: { a: EntryActions; children: ReactNode }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={(e) => e.preventDefault()}>
        <EntryItems a={a} menu="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function NameInput({
  depth,
  folder,
  entry,
  initial = "",
  onDone,
}: {
  depth: number;
  folder?: boolean;
  entry?: FsEntry;
  initial?: string;
  onDone: (name: string) => void;
}) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const box = useRef<HTMLInputElement>(null);
  const val = useRef(v);
  val.current = v;
  const finish = (name: string) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    // Opened from a menu, the menu's closing takes the focus back after this mounts (in the App it landed after
    // autoFocus, and a blur that ended the box made it flash and vanish): take it again once the menu is gone.
    // Ended by a press outside it, not by a blur, for the same reason.
    const el = box.current;
    const grab = () => document.activeElement !== el && el?.focus();
    grab();
    const raf = requestAnimationFrame(grab);
    const late = setTimeout(grab, 200);
    const outside = (e: PointerEvent) => !el?.contains(e.target as Node) && finishRef.current(val.current);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(late);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, []);
  return (
    // Laid out as the tree row it stands in for: same height, the icon and the text where the row has them (the box's own
    // border and padding hang out to the left), so nothing moves when a name is edited
    <div className="flex items-center gap-1.5 py-px pr-3" style={{ paddingLeft: 12 + depth * 14 }}>
      <span className="w-3.5 shrink-0" />
      {entry ? (
        <EntryIcon e={entry} />
      ) : folder ? (
        <FolderIcon className="size-4 shrink-0 text-brand" />
      ) : (
        <File className="size-4 shrink-0 text-muted-foreground" />
      )}
      <input
        ref={box}
        value={v}
        placeholder={t("folder.namePh")}
        onFocus={(e) => {
          const dot = initial.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 ? dot : initial.length);
        }}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(v);
          if (e.key === "Escape") finish("");
        }}
        className="-ml-[5px] h-6 min-w-0 flex-1 rounded-sm border bg-background px-1 text-[13px] outline-none focus:border-brand"
      />
    </div>
  );
}

function Tree(props: {
  dir: string;
  depth: number;
  lists: Record<string, FsEntry[]>;
  expanded: Set<string>;
  sel: string | null;
  renaming: string | null;
  creatingIn: string | null;
  creatingFolder: boolean;
  onToggle: (p: string) => void;
  onPick: (p: string, dir: boolean) => void;
  onCreate: (name: string) => void;
  onRename: (p: string, name: string) => void;
  actions: (p: string, e: FsEntry) => EntryActions;
  fresh: (p: string, e: FsEntry) => boolean;
  host?: string;
}) {
  const { dir, depth, lists, expanded, sel } = props;
  const listed = lists[dir];
  const es = useMemo(() => listed && arrange([...listed]), [listed]);
  if (!es) return null;
  if (!es.length && depth === 0 && props.creatingIn !== dir)
    return <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">{t("folder.empty")}</div>;
  return (
    <>
      {es.map((e) => {
        const p = join(dir, e.name);
        const open = e.dir && expanded.has(p);
        if (props.renaming === p) return <NameInput key={p} depth={depth} entry={e} initial={e.name} onDone={(n) => props.onRename(p, n)} />;
        const a = props.actions(p, e);
        return (
          <div key={p}>
            <RowMenu a={a}>
              <div
                onClick={() => (e.dir && sel === p ? props.onToggle(p) : props.onPick(p, e.dir))}
                draggable={!e.dir}
                onDragStart={(ev) => dragOut(ev, p, e, props.host)}
                className={cn(
                  "group relative flex cursor-default items-center gap-1.5 py-[3px] pr-3 text-[13px] hover:bg-accent/60 data-menu-open:bg-accent/60",
                  sel === p && "bg-accent text-foreground",
                  isDrafts(e) && "text-muted-foreground",
                )}
                style={{ paddingLeft: 12 + depth * 14 }} // the chevron's stroke lands on the 16px line the rest of the view uses
              >
                {e.dir ? (
                  <button
                    type="button"
                    className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
                    onClick={(ev) => (ev.stopPropagation(), props.onToggle(p))}
                  >
                    {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  </button>
                ) : (
                  <span className="w-3.5 shrink-0" />
                )}
                <EntryIcon e={e} open={open} className={isDrafts(e) ? "text-muted-foreground" : undefined} />
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                {/* New since last look: a dot at the row's end, not a column of ages (the names need the width) */}
                {props.fresh(p, e) && <span className="mx-1 size-1.5 shrink-0 rounded-full bg-brand" />}
                <EntryMenu a={a} tight />
              </div>
            </RowMenu>
            {open && (
              <>
                {props.creatingIn === p && <NameInput depth={depth + 1} folder={props.creatingFolder} onDone={props.onCreate} />}
                <Tree {...props} dir={p} depth={depth + 1} />
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

function Listing({
  dir,
  entries,
  host,
  onOpen,
  actions,
  fresh,
}: {
  dir: string;
  entries?: FsEntry[];
  host?: string;
  onOpen: (p: string, dir: boolean) => void;
  actions: (p: string, e: FsEntry) => EntryActions;
  fresh: (p: string, e: FsEntry) => boolean;
}) {
  const shown = useMemo(() => entries && arrange([...entries]), [entries]);
  if (!shown) return null;
  if (!shown.length) return <div className="py-16 text-center text-[13px] text-muted-foreground">{t("folder.empty")}</div>;
  return (
    <div className="py-1">
      {shown.map((e) => {
        const p = join(dir, e.name);
        const a = actions(p, e);
        return (
          <RowMenu key={p} a={a}>
            <div
              onClick={() => onOpen(p, e.dir)}
              draggable={!e.dir}
              onDragStart={(ev) => dragOut(ev, p, e, host)}
              className={cn(
                "group relative flex cursor-default items-center gap-2 px-4 py-1.5 text-[13px] hover:bg-accent/60 data-menu-open:bg-accent/60",
                isDrafts(e) && "text-muted-foreground",
              )}
            >
              <EntryIcon e={e} />
              <span className="min-w-0 flex-1 truncate">{e.name}</span>
              {fresh(p, e) && <span className="size-1.5 shrink-0 rounded-full bg-brand" />}
              {!e.dir && <span className="w-10 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{ago(e.mtime)}</span>}
              {!e.dir && <span className="w-16 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{fmtSize(e.size)}</span>}
              <EntryMenu a={a} />
            </div>
          </RowMenu>
        );
      })}
    </div>
  );
}

/**
 * The selected file: Markdown editable, the rest as the file viewer draws it. A click on an image opens the lightbox
 * (zoom, pan), paging through the images beside it in the same folder: the preview here is only as big as its box.
 */
function FileView({ path, entry, siblings, host, lead }: { path: string; entry: FsEntry; siblings?: FsEntry[]; host?: string; lead?: ReactNode }) {
  const stat = useMemo<FileStat>(
    () => ({ path, name: entry.name, dir: false, size: entry.size, mtime: entry.mtime, mime: entry.mime || "application/octet-stream", host }),
    [path, entry.name, entry.size, entry.mtime, entry.mime, host],
  );
  if (isMd(entry.name)) return <MdFile path={path} mtime={entry.mtime} host={host} lead={lead} />;
  const content = <FileContent key={`${entry.mtime}-${entry.size}`} stat={stat} fill />;
  if (!entry.mime?.startsWith("image/")) return content;
  const zoom = (e: { target: EventTarget }) => {
    if (!(e.target instanceof HTMLImageElement)) return;
    const dir = parentOf(path);
    const images = (siblings ?? [entry]).filter((s) => !s.dir && s.mime?.startsWith("image/"));
    // A file on another computer can't open in this computer's viewer: no path then
    const items = images.map((s) => {
      const p = join(dir, s.name);
      return { url: `${fileRawURL(p, false, host)}&v=${s.mtime}-${s.size}`, alt: s.name, path: host ? undefined : p };
    });
    openLightbox(
      items,
      Math.max(
        0,
        images.findIndex((s) => s.name === entry.name),
      ),
      e.target,
    );
  };
  return (
    <div onClick={zoom} className="h-full [&_img]:cursor-zoom-in">
      {content}
    </div>
  );
}

const FRONT = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

const SAVE_MS = 500;
const RETRY_MS = 5000;

/** Edits not on disk yet, by file: the text and the version (sha256) it was typed over. */
const unsaved = {
  key: (file: string) => `gerdr.folder.unsaved:${file}`,
  get(file: string): { text: string; sha: string } | null {
    try {
      return JSON.parse(localStorage.getItem(this.key(file)) ?? "null");
    } catch {
      return null;
    }
  },
  put(file: string, text: string, sha: string) {
    try {
      localStorage.setItem(this.key(file), JSON.stringify({ text, sha }));
    } catch (e) {
      console.warn("unsaved edits not kept", e); // storage full: still in the page, and still being retried
    }
  },
  drop(file: string) {
    localStorage.removeItem(this.key(file));
  },
};
/** The write under way for a file, for whoever opens it next: reading before it lands would show the old text. */
const writing = new Map<string, Promise<void>>();

type SaveState = "" | "dirty" | "saving" | "saved" | "failed" | "conflict";

/**
 * A Markdown file, rich text by default (MdEditor) or its source. The --- header (title, tags of copy to publish)
 * stays out of the rich editor, which would read it as a rule and a heading: kept as is and joined back on save,
 * edited in Source.
 *
 * Saved by itself, a moment after the last key and on leaving (a Save button lost what people forgot to save), and only
 * over the version it read (sha256): if the agent changed the file meanwhile, an unedited one just reloads, an edited
 * one asks. What could not be written yet (that question open, the connection down, the window closed mid-word) is
 * kept on this device (`unsaved`) and is there again when the file is next opened.
 *
 * `lead`: drawn first in the bar (the way back, on a narrow box).
 */
function MdFile({ path, mtime, host, lead }: { path: string; mtime: number; host?: string; lead?: ReactNode }) {
  const [mode, setMode] = useState<"rich" | "source">("rich");
  const [loaded, setLoaded] = useState<{ text: string; ver: number } | null>(null); // what the editor starts from
  const [state, setStateNow] = useState<SaveState>("");
  const stateRef = useRef<SaveState>("");
  const setState = (st: SaveState) => ((stateRef.current = st), setStateNow(st));
  const [err, setErr] = useState("");
  const file = `${host ?? ""}:${path}`;
  const text = useRef(""); // the whole file as edited
  const disk = useRef(""); // the whole file as last read or written; text differs = to be saved
  const sha = useRef("");
  const [barH, setBarH] = useState(33); // the sticky bar's height: MdEditor's toolbar sticks under it (--md-bar)
  const barRO = useRef<ResizeObserver | null>(null);
  const barRef = useCallback((el: HTMLDivElement | null) => {
    barRO.current?.disconnect();
    if (!el) return;
    barRO.current = new ResizeObserver(() => setBarH(el.offsetHeight));
    barRO.current.observe(el);
  }, []);
  // What the rich editor made of the text it was given: its Markdown is normalized, and that alone is no edit
  const given = useRef<{ md: string; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gone = useRef(false);

  // discard: the person chose the version on disk over their own
  const load = async (discard = false) => {
    const before = text.current;
    try {
      await writing.get(file);
      const st = await api.fileHash(path, host);
      const res = await fetch(`${fileRawURL(path, false, host)}&v=${st.mtime}-${st.size}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(res.statusText);
      const read = await res.text();
      if (gone.current) return;
      if (!discard && text.current !== before) return setState("conflict"); // typed while it was being read
      clearTimeout(timer.current);
      const kept = discard ? null : unsaved.get(file);
      const mine = kept && kept.text !== read ? kept : null;
      if (!mine) unsaved.drop(file);
      disk.current = read;
      text.current = mine?.text ?? read;
      sha.current = st.sha256 ?? "";
      given.current = null;
      setLoaded((old) => ({ text: text.current, ver: (old?.ver ?? 0) + 1 }));
      setErr("");
      setState(!mine ? "" : mine.sha === sha.current ? "dirty" : "conflict");
      if (mine && mine.sha === sha.current) void save();
    } catch (e) {
      if (!gone.current) setErr(t("folder.readFailed", { error: (e as Error).message }));
    }
  };

  // One write at a time, each over the version the last one left; typed during it = one more after it
  const save = async (force = false): Promise<void> => {
    clearTimeout(timer.current);
    const busy = writing.get(file);
    if (busy) {
      await busy;
      return save(force);
    }
    if (stateRef.current === "conflict" && !force) return;
    const now = text.current;
    if (now === disk.current && !force) return setState(stateRef.current && "saved");
    setState("saving");
    const write = (async () => {
      try {
        const r = await api.fsPut(path, now, force ? "*" : sha.current, host);
        sha.current = r.sha256;
        disk.current = now;
        if (text.current === now) {
          unsaved.drop(file);
          setState("saved");
        } else {
          setState("dirty");
          if (gone.current) unsaved.put(file, text.current, sha.current);
          else timer.current = setTimeout(() => void saveRef.current(), SAVE_MS);
        }
        if (force) toast.message(t("folder.overwritten"));
      } catch (e) {
        unsaved.put(file, text.current, sha.current);
        if (e instanceof ApiError && e.status === 412) return setState("conflict");
        setState("failed");
        if (gone.current) toast.error((e as Error).message);
        else timer.current = setTimeout(() => void saveRef.current(), RETRY_MS);
      }
    })();
    writing.set(file, write);
    await write;
    if (writing.get(file) === write) writing.delete(file);
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const edit = (next: string) => {
    if (next === text.current) return;
    text.current = next;
    // Not being written for now: keep every key
    if (stateRef.current === "conflict" || stateRef.current === "failed") unsaved.put(file, next, sha.current);
    if (stateRef.current === "conflict") return;
    if (stateRef.current !== "saving") setState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveRef.current(), SAVE_MS);
  };

  useEffect(() => {
    gone.current = false;
    void load();
    // Leaving with something unwritten: kept here first, as the page may be gone before the write is through
    const leave = () => {
      if (text.current === disk.current) return;
      unsaved.put(file, text.current, sha.current);
      void saveRef.current();
    };
    const hidden = () => document.visibilityState === "hidden" && leave();
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      gone.current = true;
      leave();
      clearTimeout(timer.current);
    };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  // Changed on disk (the listing's mtime moved): reload when untouched, ask when edited; our own save is no change
  const seen = useRef(mtime);
  useEffect(() => {
    if (mtime === seen.current) return;
    seen.current = mtime;
    void (async () => {
      await writing.get(file);
      const was = sha.current;
      const st = await api.fileHash(path, host);
      // Saved again since it was asked: that save checked the version itself, and moves the mtime once more
      if (gone.current || writing.has(file) || sha.current !== was || st.sha256 === was) return;
      if (text.current !== disk.current) {
        unsaved.put(file, text.current, sha.current);
        setState("conflict");
      } else void load();
    })().catch(() => {}); // deleted or unreachable: the listing says so
  }, [mtime]); // eslint-disable-line react-hooks/exhaustive-deps

  const front = loaded?.text.match(FRONT)?.[0] ?? "";
  const body = loaded ? loaded.text.slice(front.length) : "";
  const switchTo = (m: "rich" | "source") => {
    if (m === mode) return;
    given.current = null;
    setLoaded((old) => old && { ...old, text: text.current }); // the other one starts from what is typed, saved or not
    setMode(m);
  };

  if (err) return <div className="p-6 text-center text-[13px] text-muted-foreground">{err}</div>;
  if (!loaded) return null;
  return (
    <div
      className="flex min-h-full flex-col"
      style={{ "--md-bar": `${barH}px` } as CSSProperties}
      data-own-keys="meta+s ctrl+s"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "s") {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div ref={barRef} className="sticky top-0 z-20 shrink-0 bg-background">
        <div className="flex items-center gap-2 border-b px-4 py-1">
          {lead && <div className="flex min-w-0 flex-1">{lead}</div>}
          <div className={"flex shrink-0 rounded-md bg-muted p-0.5 text-[12px]"}>
            {(["rich", "source"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchTo(m)}
                className={cn("rounded-sm px-2 py-0.5 text-muted-foreground", mode === m && "bg-background text-foreground shadow-xs")}
              >
                {t(m === "rich" ? "folder.rich" : "folder.source")}
              </button>
            ))}
          </div>
          {!lead && <div className="flex-1" />}
          <span className={cn("shrink-0 text-[11px]", state === "failed" ? "text-bad" : "text-muted-foreground")}>
            {state === "conflict"
              ? t("folder.unsaved")
              : state === "failed"
                ? t("folder.saveFailed")
                : state === "saved"
                  ? t("folder.saved")
                  : state
                    ? t("folder.saving")
                    : ""}
          </span>
        </div>
        {state === "conflict" && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-warn/10 px-4 py-1.5 text-[12px]">
            <span>{t("folder.changedOutside")}</span>
            <div className="flex-1" />
            <Button size="sm" variant="outline" className="h-6 px-2 text-[12px]" onClick={() => void load(true)}>
              {t("folder.loadNew")}
            </Button>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px]" onClick={() => void save(true)}>
              {t("folder.keepMine")}
            </Button>
          </div>
        )}
      </div>
      {mode === "source" ? (
        <textarea
          key={`src-${loaded.ver}`}
          defaultValue={loaded.text}
          spellCheck={false}
          onChange={(e) => edit(e.target.value)}
          className="min-h-[60vh] w-full flex-1 resize-none bg-transparent p-4 font-mono text-[12.5px] leading-relaxed outline-none"
        />
      ) : (
        <>
          {front && (
            <pre
              title={t("folder.frontHint")}
              className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-[828px] overflow-x-auto rounded-md bg-muted/60 px-3 py-2 font-mono text-[11px] text-muted-foreground"
            >
              {front.trim()}
            </pre>
          )}
          <Suspense fallback={null}>
            <MdErrorBoundary>
              <MdEditor
                key={`rich-${loaded.ver}`}
                path={path}
                host={host}
                value={body}
                toolbar
                onReady={(ed) => (given.current = { md: ed.markdown().trimEnd(), text: text.current })}
                onChange={(md) => {
                  const was = given.current;
                  if (!was) return;
                  // Back to what it was given (undone): the file's own text, not its normalized form
                  if (md.trimEnd() === was.md) return edit(was.text);
                  edit((front ? front.replace(/\n*$/, "\n\n") : "") + (md.trim() ? md.replace(/\n*$/, "\n") : ""));
                }}
              />
            </MdErrorBoundary>
          </Suspense>
        </>
      )}
    </div>
  );
}

/** tiptap comes from esm.sh: if it fails to load, say so and leave Source usable. */
class MdErrorBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message };
  }
  componentDidCatch(e: Error, info: ErrorInfo) {
    console.error("md editor", e, info);
  }
  render() {
    if (this.state.error) return <div className="p-6 text-[13px] text-muted-foreground">{t("folder.mdLoadFailed", { error: this.state.error })}</div>;
    return this.props.children;
  }
}
