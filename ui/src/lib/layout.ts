// 布局模型：工作空间 → tab → pane 树（二叉分割）。纯函数，全部返回新对象。
import { edition, isEditionName } from "./edition";
import { t } from "./i18n";
import type { ChipSpot } from "./chipDrag";
// 结构和 herdr 一样（workspace / tab / pane），快捷键语义也照着它。

/**
 * sub：子 agent 的只读面板（不占 sessionId —— 那样「定位到会话」「关 pane 停掉这一轮」都会认错）。
 * term：终端。id 是服务端的终端（shell 跑在 gerdr 那边，关页面不断）；cwd 是开它时的目录，gerdr 重启过、
 * 终端没了的时候拿它重开一个。
 * file: a file opened beside the chat (⌥-click on a path, or its right-click menu), read-only like the file viewer.
 * path is absolute (resolved when it was opened), so the pane doesn't depend on which session's directory it came from.
 * folder: the path is an artifacts folder (components/folder/, docs/dev/ARTIFACTS.md), drawn as a tree with records;
 * session: whose folder it is (it may not exist yet, and its records are looked up by the session).
 * browser: a page of the project's own browser (components/browser/, docs/dev/BROWSER-PANE.md); tab is the backend's
 * page number (gerdr browser -t), unset until a page is opened in it. project: whose browser. url: where it last was,
 * to open again after Gerdr restarted (pages don't outlive the backend). fit: the page's size picked in its ⋯ menu,
 * on every device showing it (FLOAT_FITS; unset = auto, the pane's own size); a floating pane's is its box's instead.
 * panel: another panel's page drawn in this pane (components/PanelPane.tsx): key is the panel ("<project>/<name>"), path
 * where its page is (the panel's own router; kept so the pane comes back there). Lets a panel be used beside another
 * one's list without switching the whole screen to it (the person, 2026-12-08: 切了面板之后整个任务我就看不了了).
 */
export type PaneLeaf = {
  type: "pane";
  id: string;
  sessionId?: string;
  /**
   * host: the computer it will run on (docs/dev/MULTIHOST.md); unset = this one. mode / config: picked on the page for
   * the start under way, so a page drawn again after it failed still has them. picked: the folder is that start's too,
   * not the one of the pane it was opened from
   */
  draft?: { agent?: string; cwd?: string; host?: string; plugins?: string[]; mode?: string; config?: Record<string, string>; picked?: boolean };
  sub?: { sessionId: string; toolCallId: string; title?: string };
  term?: { id: string; cwd: string };
  /** host: on another computer (docs/dev/MULTIHOST.md) */
  file?: { path: string; host?: string; folder?: boolean; session?: string };
  browser?: { project: string; tab?: number; url?: string; fit?: FloatFit };
  panel?: PanelView;
  /**
   * The section or tile it was opened from (its slot id, core/sections.tsx), when it was: opening that one again
   * shows this pane, wherever its page went since, instead of a new one at its page (lib/actions/panelViews.ts
   * openFromBlock).
   */
  block?: string;
  /**
   * The page drawn in a screen piece that opened this (core useOpenPage in a Section's or an Assistant's page; an article
   * picked in the 内容 list): lib/shownPieces pagePiece, the panel and that page. While a piece on screen draws that
   * page it is the pane's way back, so lists leave the pane out.
   */
  from?: string;
};
/**
 * A panel's page (PaneLeaf.panel). path unset = the panel's home page. chat: the conversation the page asked to show
 * (its bridge's openChat / ask), drawn in a column of the pane where its own page has the panel agent's.
 */
/**
 * chat: a conversation its page asked to show beside it; assistant: the panel's own agent over it, a phone only (PanelPane);
 * home: the page it was opened at (unset: "/"), where its back button goes once its page has moved on.
 */
/**
 * title: what the page itself calls what it shows (core usePageTitle: an article's name), for the pane's head, its row
 * and its tab; the panel's name and part are the fallback. Dropped when the page moves to another path.
 */
/**
 * session: a conversation the panel's list shows in this pane in place of the list (core CodeView in another panel's
 * split, docs/dev/OWNERSHIP.md rule 3). Part of where the pane is, like path: a step for back / forward (actions/nav.ts).
 */
export type PanelView = { key: string; path?: string; chat?: string; assistant?: boolean; home?: string; title?: string; session?: string };
/**
 * The state of a piece a panel's code puts on the screen (core Section, Tile, PanelPart, Browser; the right column),
 * by its slot id (core useSlotId: the panel and the piece's id): path, the page of a panel's part after its own router
 * moved; tab / url, the page of a browser; height / folded, how the person left a section; width, the right column's.
 * Kept in the layout, not the code: it changes as the person works, and it must be the same on every device (a browser
 * page opened on one is the one the others show; server/browserpanes.go keeps it open while a piece shows it).
 */
export type SlotState = { path?: string; tab?: number; url?: string; height?: number; folded?: boolean; width?: number };
export type PaneSplit = { type: "split"; id: string; dir: "row" | "col"; ratio: number; a: PaneNode; b: PaneNode };
export type PaneNode = PaneLeaf | PaneSplit;

/**
 * float: panes lifted out of the split (picture-in-picture), each with its box as fractions of the tab. A floating pane
 * stays in `root` where it was, so docking it puts it back in place; the split is laid out without it (dockedRoot).
 * At least one pane stays docked (floatable).
 */
/** pw: the shown page's width in CSS px (the box's size; its height follows from the fit's shape), unset = the fit's
 *  default. x / y / w / h stay fractions of the tab (where it is; the backend's pane rect reads w / h). */
/** min: folded to a chip at the box's corner (minimizePane); docked: it was a docked pane when minimized, so the chip
 *  puts it back in the split rather than opening a floating box (asked for); chip: where the user dragged that chip
 *  (lib/chipDrag.ts), unset = the tab's top right corner; unchipped: the box was last opened from its chip, not lifted
 *  out of the split, so its bar's button folds it again instead of docking it (Panes.tsx FloatButton) */
