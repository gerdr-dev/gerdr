import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError, isNetworkError, type InstallingPanel } from "@/lib/api";
import { CODE, useStore } from "@/lib/store";
import { parseParts, type PanelPart } from "@/lib/compose";
import { parseFilePages, type FilePages } from "@/lib/panelFiles";

/**
 * A project's panels (server work.Runner: its own Work, unless the user removed it, and the ones installed or added),
 * for the rail, Work mode and Settings → Panels. Fetched per project, again whenever the page's UIs change (a panel
 * added or removed is a mount added or removed: the "gerdr:ui" event) or something here changed them (panelsChanged).
 */
export type Panel = {
  key: string;
  /** "" for the project's own Work. */
  name: string;
  title: string;
  icon?: string;
  color?: string;
  /** Its author's icon, under the person's pick (icon / color above): what the picker's default goes back to. */
  own?: { icon?: string; color?: string };
  /** behind: commits waiting on its remote, as of the last check (server panelupdates.go); web: the remote as a page. */
  source: { git: boolean; remote?: string; dirty?: boolean; behind?: number; web?: string };
  /** Its folder on this computer (an older backend: none). */
  dir?: string;
  /** Folders of its user/ that are elsewhere: "user/notes" → absolute path. */
  links?: Record<string, string>;
  /**
   * The panel whose screen this one's is (ui.json "base", lib/compose.ts): picking it shows that screen, with what its
   * code adds. "" = Code's. Unset: a panel with a screen of its own.
   */
  base?: string;
  /** Pages it offers to other panels' code (config.parts, from its files: work.fileParts; core PanelPart, Section, Tile): what the layout tray lists. */
  parts?: PanelPart[];
  /**
   * Its assistant, where an Assistant section shows the agent of what is looked at (lib/looked.ts): ui.json "assistant",
   * a page of its own (the Superagent's secretary); unset, its Work agent, the column beside its page on its own
   * screen; none when it draws its own chats instead ("chat": false) and names no page.
   */
  assistant?: { path: string } | { work: true } | null;
  /** Its pages have a way back of their own (ui.json "ownBack"): no ‹ of ours over them (actions/panelViews.ts panelBack). */
  ownBack?: boolean;
  /** Files of its folder that are pages of it (ui.json "files", lib/panelFiles.ts): a path to one opens the page. */
  files?: FilePages;
};

function assistantOf(config: Record<string, unknown>): Panel["assistant"] {
  const path = str(config.assistant);
  if (path) return { path: path.startsWith("/") ? path : `/${path}` };
  return config.chat === false ? null : { work: true };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function ownFace(v: unknown): Panel["own"] {
  const o = (v ?? {}) as Record<string, unknown>;
  return { icon: str(o.icon), color: str(o.color) };
}

/** A panel's own icon (its author's), by key, as already fetched; Code included. */
export function panelOwnFace(key: string): NonNullable<Panel["own"]> {
  const c = cache[key.split("/")[0]];
  return (c && [...c.panels, c.code].find((p) => p.key === key)?.own) || {};
}

/**
 * A panel's name as already fetched (by any usePanels of its project), for labels outside React: undefined until
 * then. key: "project" (its own panel) or "project/name".
 */
export function panelTitle(key: string): string | undefined {
  const space = key.split("/")[0];
  return cache[space]?.panels.find((p) => p.key === key)?.title;
}

/** Tell every usePanels to fetch again (after adding, removing, restoring, a new icon, an update). */
export const panelsChanged = () => {
  window.dispatchEvent(new Event("gerdr:panels"));
  void refreshPanelUpdates();
};

/**
 * Panels, of every project, whose repository has commits they don't have (server panelupdates.go checks every few
 * hours; Settings → Panels checks its project on opening). Only told: the rail's settings button gets a dot, the
 * panel's row says so; updating stays the person's click.
 *
 * The dot only counts updates not seen yet: one click on the settings button (dismissPanelUpdates) clears it, so a
 * panel the person chooses not to update doesn't keep a dot up forever. Seen is "key@behind" per device (localStorage),
 * so another panel's update, or more commits on the same one, lights it again.
 */
let latest: string[] = [];
const SEEN = "gerdr.panelUpdatesSeen";
const seen = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
};
const unseen = () => {
  const s = seen();
  return latest.filter((k) => !s.has(k)).length;
};

