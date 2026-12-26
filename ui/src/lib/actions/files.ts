import { toast } from "sonner";
import { api, ApiError } from "../api";
import { stripLineAnchor } from "../paths";
import { isPhone } from "../phone";
import { activeTab, currentSpace, leaves, rid, setPane, split, updateTab, type PaneLeaf } from "../layout";
import { codeLayout, get, set, setLayout } from "../store";
import { t } from "../i18n";
import { IS_MAC } from "../keys";
import { isNative, nativeOpenPath } from "../native";
import { pageOfFile } from "../panelFiles";
import { loadPanels, panelsOf } from "../panels";
import { openPanelView } from "./panelViews";

// ---- 文件 ----

let openSeq = 0;

/**
 * Open a path clicked in the chat. Asks as written first and only then without a line anchor: agents like to write
 * `a.md#L21` / `main.go:42`, which aren't part of the name, but `notes#1.md` is a valid file name, so it can't be
 * stripped up front. When it's slow (a network drive) and something else was clicked meanwhile, the late answer is
 * dropped instead of a viewer popping up out of nowhere.
 * beside: in a pane next to the focused one (⌥-click) instead of the viewer dialog; a phone shows one pane at a time,
 * so there it is the dialog anyway.
 * A file that is a page of one of the project's panels (ui.json "files": the 内容 panel's articles) opens as that page.
 * Agents name what they wrote by its path, and the viewer showed the raw Markdown, read-only, where the person expected
 * the article (2026-12-26).
 */
/**
 * host: the path is on another computer (a session running there, docs/dev/MULTIHOST.md).
 * alsoIn: another directory a relative path may be relative to, asked after cwd (a task session's folder: agents write
 * `报告/a.xlsx` relative to it while their cwd is a repository).
 */
export async function openPath(raw: string, cwd?: string, opts: { beside?: boolean; host?: string; alsoIn?: string } = {}) {
  const seq = ++openSeq;
  const beside = opts.beside && !isPhone();
  (document.activeElement as HTMLElement | null)?.blur?.(); // 手机上收键盘，不然查看器只露半截
  const tries: [string, string | undefined][] = [];
  const bare = stripLineAnchor(raw);
  const dirs = opts.alsoIn && isRelative(raw) ? [cwd, opts.alsoIn] : [cwd];
  for (const dir of dirs) {
    tries.push([raw, dir]);
    if (bare && bare !== raw) tries.push([bare, dir]);
  }
  let err: unknown;
  for (const [p, dir] of tries) {
    try {
      const stat = await api.fileStat(p, dir, opts.host);
      if (seq !== openSeq) return;
      if (stat.dir) {
        // In the App a folder on this computer can still be opened, just not here: offer the system's file manager.
        const local = isNative() && !opts.host;
        toast(t("actionsFiles.isDir", { path: stat.path }), {
          action: local
            ? { label: t(IS_MAC ? "actionsFiles.openFinder" : "actionsFiles.openExplorer"), onClick: () => nativeOpenPath(stat.path, undefined, false) }
            : undefined,
        });
        return;
      }
      const page = opts.host ? undefined : await panelPage(stat.path);
      if (seq !== openSeq) return;
      if (page) {
        set({ dialog: null }); // the picker or the viewer the path was clicked in
        const tab = activeTab(get().layout);
        openPanelView(page, beside ? { tabId: tab.id, paneId: tab.zoom ?? tab.focus, side: "right" } : undefined);
        return;
      }
      if (beside) openFilePane(stat.path, opts.host);
      else set({ dialog: { kind: "file", stat } });
      return;
    } catch (e) {
      // 写短了的路径对上好几个文件（服务端按后缀找的）：让人挑一个
      if (e instanceof ApiError && e.candidates?.length) {
        if (seq === openSeq) set({ dialog: { kind: "pickFile", path: p, candidates: e.candidates, beside, host: opts.host } });
        return;
      }
      err ??= e; // the cwd's "no such file", not the fallback's
    }
  }
  if (seq === openSeq) toast.error((err as Error)?.message ?? t("actionsFiles.openFailed"));
}

/** The page of a panel of the project on screen that file `path` (absolute) is, if it is one. */
async function panelPage(path: string) {
  const space = currentSpace(codeLayout());
  const panels =
    panelsOf(space) ??
    (await loadPanels(space)
      .then((c) => c.panels)
      .catch(() => []));
  const at = pageOfFile(path, panels);
  // Its home is where it was opened, as a page picked in a list (core useOpenPage): no ‹ to the panel's front page
  return at && { ...at, home: at.path };
}

/** Not rooted anywhere: `a/b.md`, not `/a`, `~/a`, `file://…` or `C:\a` */
export const isRelative = (p: string) => !/^(?:[/\\~]|file:|[A-Za-z]:[/\\])/.test(p);

/**
 * Show a file in a pane beside the focused one. A tab that already has a file pane reuses it (like an editor's side
 * group): ⌥-clicking down a list of paths swaps what that pane shows instead of splitting the chat ever thinner.
 * The file pane takes focus: the user asked to look at it, so that is where the highlight (and keys) should go.
 */
function openFilePane(path: string, host?: string) {
  const file = host ? { path, host } : { path };
  setLayout((l) => {
    const t = activeTab(l);
    const ls = leaves(t.root);
    const same = ls.find((p) => p.file?.path === path && p.file.host === host);
    if (same) return updateTab(l, t.id, (tab) => ({ ...tab, zoom: undefined, focus: same.id }));
    const old = ls.find((p) => p.file);
    if (old) return updateTab(setPane(l, old.id, { file }), t.id, (tab) => ({ ...tab, zoom: undefined, focus: old.id }));
    const fresh: PaneLeaf = { type: "pane", id: rid("p"), file };
    return updateTab(l, t.id, (tab) => ({ ...split(tab, tab.zoom ?? tab.focus, "row", fresh), focus: fresh.id }));
  });
}

/**
 * Show an artifacts folder beside the focused pane (docs/dev/ARTIFACTS.md). A tab that already shows one reuses that
 * pane, like files. by.session: that session's folder (it may not exist yet: the pane says so and offers to create it).
 */
export async function openFolderPane(by: { dir: string; session?: string }, host?: string) {
  const file = { path: by.dir, folder: true, ...(by.session ? { session: by.session } : {}), ...(host ? { host } : {}) };
  setLayout((l) => {
    const t = activeTab(l);
    const ls = leaves(t.root);
    const same = ls.find((p) => p.file?.folder && p.file.path === by.dir && p.file.host === host);
    if (same) return updateTab(l, t.id, (tab) => ({ ...tab, zoom: undefined, focus: same.id }));
    const old = ls.find((p) => p.file?.folder);
    if (old) return updateTab(setPane(l, old.id, { file }), t.id, (tab) => ({ ...tab, zoom: undefined, focus: old.id }));
    const fresh: PaneLeaf = { type: "pane", id: rid("p"), file };
    return updateTab(l, t.id, (tab) => ({ ...split(tab, tab.zoom ?? tab.focus, "row", fresh), focus: fresh.id }));
  });
}

/** A session's artifacts folder, beside it. id may be "<host>:<id>" (a session on another computer). */
export async function openArtifacts(sessionId: string) {
  const host = sessionId.includes(":") ? sessionId.slice(0, sessionId.indexOf(":")) : undefined;
  const id = host ? sessionId.slice(host.length + 1) : sessionId;
  try {
    const info = await api.artifacts({ session: id }, host);
    await openFolderPane({ dir: info.dir, session: id }, host);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