export type FloatBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  fit?: FloatFit;
  pw?: number;
  min?: boolean;
  docked?: boolean;
  chip?: ChipSpot;
  unchipped?: boolean;
};
/**
 * A floating Browser pane's page is laid out at a fixed size, one of these (picked in its ⋯ menu, a desktop by default),
 * and the box keeps that shape: shrunk to the box's size, sites switched to their phone layout. The box's h follows
 * from its w (Panes.tsx FloatPane); the stills are scaled down from the page.
 */
export type FloatFit = "pc" | "pad" | "mobile";
// pw: the range the shown page's width keeps to, [smallest, default, largest] in CSS px. Free, a phone box kept the
// width it had as a desktop one and its height ran the tab's whole height (user report); smaller than this the
// stills can't be read, larger it isn't a corner view any more
// device: the page is also that device to sites (user agent, client hints; chromeext phone.go fitUA), reloaded when it
// changes: the size alone left sites that pick their page by the user agent sending the desktop one (asked for)
// The default is the smallest: a floating browser is mostly watched in a corner, the user enlarges it when needed (asked for)
export const FLOAT_FITS: Record<FloatFit, { w: number; h: number; mobile: boolean; device?: string; pw: [number, number, number] }> = {
  pc: { w: 1280, h: 800, mobile: false, pw: [320, 320, 720] },
  pad: { w: 820, h: 1180, mobile: true, device: "tablet", pw: [240, 240, 460] },
  mobile: { w: 390, h: 844, mobile: true, device: "phone", pw: [170, 170, 300] },
};
// A floating Browser box (Code's FloatPane, a panel's PanelFloat) below this share of its fit's largest page width:
// too small to hit what you mean, so its page only shows and a press anywhere moves it (asked for)
export const FLOAT_OPERABLE = 0.6;
/** A floating box's edges and corners, each resizing it at its shape. */
export type FloatEdge = { l?: boolean; r?: boolean; t?: boolean; b?: boolean };
// On a touch screen (pointer-coarse) the sides, bottom and bottom corners are a finger wide (asked for: 6px couldn't be
// hit on a tablet). The top stays thin and the sides start below the title bar, so its buttons (⋯, close) and its drag
// keep their room; the bar's move covers what a top edge would do.
// prettier-ignore
export const FLOAT_EDGES: { e: FloatEdge; cls: string }[] = [
  { e: { l: true }, cls: "inset-y-2 left-0 w-1.5 cursor-ew-resize pointer-coarse:top-12 pointer-coarse:bottom-8 pointer-coarse:w-4" },
  { e: { r: true }, cls: "inset-y-2 right-0 w-1.5 cursor-ew-resize pointer-coarse:top-12 pointer-coarse:bottom-8 pointer-coarse:w-4" },
  { e: { t: true }, cls: "inset-x-2 top-0 h-1.5 cursor-ns-resize" },
  { e: { b: true }, cls: "inset-x-2 bottom-0 h-1.5 cursor-ns-resize pointer-coarse:inset-x-8 pointer-coarse:h-4" },
  { e: { l: true, t: true }, cls: "left-0 top-0 size-3 cursor-nwse-resize" },
  { e: { r: true, b: true }, cls: "right-0 bottom-0 size-3 cursor-nwse-resize pointer-coarse:size-8" },
  { e: { r: true, t: true }, cls: "right-0 top-0 size-3 cursor-nesw-resize" },
  { e: { l: true, b: true }, cls: "left-0 bottom-0 size-3 cursor-nesw-resize pointer-coarse:size-8" },
];

export const fitOf = (b: FloatBox): FloatFit => (b.fit && b.fit in FLOAT_FITS ? b.fit : "pc");
export type Tab = { id: string; name?: string; root: PaneNode; focus: string; zoom?: string; float?: Record<string, FloatBox> };
/** space: which session (see Space below) it belongs to; unset = the default one. */
/**
 * rows / pins: where the sidebar lists a pane, see sideRows. Only the list; the screen doesn't follow it. rows: panes
 * moved here from another workspace's group (unordered, they sort with the rest); pins: panes kept at the top of this
 * group, in this order. rows used to hold the whole group's hand-made order; such old lists just mean "listed here".
 * muted: do not disturb. Its agents still show their own state on their rows, but nothing goes up from them: no dot or
 * "waiting" count on the group or the project, no joining "active" on their own, no system / inbox / Android notification,
 * not in the dock badge or next-needs-you (mutedSession). The server reads it too (internal/server/spaces.go MutedSessions).
 */
export type Workspace = {
  id: string;
  name: string;
  cwd?: string;
  tabs: Tab[];
  activeTab: string;
  lastTab?: string;
  space?: string;
  rows?: string[];
  pins?: string[];
  muted?: true;
};
/**
 * Space = herdr's "session": an isolated set of workspaces. The UI shows one at a time (the one the active workspace is in),
 * and agents in different spaces can't see or message each other through `gerdr session …` (cmd/gerdr/session.go,
 * server.SessionSpaces). Called "session" in the UI like herdr; "space" in code because "session" already means a conversation.
 * Workspaces stay in one flat list (everything that walks the whole layout — shutting agents down when no pane shows them,
 * locating a session — keeps working); views filter by space. active：switching back lands on the workspace you left.
 */
/** renamed: the name was changed after creation; the id (address, directory) stays, and nameSpaceIds leaves it alone. */
/** icon / color: its face on the rail, the same values a panel's icon takes (IconPicker); none = its initials. */
/** paused: nothing wakes its agents by itself until resumed (internal/server/pause.go reads it). */
export type Space = { id: string; name: string; active?: string; renamed?: true; icon?: string; color?: string; paused?: true };
/** slots: the state of the sidebar blocks shown over this layout (SlotState), by block id. */
export type Layout = { version: 1; workspaces: Workspace[]; active: string; lastActive?: string; spaces?: Space[]; slots?: Record<string, SlotState> };

export const DEFAULT_SPACE = "default";

export const rid = (p: string) => `${p}${Math.random().toString(36).slice(2, 9)}`;