export async function refreshPanelUpdates() {
  try {
    const r = await api.panelUpdates();
    latest = r.panels.map((p) => `${p.key}@${p.behind}`);
    useStore.setState({ panelUpdates: unseen() });
  } catch {
    // an older backend, or offline: no dot
  }
}

/** The person saw the dot (clicked settings while it showed): mark the current updates seen, the dot goes. */
export function dismissPanelUpdates() {
  try {
    localStorage.setItem(SEEN, JSON.stringify(latest));
  } catch {
    // private mode: the dot goes for this page only
  }
  useStore.setState({ panelUpdates: 0 });
}

type Cached = { panels: Panel[]; codeAt: number; ownRemoved: boolean; code: Panel; installing?: InstallingPanel[] };
// On the page, not in this module: an edit to a non-component file runs every module again, and until the list was
// fetched anew the rail lost its panels and the blocks said theirs weren't there (the person, 2026-12-22)
const kept = globalThis as { __gerdrPanelsCache?: Record<string, Cached> };
const cache: Record<string, Cached> = (kept.__gerdrPanelsCache ??= {});

/**
 * Code's key in the rail's order (work.CodeName): Code is dragged and moved like any panel, its place kept with theirs.
 * "." can't be a panel's name, so it never clashes.
 */
export const codeKey = (space: string) => `${space}/.`;

/** Code, the panel (server work/code.go), as a backend from before it was one doesn't give it. */
const codePanel = (space: string): Panel => ({ key: codeKey(space), name: CODE, title: "Code", icon: "code", source: { git: false }, assistant: null });

/** Code among a project's panels (its name is CODE): what the person can't remove or rename. */
export const isCode = (p: Pick<Panel, "name">) => p.name === CODE;

/**
 * The project's rail group in order: Code at its place among the panels. What the rail, the phone's switch and the
 * drawer's list all draw, so Code is never treated apart from the panels.
 */
export function railItems(panels: Panel[], codeAt: number, code: Panel): Panel[] {
  const out = [...panels];
  out.splice(Math.max(0, Math.min(codeAt, panels.length)), 0, code);
  return out;
}

/** The ones of them on the rail: all, or the few of an edition's simple interface (lib/simple.ts). */
export function shownItems(items: Panel[], simple?: { rail: string[] | null }): Panel[] {
  const shown = simple?.rail?.length ? items.filter((p) => simple.rail!.includes(p.key)) : items;
  // None of them is there (removed, not installed yet): an empty rail would leave no way anywhere
  return shown.length ? shown : items;
}

/**
 * Put a panel (or Code: codeKey) at place `to` (0-based) among its project's rail group, Code counted: dragging its
 * button on the rail, or its menu's move up / down. Shown at once (every usePanels of the project reads the cache
 * again), then saved (work/order.go) and fetched.
 */
export function movePanel(space: string, key: string, to: number) {
  const c = cache[space];
  if (c) {
    const code = codeKey(space);
    const keys = railItems(c.panels, c.codeAt, c.code).map((p) => p.key);
    if (!keys.includes(key)) return;
    const rest = keys.filter((k) => k !== key);
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key);
    const byKey = new Map(c.panels.map((p) => [p.key, p]));
    cache[space] = { ...c, panels: rest.flatMap((k) => byKey.get(k) ?? []), codeAt: rest.indexOf(code) };
    window.dispatchEvent(new CustomEvent("gerdr:panels-cache", { detail: space }));
  }
  api.movePanel(key, to).then(panelsChanged, (e) => (panelsChanged(), toast.error(e.message)));
}

const fromCache = (space: string) => ({
  space,
  ...(cache[space] ?? { panels: [], codeAt: 0, ownRemoved: false, code: codePanel(space) }),
  loaded: !!cache[space],
});

/** Fetch a project's panels into the cache (what every usePanels of it shows); a caller that must see a new one waits on it. */
export async function loadPanels(space: string): Promise<Cached> {
  const r = await api.panels(space);
  const entry = (p: (typeof r.panels)[number]): Panel => ({
    key: p.key,
    name: p.name,
    // Its name (ui.json title, or the user's rename in user/ui.json); a panel without one goes by its directory's name
    title: str(p.config.title) ?? (p.name || space),
    icon: str(p.config.icon),
    color: str(p.config.color),
    own: ownFace(p.config.own),
    source: p.source,
    dir: p.dir,
    links: p.links,
    ...(typeof p.config.base === "string" ? { base: p.config.base } : {}),
    parts: parseParts(p.config.parts),
    assistant: assistantOf(p.config),
    ownBack: p.config.ownBack === true,
    files: parseFilePages(p.config.files),
  });
  const panels = r.panels.map(entry);
  const c = {
    panels,
    codeAt: r.codeAt ?? 0,
    ownRemoved: r.ownRemoved,
    installing: r.installing,
    code: r.code ? { ...entry(r.code), title: str(r.code.config.title) ?? "Code" } : codePanel(space),
  };
  cache[space] = c;
  window.dispatchEvent(new CustomEvent("gerdr:panels-cache", { detail: space }));
  window.dispatchEvent(new CustomEvent("gerdr:panels-loaded", { detail: space }));
  return c;
}

export function usePanels(space: string): Cached & { loaded: boolean } {
  const [state, setState] = useState(() => fromCache(space));
  useEffect(() => {
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = 1000;
    const load = () =>
      loadPanels(space).then(
        (c) => {
          wait = 1000;
          if (!dead) setState({ space, ...c, loaded: true });
        },
        (e) => {
          // The backend away or overloaded for a moment: without another try the panels stayed gone until one changed
          if (dead || !(isNetworkError(e) || (e instanceof ApiError && e.status >= 500))) return;
          clearTimeout(timer);
          timer = setTimeout(load, wait);
          wait = Math.min(wait * 2, 15_000);
        },
      );
    setState(fromCache(space));
    void load();
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 300);
    };
    const local = (e: Event) => (e as CustomEvent).detail === space && !dead && setState(fromCache(space));
    window.addEventListener("gerdr:ui", later);
    window.addEventListener("gerdr:panels", later);
    window.addEventListener("gerdr:panels-cache", local);
    return () => {
      dead = true;
      clearTimeout(timer);
      window.removeEventListener("gerdr:ui", later);
      window.removeEventListener("gerdr:panels", later);
      window.removeEventListener("gerdr:panels-cache", local);
    };
  }, [space]);
  // Right after the project changes, the state still holds the previous project's panels until the effect above runs.
  // Handing those out told PanelButtons the new project's remembered panel was gone, and it overwrote it with the first
  // one: switching projects lost which panel each was left on.
  return state.space === space ? state : fromCache(space);
}

/** Keep the panel-update count fresh: now, every half hour (the server checks every few hours), and when pushed (sync.ts). */
export function usePanelUpdates() {
  useEffect(() => {
    void refreshPanelUpdates();
    const id = setInterval(() => void refreshPanelUpdates(), 30 * 60_000);
    return () => clearInterval(id);
  }, []);
}

/** A project's panels as last fetched by any usePanels (undefined: not yet), for code outside React (lib/compose.ts). */
export const panelsOf = (space: string): Panel[] | undefined => cache[space]?.panels;

/** Change a panel as already fetched, shown at once by every usePanels of its project (then saved and fetched again). */
export function patchPanel(key: string, patch: Partial<Panel>) {
  const space = key.split("/")[0];
  const c = cache[space];
  if (!c) return;
  cache[space] = { ...c, panels: c.panels.map((p) => (p.key === key ? { ...p, ...patch } : p)) };
  window.dispatchEvent(new CustomEvent("gerdr:panels-cache", { detail: space }));
}

/**
 * What a panel's page at `path` is called outside its own screen: the panel's title, and the part's when the page is
 * one the panel offers (its parts): "Superagent · 去向". The pane's title bar and the tab's name (the phone's
 * top bar, the tab list, the window title) say the same.
 */
export function panelViewTitle(key: string, path: string | undefined, info: Panel | undefined = panelOfKeyCached(key), own?: string) {
  // The page named what it shows (core usePageTitle): an article's tab reads as the article, not "内容 · 内容列表"
  if (own) return own;
  const part = info?.parts?.find((x) => x.path === (path ?? "/"));
  return `${info?.title || key.split("/").pop() || key}${part ? ` · ${part.title}` : ""}`;
}

/** One panel's entry (title, icon) by its key, from its project's list (usePanels): a pane or a block showing it. */
export function usePanelInfo(key: string): Panel | undefined {
  const { panels, code } = usePanels(key.split("/")[0] || "default");
  // Code is kept apart from the list (Cached.code): without it Code in a split read "." with no icon
  return code.key === key ? code : panels.find((p) => p.key === key);
}

function panelOfKeyCached(key: string): Panel | undefined {
  const space = key.split("/")[0] || "default";
  if (key === codeKey(space)) return cache[space]?.code ?? codePanel(space);
  return panelsOf(space)?.find((p) => p.key === key);
}