export function newPane(draft?: PaneLeaf["draft"], sessionId?: string): PaneLeaf {
  return { type: "pane", id: rid("p"), draft, sessionId };
}

export function newTab(draft?: PaneLeaf["draft"], sessionId?: string, name?: string): Tab {
  const p = newPane(draft, sessionId);
  return { id: rid("t"), root: p, focus: p.id, name };
}

export function newWorkspace(name: string, cwd?: string): Workspace {
  const t = newTab(cwd ? { cwd } : undefined);
  return { id: rid("w"), name, cwd, tabs: [t], activeTab: t.id };
}

export function defaultLayout(): Layout {
  const w = newWorkspace("default");
  return { version: 1, workspaces: [w], active: w.id };
}

export function validLayout(x: any): x is Layout {
  return x && x.version === 1 && Array.isArray(x.workspaces) && x.workspaces.length > 0;
}

// ---- spaces ----

export const spaceOf = (w: Workspace) => w.space || DEFAULT_SPACE;

// A project's id is the name it was created with: the address (/<name>) and its Work directory (projects/<name>/work) are
// named after it, so closing a project and creating one with the same name later finds its Work again. Renaming only
// changes the name shown (Space.renamed): moving the directory would cut off its Work agent's conversations (Claude Code
// files them by working directory) and anything running in it.
const RESERVED = new Set(["work", "api", "auth", "rescue", "ws", "mcp-oauth", "_ui", "_esm", "projects"]);

/** Why `name` can't be a new project's name ("" = it can). */
export function projectNameError(l: Layout, name: string): string {
  const n = name.trim();
  if (!n) return t("layout.nameEmpty");
  if ([...n].length > 64) return t("layout.nameTooLong");
  if (/[/\\.\x00-\x1f]/.test(n)) return t("layout.nameBadChars");
  if (RESERVED.has(n.toLowerCase())) return t("layout.nameReserved", { name: n });
  // Case-insensitive: on macOS / Windows "abc" and "ABC" would be the same Work directory
  const same = spaceList(l).find((s) => s.id.toLowerCase() === n.toLowerCase());
  if (same) return same.name === same.id ? t("layout.nameTaken", { name: same.id }) : t("layout.nameTakenById", { name: same.name, id: same.id });
  return spaceNameTaken(l, n);
}

/** Why `name` can't be the name shown for a project ("" = it can); `self` is the project being renamed. */
export function spaceNameError(l: Layout, name: string, self: string): string {
  const n = name.trim();
  if (!n) return t("layout.nameEmpty");
  if ([...n].length > 64) return t("layout.nameTooLong");
  return spaceNameTaken(l, n, self);
}

function spaceNameTaken(l: Layout, n: string, self?: string): string {
  const same = spaceList(l).find((s) => s.id !== self && s.name.toLowerCase() === n.toLowerCase());
  return same ? t("layout.nameTaken", { name: same.name }) : "";
}

/** Projects made before ids were names (random ids like s236q0e1) get their name as id; a clash or a bad character gets fixed up. */
export function nameSpaceIds(l: Layout): Layout {
  const spaces = l.spaces ?? [];
  const named = (s: Space) => s.id === s.name || s.id === DEFAULT_SPACE || s.renamed;
  if (spaces.every(named)) return l;
  const taken = new Set(spaces.filter(named).map((s) => s.id.toLowerCase()));
  const ids = new Map<string, string>();
  for (const s of spaces) {
    if (named(s)) continue;
    const base =
      s.name
        .trim()
        .replace(/[/\\.\x00-\x1f]/g, "-")
        .slice(0, 60) || "project";
    let id = RESERVED.has(base.toLowerCase()) ? base + "-1" : base;
    for (let i = 2; taken.has(id.toLowerCase()); i++) id = `${base} ${i}`;
    taken.add(id.toLowerCase());
    ids.set(s.id, id);
  }
  const map = (id?: string) => (id && ids.get(id)) || id;
  return {
    ...l,
    spaces: spaces.map((s) => (ids.has(s.id) ? { ...s, id: ids.get(s.id)!, name: ids.get(s.id)! } : s)),
    workspaces: l.workspaces.map((w) => (w.space && ids.has(w.space) ? { ...w, space: map(w.space) } : w)),
  };
}

/** All spaces, in order: the stored list, plus the default one and any a workspace points at that the list lacks (old / hand-edited layouts). */
export function spaceList(l: Layout): Space[] {
  const out = [...(l.spaces ?? [])];
  const has = (id: string) => out.some((s) => s.id === id);
  // An edition's one project is the product itself. Its name may have been stored (any change to the projects stores
  // them all), in the language of then: still the product, unless the person named it.
  const main = edition?.name ?? "default";
  const at = out.findIndex((s) => s.id === DEFAULT_SPACE);
  if (at < 0) out.unshift({ id: DEFAULT_SPACE, name: main });
  else if (out[at].name !== main && isEditionName(out[at].name)) out[at] = { ...out[at], name: main };
  for (const w of l.workspaces) if (!has(spaceOf(w))) out.push({ id: spaceOf(w), name: spaceOf(w) });
  return out;
}

/** A project's short label for its chip (the rail, inbox cards): the initials of its first two words, a short name as is, else its first letter. */
export function spaceInitials(name: string) {
  const words = name.split(/[\s\-_./]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if ([...name].length <= 2) return name;
  return [...name][0].toUpperCase();
}

/** The space being shown: the one the active workspace is in. */
export const currentSpace = (l: Layout) => spaceOf(activeWs(l));

export const spaceWorkspaces = (l: Layout, space = currentSpace(l)) => l.workspaces.filter((w) => spaceOf(w) === space);

// ---- 查找 ----

export function leaves(n: PaneNode): PaneLeaf[] {
  return n.type === "pane" ? [n] : [...leaves(n.a), ...leaves(n.b)];
}

/**
 * 手机上画哪一部分：上下分屏照画，左右分屏只留焦点在的那一边 —— 三四百 px 宽再劈两半，对话和输入框都读不了；
 * 竖着劈两半还各有一整行宽，开着终端看着 agent 跑正合适。只是换个看法，不改布局（布局存服务端、和桌面共用）。
 */
export function phoneRoot(tab: Tab): PaneNode {
  const has = (n: PaneNode): boolean => (n.type === "pane" ? n.id === tab.focus : has(n.a) || has(n.b));
  const walk = (n: PaneNode): PaneNode => {
    if (n.type === "pane") return n;
    if (n.dir === "col") return { ...n, a: walk(n.a), b: walk(n.b) };
    return walk(has(n.b) ? n.b : n.a); // 焦点不在这棵里（坏数据）就取左边
  };
  return walk(tab.root);
}

/** The floating panes of a tab that are still in it. */
export function floating(tab: Tab): PaneLeaf[] {
  const f = tab.float;
  return f ? leaves(tab.root).filter((p) => f[p.id]) : [];
}

/** The split without its floating panes (what the tab lays out); null when nothing would be left (bad data). */
export function dockedRoot(tab: Tab): PaneNode | null {
  const f = tab.float;
  if (!f) return tab.root;
  const rm = (n: PaneNode): PaneNode | null => {
    if (n.type === "pane") return f[n.id] ? null : n;
    const a = rm(n.a);
    const b = rm(n.b);
    if (!a) return b;
    if (!b) return a;
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  return rm(tab.root);
}

/**
 * Whether paneId can float: a Browser pane (only those for now: a page to keep an eye on while working beside it),
 * docked, with another pane staying docked. The backend's setFloat (server/layoutapi.go) has the same rule.
 */
export function floatable(tab: Tab, paneId: string): boolean {
  const d = dockedRoot(tab);
  return (
    !!d &&
    d.type === "split" &&
    leaves(d).some((p) => p.id === paneId && !!p.browser) &&
    // not over another docked Browser pane: its page would cover this one (dockFloatsUnderBrowsers)
    !leaves(d).some((p) => p.id !== paneId && !!p.browser)
  );
}

const clampBox = (b: FloatBox): FloatBox => {
  const w = Math.min(1, Math.max(0.15, b.w));
  const h = Math.min(1, Math.max(0.15, b.h));
  return { ...b, w, h, x: Math.min(1 - w, Math.max(0, b.x)), y: Math.min(1 - h, Math.max(0, b.y)) };
};

/** Float a pane (default: the bottom right corner, about a third of the tab) or dock it back where it was. */
export function toggleFloat(tab: Tab, paneId: string): Tab {
  if (tab.float?.[paneId]) {
    const { [paneId]: _, ...rest } = tab.float;
    return { ...tab, float: Object.keys(rest).length ? rest : undefined, focus: paneId };
  }
  if (!floatable(tab, paneId)) return tab;
  // In the top corner on the side the pane was docked (asked for: one on the right floated to the bottom). x = 1 is
  // the right edge: FloatPane pulls the box in by its real width (from its fit), which clampBox doesn't know. Each
  // next one a little lower, so they don't stack exactly
  const n = Object.keys(tab.float ?? {}).length;
  const r = rects(tab.root).get(paneId);
  const right = !r || r.x + r.w / 2 >= 0.5;
  const box = { ...clampBox({ w: 0.4, h: 0.45, x: 0, y: n * 0.04 }), x: right ? 1 : 0 };
  return { ...tab, float: { ...tab.float, [paneId]: box }, focus: paneId, zoom: tab.zoom === paneId ? undefined : tab.zoom };
}

/**
 * Fold a Browser pane to a chip in its tab's corner: floated first when docked (the split closes over it), so the same
 * rules apply (floatable). The backend's pane.minimize does the same (server/layoutapi.go).
 */
export function minimizeFloat(tab: Tab, paneId: string): Tab {
  const wasDocked = !tab.float?.[paneId];
  const t = wasDocked ? toggleFloat(tab, paneId) : tab;
  const b = t.float?.[paneId];
  if (!b) return tab;
  // the keys go to a pane that shows: the first docked one
  const focus = t.focus === paneId ? (leaves(dockedRoot(t) ?? t.root).find((p) => !t.float?.[p.id])?.id ?? t.focus) : t.focus;
  return { ...t, focus, float: { ...t.float, [paneId]: { ...b, min: true, ...(wasDocked && { docked: true }) } } };
}

/** Unfold a minimized pane: back in the split if it was docked, else its floating box again, where it was. */
export function restoreFloat(tab: Tab, paneId: string): Tab {
  const b = tab.float?.[paneId];
  if (!b?.min) return tab;
  if (b.docked) return toggleFloat(tab, paneId);
  const { min: _, docked: __, ...rest } = b;
  return { ...tab, float: { ...tab.float, [paneId]: { ...rest, unchipped: true } }, focus: paneId };
}

export function setFloatFit(tab: Tab, paneId: string, fit: FloatFit): Tab {
  const b = tab.float?.[paneId];
  if (!b) return tab;
  // the new fit's default size: a width kept from another shape is a different size altogether
  const { pw: _, ...rest } = b;
  return { ...tab, float: { ...tab.float, [paneId]: { ...rest, fit } } };
}

export function setFloatBox(tab: Tab, paneId: string, box: FloatBox): Tab {
  if (!tab.float?.[paneId]) return tab;
  return { ...tab, float: { ...tab.float, [paneId]: clampBox(box) } };
}

/**
 * No floating Browser pane in a tab with a docked one: the docked one's page (the App's, a window drawn over the UI)
 * covered the floating box. A floating pane there is docked back, whatever put a docked Browser pane in its tab (a
 * split, the new-session screen's button, a drag, an agent's layout call): kept on every layout change in one place
 * (setLayout here, ApplyLayout on the server), not at each way in (asked for). Several docked Browser panes in a tab
 * are fine, as are several floating ones (a floating one shows pictures, drawn by us); floatable won't float one over
 * a docked one.
 */
export function dockFloatsUnderBrowsers(l: Layout): Layout {
  let out = l;
  for (const w of l.workspaces)
    for (const t of w.tabs) {
      const f = t.float;
      if (!f) continue;
      const ls = leaves(t.root);
      if (!ls.some((p) => p.browser && !f[p.id])) continue;
      const rest = Object.fromEntries(Object.entries(f).filter(([id]) => !ls.find((p) => p.id === id)?.browser));
      out = updateTab(out, t.id, (x) => ({ ...x, float: Object.keys(rest).length ? rest : undefined }));
    }
  return out;
}

export function findLeaf(n: PaneNode, id: string): PaneLeaf | undefined {
  return leaves(n).find((l) => l.id === id);
}

export function activeWs(l: Layout): Workspace {
  return l.workspaces.find((w) => w.id === l.active) ?? l.workspaces[0];
}

export function activeTab(l: Layout): Tab {
  const w = activeWs(l);
  return w.tabs.find((t) => t.id === w.activeTab) ?? w.tabs[0];
}

/** A sidebar row: one pane, with the workspace and tab it really lives in (clicking it goes there). pinned: in its group's pins. */
export type SideRow = { ws: Workspace; tab: Tab; pane: PaneLeaf; pinned?: boolean };

/** What sideRows needs to know about a session to sort by activity; SessionSummary fits. */
type Activity = { updatedAt: number; turn?: { startedAt: number } };

/**
 * When a pane last moved, for the sidebar's order. A running turn counts from when it started (you sent it), not its
 * latest output: rows only move when you send and when a turn ends, so a row doesn't slip away while you reach for it.
 * A new conversation not started yet is newest (just opened); a subagent's pane goes by its session; a terminal / file /
 * browser by the agent in its tab, else last.
 */
function rowTime(tab: Tab, pane: PaneLeaf, sessions: Record<string, Activity | undefined>): number {
  const at = (id?: string) => {
    const s = id ? sessions[id] : undefined;
    return s ? (s.turn?.startedAt ?? s.updatedAt) : undefined;
  };
  if (pane.sessionId) return at(pane.sessionId) ?? -Infinity;
  if (pane.sub) return at(pane.sub.sessionId) ?? -Infinity;
  if (!pane.term && !pane.file && !pane.browser && !pane.panel) return Infinity;
  const near = leaves(tab.root)
    .map((p) => at(p.sessionId))
    .filter((x) => x != null);
  return near.length ? Math.max(...near) : -Infinity;
}

/**
 * The sidebar's groups: the panes each of a project's workspaces lists. A pane is listed in the group that pinned it
 * (`pins`) or that it was dragged to (`rows`), the first one claiming it, else under its own tab's workspace. Each group
 * shows its pins first, in their order, then the rest, last moved first (rowTime; without `sessions`, in tab order).
 * Decoupled from the screen (asked for): the panes of one split can sit in different groups.
 */
export function sideRows(l: Layout, space = currentSpace(l), sessions?: Record<string, Activity | undefined>): Map<string, SideRow[]> {
  const wss = spaceWorkspaces(l, space);
  const byPane = new Map<string, SideRow>();
  for (const ws of wss) for (const tab of ws.tabs) for (const pane of leaves(tab.root)) byPane.set(pane.id, { ws, tab, pane });
  const pinned = new Map<string, SideRow[]>();
  const rest = new Map<string, SideRow[]>(wss.map((g) => [g.id, []]));
  const claimed = new Set<string>();
  for (const g of wss) {
    const rows: SideRow[] = [];
    for (const id of g.pins ?? []) {
      const r = byPane.get(id);
      if (r && !claimed.has(id)) (claimed.add(id), rows.push({ ...r, pinned: true }));
    }
    pinned.set(g.id, rows);
  }
  for (const g of wss)
    for (const id of g.rows ?? []) {
      const r = byPane.get(id);
      if (r && !claimed.has(id)) (claimed.add(id), rest.get(g.id)!.push(r));
    }
  for (const r of byPane.values()) if (!claimed.has(r.pane.id)) rest.get(r.ws.id)!.push(r);
  const out = new Map<string, SideRow[]>();
  for (const g of wss) {
    let rs = rest.get(g.id)!;
    if (sessions) {
      const time = new Map(rs.map((r) => [r.pane.id, rowTime(r.tab, r.pane, sessions)]));
      // Ties (two terminals with no agent beside them) keep tab order: sort is stable
      rs = [...rs].sort((a, b) => {
        const x = time.get(a.pane.id)!,
          y = time.get(b.pane.id)!;
        return x === y ? 0 : x < y ? 1 : -1;
      });
    }
    out.set(g.id, [...pinned.get(g.id)!, ...rs]);
  }
  return out;
}

export function allLeaves(l: Layout): { ws: Workspace; tab: Tab; pane: PaneLeaf }[] {
  const out: { ws: Workspace; tab: Tab; pane: PaneLeaf }[] = [];
  for (const ws of l.workspaces) for (const tab of ws.tabs) for (const pane of leaves(tab.root)) out.push({ ws, tab, pane });
  return out;
}

/** 某个会话在布局里的位置（第一个）。 */
/** The project (space) of the workspace holding a pane; the current one when the pane isn't found. */
export function paneSpace(l: Layout, paneId: string): string {
  const hit = allLeaves(l).find((x) => x.pane.id === paneId);
  return hit ? spaceOf(hit.ws) : currentSpace(l);
}

export function locateSession(l: Layout, sessionId: string) {
  return allLeaves(l).find((x) => x.pane.sessionId === sessionId);
}

/** The session sits in a muted (do-not-disturb) group: its state doesn't go up anywhere (Workspace.muted). */
export function mutedSession(l: Layout, sessionId: string): boolean {
  return !!locateSession(l, sessionId)?.ws.muted;
}

// ---- 改树 ----

function mapNode(n: PaneNode, fn: (n: PaneNode) => PaneNode): PaneNode {
  const m = fn(n);
  if (m !== n) return m;
  if (n.type === "split") {
    const a = mapNode(n.a, fn);
    const b = mapNode(n.b, fn);
    if (a !== n.a || b !== n.b) return { ...n, a, b };
  }
  return n;
}

export function updateTab(l: Layout, tabId: string, fn: (t: Tab) => Tab): Layout {
  return {
    ...l,
    workspaces: l.workspaces.map((w) => (w.tabs.some((t) => t.id === tabId) ? { ...w, tabs: w.tabs.map((t) => (t.id === tabId ? fn(t) : t)) } : w)),
  };
}

export function updateWs(l: Layout, wsId: string, fn: (w: Workspace) => Workspace): Layout {
  return { ...l, workspaces: l.workspaces.map((w) => (w.id === wsId ? fn(w) : w)) };
}

export function setPane(l: Layout, paneId: string, patch: Partial<PaneLeaf>): Layout {
  return {
    ...l,
    workspaces: l.workspaces.map((w) => ({
      ...w,
      tabs: w.tabs.map((t) => ({ ...t, root: mapNode(t.root, (n) => (n.type === "pane" && n.id === paneId ? { ...n, ...patch } : n)) })),
    })),
  };
}

export function split(tab: Tab, paneId: string, dir: "row" | "col", fresh: PaneLeaf): Tab {
  const root = mapNode(tab.root, (n) => (n.type === "pane" && n.id === paneId ? { type: "split", id: rid("s"), dir, ratio: 0.5, a: n, b: fresh } : n));
  return { ...tab, root, focus: fresh.id, zoom: undefined };
}

/** 关掉一个 pane；返回 null 表示 tab 空了。 */
export function closePane(tab: Tab, paneId: string): Tab | null {
  if (tab.root.type === "pane") return tab.root.id === paneId ? null : tab;
  const rm = (n: PaneNode): PaneNode | null => {
    if (n.type === "pane") return n.id === paneId ? null : n;
    const a = rm(n.a);
    const b = rm(n.b);
    if (!a) return b;
    if (!b) return a;
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  const root = rm(tab.root);
  if (!root) return null;
  const ls = leaves(root);
  // 关的是焦点那个：焦点落到它前一个 pane（排在它左边 / 上面那个，一般就是从它分出来之前的那个），它是第一个才往后。
  // 原来一律回第一个 pane，开了一排分屏、关掉最右边那个时焦点跳到最左边，得再一路切回来（用户报的）。
  let focus = tab.focus;
  if (!ls.some((x) => x.id === focus)) {
    const old = leaves(tab.root);
    const i = old.findIndex((x) => x.id === paneId);
    focus = (old[i - 1] ?? old[i + 1] ?? ls[0]).id;
  }
  return { ...tab, root, focus, zoom: tab.zoom === paneId ? undefined : tab.zoom, float: keptFloat(tab.float, ls, paneId) };
}

/** A terminal or a Browser pane: something that only goes along with a conversation, never there for its own sake. */
const sidePane = (p: PaneLeaf) => !!p.term || !!p.browser;

/**
 * closePane, except that a pane which isn't a terminal / Browser pane leaving only those behind takes the whole tab
 * (null): the conversation was what they were open beside, and left alone the Browser pane filled the tab (the person,
 * 2026-12-07: a task moved to 已完成 closed its pane and an empty 项目浏览器 took its place). The caller kills the
 * terminals; a Browser pane gone from the layout closes its page (server/browserpanes.go).
 */
export function closePaneWithSides(tab: Tab, paneId: string): Tab | null {
  const gone = findLeaf(tab.root, paneId);
  const next = closePane(tab, paneId);
  if (!next || !gone || sidePane(gone)) return next;
  return leaves(next.root).every(sidePane) ? null : next;
}

/** The float boxes left after a pane closed: none when no pane would stay docked (the last docked one closed). */
function keptFloat(f: Tab["float"], ls: PaneLeaf[], gone: string): Tab["float"] {
  if (!f) return f;
  const { [gone]: _, ...rest } = f;
  if (!ls.some((p) => !rest[p.id])) return undefined;
  return Object.keys(rest).length ? rest : undefined;
}

/** A pane with nothing in it yet: the new-conversation page (NewSession). */
export const blankLeaf = (p: PaneLeaf) => !p.sessionId && !p.term && !p.sub && !p.file && !p.browser && !p.panel;

/**
 * The new-conversation page exists only while it is looked at: a blank pane that isn't in the active tab of the active
 * workspace goes (a split folds back, a tab closes); beside other panes on screen it stays (`keep`, setLayoutOf). An
 * empty tab left lying around was one more state with nothing in it (the person, 2026-12-06: 空 tab 导致多一个状态);
 * this way ⌘T and a split show the page right where the new thing will be, and leaving it unused leaves no trace, like
 * dismissing a dialog. Kept: a workspace's only tab when that page is all it holds (the workspace's own empty state),
 * and `keep` (a pane whose session is being created right now, so the conversation has a pane to land in; `looked`: the
 * pane is in the tab on screen). Run on every change made here (setLayoutOf), not on a layout pushed by another device.
 * Blanks already in the background are kept by the caller for the same reason.
 */
export function dropIdleBlanks(l: Layout, keep: (paneId: string, looked: boolean) => boolean): Layout {
  let changed = false;
  const workspaces = l.workspaces.map((w) => {
    let tabs = w.tabs;
    for (const t of w.tabs) {
      const looked = w.id === l.active && t.id === w.activeTab;
      let tab: Tab | null = t;
      for (const p of leaves(t.root)) {
        if (!tab || !blankLeaf(p) || (looked && tab.focus === p.id) || keep(p.id, looked)) continue;
        if (tabs.length === 1 && tab.root.type === "pane") continue;
        tab = closePane(tab, p.id);
      }
      if (tab === t) continue;
      tabs = tab ? tabs.map((x) => (x.id === t.id ? tab! : x)) : tabs.filter((x) => x.id !== t.id);
    }
    if (tabs === w.tabs) return w;
    changed = true;
    const has = (id?: string) => !!id && tabs.some((x) => x.id === id);
    const activeTab = has(w.activeTab) ? w.activeTab : has(w.lastTab) ? w.lastTab! : tabs[Math.max(0, w.tabs.findIndex((x) => x.id === w.activeTab) - 1)].id;
    return { ...w, tabs, activeTab, lastTab: has(w.lastTab) && w.lastTab !== activeTab ? w.lastTab : undefined };
  });
  return changed ? { ...l, workspaces } : l;
}

/** paneId 那个 pane 的父分割（它是根时没有）。 */
export function parentSplit(n: PaneNode, paneId: string): PaneSplit | undefined {
  if (n.type === "pane") return;
  if (n.a.id === paneId || n.b.id === paneId) return n;
  return parentSplit(n.a, paneId) ?? parentSplit(n.b, paneId);
}

/**
 * 把 leaf 贴回 nodeId 那个节点（pane 或一整个分割）旁边，方向、在哪边、比例照关之前的：撤销关 pane 用，
 * 原来的兄弟还在就能原样摆回去。找不到那个节点返回 null。
 */
export function insertBeside(tab: Tab, nodeId: string, leaf: PaneLeaf, dir: "row" | "col", first: boolean, ratio: number): Tab | null {
  let hit = false;
  const root = mapNode(tab.root, (n) => {
    if (n.id !== nodeId) return n;
    hit = true;
    return { type: "split", id: rid("s"), dir, ratio, a: first ? leaf : n, b: first ? n : leaf };
  });
  return hit ? { ...tab, root, zoom: undefined } : null;
}

export function setRatio(tab: Tab, splitId: string, ratio: number): Tab {
  const r = Math.min(0.9, Math.max(0.1, ratio));
  return { ...tab, root: mapNode(tab.root, (n) => (n.type === "split" && n.id === splitId ? { ...n, ratio: r } : n)) };
}

export type Side = "left" | "right" | "up" | "down";

/**
 * 把一棵子树 node 贴到 paneId 那个 pane 的 side 那边（各占一半）；paneId 不给 = 贴在整个 tab 的那一边。
 * 拖 tab 合并进别的 tab 用：node 是被拖的 tab 的整棵树，原样搬过来，里面的分屏比例都不变。焦点由调用方定。
 */
export function attach(tab: Tab, paneId: string | undefined, side: Side, node: PaneNode): Tab {
  const dir = side === "left" || side === "right" ? "row" : "col";
  const first = side === "left" || side === "up";
  const wrap = (n: PaneNode): PaneNode => ({ type: "split", id: rid("s"), dir, ratio: 0.5, a: first ? node : n, b: first ? n : node });
  const root = paneId ? mapNode(tab.root, (n) => (n.type === "pane" && n.id === paneId ? wrap(n) : n)) : wrap(tab.root);
  return { ...tab, root, zoom: undefined };
}

/** Where something dropped on a pane goes: split on one side of it, or in its place. */
export type DropSide = Side | "center";

/**
 * Put `node` where it was dropped in tab `tabId` (a pane, or the whole tab without one), focused. "center" takes pane
 * `paneId`'s place, and what was there becomes the next tab: only out of sight, still running and still in the list,
 * as merging loses nothing either. A blank one (the new-conversation page) just goes.
 */
export function place(l: Layout, to: { tabId: string; paneId?: string; side: DropSide }, node: PaneNode, focus: string): Layout {
  const { side } = to;
  if (side !== "center") return updateTab(l, to.tabId, (t) => ({ ...attach(t, to.paneId, side, node), focus }));
  return {
    ...l,
    workspaces: l.workspaces.map((w) => {
      const tab = w.tabs.find((t) => t.id === to.tabId);
      const old = tab && to.paneId ? findLeaf(tab.root, to.paneId) : undefined;
      if (!tab || !old) return w;
      const root = mapNode(tab.root, (n) => (n.type === "pane" && n.id === old.id ? node : n));
      const next: Tab = { ...tab, root, focus, zoom: undefined, float: keptFloat(tab.float, leaves(root), old.id) };
      const out: Tab[] = blankLeaf(old) ? [] : [{ id: rid("t"), root: old, focus: old.id }];
      return { ...w, tabs: w.tabs.flatMap((t) => (t.id === tab.id ? [next, ...out] : [t])) };
    }),
  };
}

/** Two panes of one tab trade places; the first keeps the focus. The splits keep their shape. */
export function swapPanes(tab: Tab, a: string, b: string): Tab {
  const pa = findLeaf(tab.root, a);
  const pb = findLeaf(tab.root, b);
  if (!pa || !pb || a === b) return tab;
  const root = mapNode(tab.root, (n) => (n.type !== "pane" ? n : n.id === a ? pb : n.id === b ? pa : n));
  let float = tab.float;
  if (float?.[a] || float?.[b]) {
    const { [a]: fa, [b]: fb, ...rest } = float;
    float = { ...rest, ...(fb ? { [a]: fb } : {}), ...(fa ? { [b]: fa } : {}) };
  }
  return { ...tab, root, focus: a, zoom: undefined, float };
}

// ---- 几何（方向键找邻居）----

export type Rect = { x: number; y: number; w: number; h: number };

export function rects(n: PaneNode, r: Rect = { x: 0, y: 0, w: 1, h: 1 }, out = new Map<string, Rect>()): Map<string, Rect> {
  if (n.type === "pane") {
    out.set(n.id, r);
    return out;
  }
  if (n.dir === "row") {
    rects(n.a, { ...r, w: r.w * n.ratio }, out);
    rects(n.b, { ...r, x: r.x + r.w * n.ratio, w: r.w * (1 - n.ratio) }, out);
  } else {
    rects(n.a, { ...r, h: r.h * n.ratio }, out);
    rects(n.b, { ...r, y: r.y + r.h * n.ratio, h: r.h * (1 - n.ratio) }, out);
  }
  return out;
}

export function neighbor(tab: Tab, dir: "left" | "right" | "up" | "down"): string | undefined {
  const rs = rects(tab.root);
  const cur = rs.get(tab.focus);
  if (!cur) return;
  const cx = cur.x + cur.w / 2;
  const cy = cur.y + cur.h / 2;
  let best: string | undefined;
  let bestScore = Infinity;
  const eps = 1e-6;
  for (const [id, r] of rs) {
    if (id === tab.focus) continue;
    let ok = false;
    let dist = 0;
    let overlap = 0;
    switch (dir) {
      case "left":
        ok = r.x + r.w <= cur.x + eps;
        dist = cur.x - (r.x + r.w);
        overlap = Math.min(cur.y + cur.h, r.y + r.h) - Math.max(cur.y, r.y);
        break;
      case "right":
        ok = r.x >= cur.x + cur.w - eps;
        dist = r.x - (cur.x + cur.w);
        overlap = Math.min(cur.y + cur.h, r.y + r.h) - Math.max(cur.y, r.y);
        break;
      case "up":
        ok = r.y + r.h <= cur.y + eps;
        dist = cur.y - (r.y + r.h);
        overlap = Math.min(cur.x + cur.w, r.x + r.w) - Math.max(cur.x, r.x);
        break;
      case "down":
        ok = r.y >= cur.y + cur.h - eps;
        dist = r.y - (cur.y + cur.h);
        overlap = Math.min(cur.x + cur.w, r.x + r.w) - Math.max(cur.x, r.x);
        break;
    }
    if (!ok || overlap <= eps) continue;
    // 先比距离，再比和当前 pane 中心的偏离（和 tmux 的直觉一致）。
    const off = dir === "left" || dir === "right" ? Math.abs(r.y + r.h / 2 - cy) : Math.abs(r.x + r.w / 2 - cx);
    const score = dist * 10 + off;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** 和某个方向的邻居交换位置（交换的是 pane 里装的东西，几何不动）。 */
export function swap(tab: Tab, dir: "left" | "right" | "up" | "down"): Tab {
  const other = neighbor(tab, dir);
  if (!other) return tab;
  const a = findLeaf(tab.root, tab.focus)!;
  const b = findLeaf(tab.root, other)!;
  const root = mapNode(tab.root, (n) => {
    if (n.type !== "pane") return n;
    if (n.id === a.id) return { ...b, id: a.id };
    if (n.id === b.id) return { ...a, id: b.id };
    return n;
  });
  return { ...tab, root, focus: b.id };
}

export function cycle(tab: Tab, delta: number): Tab {
  const ls = leaves(tab.root);
  const i = ls.findIndex((x) => x.id === tab.focus);
  const next = ls[(i + delta + ls.length) % ls.length];
  return { ...tab, focus: next.id, zoom: tab.zoom ? next.id : undefined };
}

/**
 * "Where you're looking": which workspace, which tab in each workspace, which pane each tab focuses / zooms.
 * Each client keeps its own (the host on A, a phone switches to B, the host doesn't follow: asked for), so a layout
 * saved by another client is taken for its structure while this part stays ours (withView); ours is kept in this
 * browser (gerdr.view, store/layoutSync.ts). The server's copy carries these fields too (from whoever saved last),
 * used only as a starting point by a client opening for the first time with nothing local.
 */
export type View = {
  active: string;
  lastActive?: string;
  ws: Record<string, { activeTab: string; lastTab?: string }>;
  tabs: Record<string, { focus: string; zoom?: string }>;
};

export function viewOf(l: Layout): View {
  const v: View = { active: l.active, lastActive: l.lastActive, ws: {}, tabs: {} };
  for (const w of l.workspaces) {
    v.ws[w.id] = { activeTab: w.activeTab, lastTab: w.lastTab };
    for (const t of w.tabs) v.tabs[t.id] = { focus: t.focus, zoom: t.zoom };
  }
  return v;
}

/** Shorten workspace names that an older slash-only basename saved as a full Windows path (name === cwd). */
function fixWindowsWorkspaceNames(l: Layout): Layout {
  let changed = false;
  const workspaces = l.workspaces.map((w) => {
    if (!w.cwd || !w.name.includes("\\")) return w;
    const strip = (p: string) => p.replace(/[\\/]+$/, "");
    if (strip(w.name) !== strip(w.cwd)) return w;
    const short = strip(w.cwd).split(/[\\/]/).pop() || w.name;
    if (short === w.name) return w;
    changed = true;
    return { ...w, name: short };
  });
  return changed ? { ...l, workspaces } : l;
}

/** 把 v 套到 l 上：v 里说的东西在 l 里还在才用，不在了（被别的端关掉了）就用 l 自己的。没变的部分原样返回同一个对象。 */
export function withView(l: Layout, v: View | null | undefined): Layout {
  l = fixWindowsWorkspaceNames(nameSpaceIds(l)); // every layout that comes in passes here (loaded at start / pushed by another device)
  if (!v) return l;
  const hasWs = (id?: string) => !!id && l.workspaces.some((w) => w.id === id);
  let changed = false;
  const workspaces = l.workspaces.map((w) => {
    const hasTab = (id?: string) => !!id && w.tabs.some((t) => t.id === id);
    let wsChanged = false;
    const tabs = w.tabs.map((t) => {
      const tv = v.tabs?.[t.id];
      if (!tv) return t;
      const focus = findLeaf(t.root, tv.focus) ? tv.focus : t.focus;
      const zoom = tv.zoom && findLeaf(t.root, tv.zoom) ? tv.zoom : undefined;
      if (focus === t.focus && zoom === t.zoom) return t;
      wsChanged = true;
      return { ...t, focus, zoom };
    });
    const wv = v.ws?.[w.id];
    const activeTab = wv && hasTab(wv.activeTab) ? wv.activeTab : w.activeTab;
    const lastTab = wv ? (hasTab(wv.lastTab) ? wv.lastTab : undefined) : w.lastTab;
    if (!wsChanged && activeTab === w.activeTab && lastTab === w.lastTab) return w;
    changed = true;
    return { ...w, tabs, activeTab, lastTab };
  });
  const active = hasWs(v.active) ? v.active : l.active;
  const lastActive = hasWs(v.lastActive) ? v.lastActive : l.lastActive;
  if (!changed && active === l.active && lastActive === l.lastActive) return l;
  return { ...l, workspaces, active, lastActive };
}
