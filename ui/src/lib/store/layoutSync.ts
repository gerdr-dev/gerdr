import { api, clientId } from "../api";
import {
  activeTab,
  allLeaves,
  blankLeaf,
  DEFAULT_SPACE,
  dockFloatsUnderBrowsers,
  dropIdleBlanks,
  leaves,
  newWorkspace,
  setPane,
  updateWs,
  validLayout,
  viewOf,
  withView,
  type Layout,
  type View,
} from "../layout";
// The real store: these functions write the layouts themselves, so an inCode scope (store asCode) must not bend
// what they read. Only setLayout follows it (which layout "the one on screen" means)
import { get as scopedGet, rawGet as get, set } from "../store";
import { startPageOn } from "./prefs";

// ---- 布局：本地先改，300ms 后写回服务端（别的窗口 / 设备跟着变）----
//
// Code mode's panes are one layout (layout.json); a panel with a Code list of its own (core CodeView list="replace")
// has another, its own data like its tasks, kept in its directory (server/panellayout.go). They are separate all the
// way: separate files, separate objects here. `layout` in the store is the one on screen (`layoutOwner`: "" = Code's,
// else the panel's key); the others wait in `stashed` until their view is shown (lib/hostView.ts swaps them). What
// is about all projects (the project list, switching projects, every project's dot) is Code's: codeLayout().
// Nothing ever decides on its own that a pane belongs to the other side. docs/dev/HOSTED-CODE.md

/** Code's layout, whichever one is on screen: the project list and everything about all projects. */
export function codeLayout(s: { layout: Layout; layoutOwner: string; stashed: Record<string, Layout> } = get()): Layout {
  return s.layoutOwner === "" ? s.layout : (s.stashed[""] ?? s.layout);
}

/** The layout of `owner` ("" = Code's, a panel key = that panel's own), on screen or not; undefined if it has none yet. */
export function layoutOf(owner: string, s: { layout: Layout; layoutOwner: string; stashed: Record<string, Layout> } = get()): Layout | undefined {
  return s.layoutOwner === owner ? s.layout : s.stashed[owner];
}

/**
 * Whether the backend keeps panels' panes apart (hello has panelLayouts). The UI is synced before the backend restarts
 * onto a new binary: until then a panel shows Code's layout, as before, and nothing is saved to an endpoint that isn't
 * there yet.
 */
let apart = false;
export const panelsApart = () => apart;

/** Whether panel `key` has panes of its own (a stored layout, or one made here). */
export const hasPanelLayout = (key: string) => apart && !!layoutOf(key);

// Each device's own "where I'm looking" (layout.ts View), per layout: kept in this browser.
const viewKey = (owner: string) => (owner ? `gerdr.view:${owner}` : "gerdr.view");
function saveView(owner: string, l: Layout) {
  try {
    localStorage.setItem(viewKey(owner), JSON.stringify(viewOf(l)));
  } catch {}
}
export function loadView(owner = ""): View | null {
  try {
    const v = JSON.parse(localStorage.getItem(viewKey(owner)) ?? "null");
    return v && typeof v.active === "string" && v.ws && v.tabs ? v : null;
  } catch {
    return null;
  }
}

/**
 * Panel `from`'s directory was renamed: its panes here go by `to`, and so does where this device was looking in them.
 * The names inside the layout are the server's to change (server/panelrename.go), which sends it again right after.
 */
export function renameLayoutOwner(from: string, to: string) {
  try {
    const view = localStorage.getItem(viewKey(from));
    if (view != null && localStorage.getItem(viewKey(to)) == null) localStorage.setItem(viewKey(to), view);
    localStorage.removeItem(viewKey(from));
  } catch {}
  const st = get();
  if (st.layoutOwner === from) set({ layoutOwner: to });
  else if (st.stashed[from]) {
    const { [from]: l, ...rest } = st.stashed;
    set({ stashed: { [to]: l, ...rest } });
  }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
// A start is local until a save containing the session succeeds. An earlier save of
// the blank tab can finish in between, so acknowledge only the bindings it sent.
const pending = new Map<string, string>();
// Blank tabs opened here (+) that no successful save contains yet: the same, or another layout coming in took the
// new page away and the tap looked ignored.
const fresh = new Set<string>();
export function setCreatedSession(owner: string, paneId: string, sessionId: string) {
  setLayoutOf(owner, (l) => {
    const target = allLeaves(l).find(({ pane }) => pane.id === paneId);
    if (!target || !blankLeaf(target.pane)) return l;
    pending.set(paneId, sessionId);
    return setPane(l, paneId, { sessionId, draft: undefined });
  });
}

// Counts local changes and finished saves: a layout asked for before one of them may not have it (freshLayouts)
let moves = 0;
const saving = new Set<Promise<void>>();

function save(owner: string) {
  const l = layoutOf(owner);
  if (!l) return Promise.resolve();
  const p: Promise<void> = (owner ? api.putPanelLayout(owner, l, clientId) : api.putLayout(l, clientId))
    .then(() => {
      moves++;
      if (pending.size || fresh.size)
        for (const { pane } of allLeaves(l)) {
          fresh.delete(pane.id);
          if (pane.sessionId && pending.get(pane.id) === pane.sessionId) pending.delete(pane.id);
        }
    })
    .catch(() => {})
    .finally(() => saving.delete(p));
  saving.add(p);
  return p;
}

type Layouts = { layout?: unknown; panelLayouts?: Record<string, unknown> };

/**
 * The server's layouts as read by `first` (a reconnect's hello), or read again when they are out of date by the time
 * they arrive. On a slow phone the answer takes seconds; a tab opened and a conversation started meanwhile were saved,
 * then the older answer put the layout from before them back: the conversation lost its pane and the screen fell back
 * to the new-conversation page (2026-12-23). Undefined when it never settles (someone keeps changing things here, the
 * network is gone): what is here stays, and the next reconnect asks again.
 */
export async function freshLayouts<T extends Layouts>(first: () => Promise<T>, again: () => Promise<Layouts>) {
  let mark = moves;
  const answer = await first();
  let layouts: Layouts | undefined = answer;
  for (let i = 0; layouts && (moves !== mark || timers.size || saving.size); i++) {
    if (i === 3) layouts = undefined;
    else {
      // What is here goes first, so the next answer has it
      for (const [o, timer] of [...timers]) (clearTimeout(timer), timers.delete(o), void save(o));
      await Promise.all(saving);
      mark = moves;
      layouts = await again().catch(() => undefined);
    }
  }
  return { answer, layouts };
}
function queueSave(owner: string) {
  clearTimeout(timers.get(owner));
  timers.set(
    owner,
    setTimeout(() => (timers.delete(owner), void save(owner)), 300),
  );
}

// Panes whose conversation is being created (createInPane): blank until it exists, and kept that long even when the
// person looks elsewhere meanwhile, or the new conversation would have no pane to land in
const creating = new Set<string>();
const held = (paneId: string) => creating.has(paneId) || !!get().starting[paneId];
const written = (paneId: string) => !!get().drafts[paneId]?.trim() || !!get().draftImgs[paneId]?.length;
/** Keep blank pane `paneId` while `p` runs (its conversation being created). */
export async function holdPane<T>(paneId: string, p: Promise<T>): Promise<T> {
  creating.add(paneId);
  try {
    return await p;
  } catch (e) {
    creating.delete(paneId);
    dropUnseen(paneId);
    throw e;
  } finally {
    creating.delete(paneId);
  }
}

/**
 * Blank pane `paneId` goes when it is out of sight: left while it was held, it stayed when nothing could be started in
 * it, an empty tab in the background that nobody had opened.
 */
function dropUnseen(paneId: string) {
  const { layoutOwner, layout, stashed } = get();
  const all = [[layoutOwner, layout] as const, ...Object.entries(stashed)];
  const owner = all.find(([, l]) => allLeaves(l).some(({ pane }) => pane.id === paneId))?.[0];
  if (owner !== undefined) setLayoutOf(owner, (l) => dropIdleBlanks(l, (id, looked) => looked || id !== paneId));
}

/** Change the layout on screen. */
export function setLayout(fn: (l: Layout) => Layout) {
  setLayoutOf(scopedGet().layoutOwner, fn);
}

// Navigation checks for closed tabs before idle blanks are removed. Leaving a blank for a
// chosen conversation must keep that choice, while explicitly closing it still goes back.
const beforeCleanup = new WeakMap<Layout, Layout>();
export function layoutBeforeCleanup(layout: Layout) {
  return beforeCleanup.get(layout) ?? layout;
}

/** Change `owner`'s layout, on screen or not (a conversation placed in the other view). */
export function setLayoutOf(owner: string, fn: (l: Layout) => Layout) {
  const st = get();
  const shown = st.layoutOwner === owner;
  const prev = shown ? st.layout : st.stashed[owner];
  if (!prev) return;
  // no floating Browser pane under a docked one's page, whatever made the change (layout.dockFloatsUnderBrowsers);
  // no new-conversation page left behind once it isn't looked at (layout.dropIdleBlanks)
  // Only dismiss a blank we just left or made here. A background blank received
  // from a phone may still be its foreground page, even during an unrelated edit.
  const seen = new Set(leaves(activeTab(prev).root).map((p) => p.id));
  let before: Set<string> | undefined;
  const wasBlank = (id: string) =>
    (before ??= new Set(
      allLeaves(prev)
        .filter(({ pane }) => blankLeaf(pane))
        .map(({ pane }) => pane.id),
    )).has(id);
  const requested = dockFloatsUnderBrowsers(fn(prev));
  const next = dropIdleBlanks(requested, (id, looked) => {
    if (held(id)) return true;
    // Beside the pane that has the focus it is still on screen. Going by the focus alone, a conversation dropped beside
    // the start page took the focus and the page went, as if replaced (the person, 2026-12-31: 新任务不能和其他面板并排吗).
    // Only one that was there: a conversation closed in a pane without the focus (closeSession) still takes its pane along
    if (looked) return wasBlank(id) || (startPageOn() && written(id));
    return !seen.has(id) && wasBlank(id);
  });
  if (next === prev) return;
  moves++;
  const had = new Set(allLeaves(prev).map(({ pane }) => pane.id));
  const has = new Set(allLeaves(next).map(({ pane }) => pane.id));
  for (const { pane } of allLeaves(next)) if (!had.has(pane.id) && blankLeaf(pane)) fresh.add(pane.id);
  for (const id of had) if (!has.has(id)) fresh.delete(id);
  if (next !== requested) beforeCleanup.set(next, requested);
  if (pending.size) {
    // A local close or replacement wins even if the first save is still in flight.
    const remaining = new Map(allLeaves(next).map(({ pane }) => [pane.id, pane.sessionId]));
    for (const { pane } of allLeaves(prev)) {
      if (pending.has(pane.id) && pending.get(pane.id) !== remaining.get(pane.id)) pending.delete(pane.id);
    }
  }
  if (shown) {
    // Each project's panel on screen is its own (store workPanels): switching projects brings the new one's along
    set({ layout: next });
    afterLayoutChange(prev, next);
  } else {
    // Code's put aside under a panel: switching projects (the rail) still changes the project
    set({ stashed: { ...st.stashed, [owner]: next } });
  }
  saveView(owner, next);
  queueSave(owner);
}

/** Save the layout now instead of in 300ms (setLayout), for a step the server must see it for (deleting a closed project). */
export function flushLayout(): Promise<unknown> {
  const owners = [...timers.keys()];
  for (const o of owners) (clearTimeout(timers.get(o)), timers.delete(o));
  if (!owners.includes("")) owners.push("");
  return Promise.all(owners.map(save));
}

/**
 * Put `owner`'s layout on screen and the one there aside (lib/hostView.ts, when the view switches). A panel showing its
 * panes for the first time gets a layout of its own: one workspace in its project, saved at once (that file is what
 * tells every device the panel has panes of its own).
 */
export function showLayout(owner: string) {
  const st = get();
  if (st.layoutOwner === owner) return;
  let next = st.stashed[owner];
  if (!next) {
    if (!owner) return;
    const space = owner.split("/")[0] || DEFAULT_SPACE;
    const w = newWorkspace(owner.split("/")[1] || "default");
    if (space !== DEFAULT_SPACE) w.space = space;
    next = { version: 1, workspaces: [w], active: w.id };
    queueSave(owner);
  }
  const { [owner]: _, ...rest } = st.stashed;
  const prev = st.layout;
  set({ layout: next, layoutOwner: owner, stashed: { ...rest, [st.layoutOwner]: prev } });
  afterLayoutChange(prev, next);
}

/**
 * The server's layouts come in as the page starts (hello): Code's on screen, the panels' own aside, each with this
 * device's view of it. In one change: hostView may be watching already (the page starting over as the UI is updated under
 * it) and puts the shown panel's on screen the moment these are in. With Code's set after that, it landed there as the
 * panel's and the panel's stayed as Code's, and the next save wrote both that way (2026-12-23).
 */
export function loadLayouts(code: unknown, panels: Record<string, unknown> | undefined) {
  apart = !!panels;
  const stashed: Record<string, Layout> = {};
  for (const [k, v] of Object.entries(panels ?? {})) if (isPanelLayout(v)) stashed[k] = withView(panelProject(k, v), loadView(k));
  // None saved yet, on a first launch: the one the page made
  const layout = withView(validLayout(code) ? code : codeLayout(), loadView());
  set({ layout, layoutOwner: "", stashed });
}

const isPanelLayout = (v: unknown): v is Layout => !!v && Array.isArray((v as Layout).workspaces) && (v as Layout).workspaces.length > 0;

/** The layout's key owns its workspaces, as in the server's LayoutAll. An older saved workspace can still name
 * another project. Restoring that workspace on a device would then switch the panel and sidebar while leaving
 * the original panel's panes on screen. Correct the project without changing any pane or the device's position. */
function panelProject(key: string, l: Layout): Layout {
  const project = key.split("/")[0] || DEFAULT_SPACE;
  const space = project === DEFAULT_SPACE ? undefined : project;
  const workspaces = l.workspaces.map((w) => (w.space === space ? w : { ...w, space }));
  return workspaces.some((w, i) => w !== l.workspaces[i]) ? { ...l, workspaces } : l;
}

/** 别的端存的布局（或重连时服务端那份）：结构照收，「看的位置」留自己的 —— 手机上切 tab，主机不跟着动。 */
export function applyRemoteLayout(l: unknown) {
  if (validLayout(l)) applyRemote("", l);
}

/** A panel's own layout saved elsewhere (another device, an agent's `gerdr pane …`): the same. */
export function applyRemotePanelLayout(key: string, l: unknown) {
  if (key && isPanelLayout(l)) applyRemote(key, panelProject(key, l));
}

// A different device can drop a blank tab it isn't looking at (dropIdleBlanks),
// or a reconnect can bring back a snapshot from before the start. Restore only
// the local start, before withView tests whether its focused tab still exists.
function keepStarts(local: Layout, incoming: Layout) {
  if (!creating.size && !pending.size && !fresh.size) return incoming;
  let out = incoming;
  for (const { ws, tab, pane } of allLeaves(local)) {
    const starting = (creating.has(pane.id) || fresh.has(pane.id)) && blankLeaf(pane);
    const unsaved = pane.sessionId && pending.get(pane.id) === pane.sessionId;
    if (!starting && !unsaved) continue;
    const remote = allLeaves(out);
    if (pane.sessionId && remote.some((x) => x.pane.sessionId === pane.sessionId)) continue;
    const at = remote.find((x) => x.pane.id === pane.id);
    if (at) {
      if (pane.sessionId && blankLeaf(at.pane)) out = setPane(out, pane.id, { sessionId: pane.sessionId, draft: undefined });
    } else if (tab.root.type === "pane" && !remote.some((x) => x.tab.id === tab.id)) {
      out = updateWs(out, ws.id, (w) => ({ ...w, tabs: [...w.tabs, tab] }));
    }
  }
  return out;
}

function applyRemote(owner: string, l: Layout) {
  const st = get();
  const local = layoutOf(owner, st);
  if (local) {
    const kept = keepStarts(local, l);
    // Their own save may have failed (the connection dropped): the server still has to get them
    if (kept !== l) queueSave(owner);
    l = kept;
  }
  if (st.layoutOwner === owner) {
    const prev = st.layout;
    const next = withView(l, viewOf(prev));
    set({ layout: next });
    afterLayoutChange(prev, next);
  } else {
    const had = st.stashed[owner];
    set({ stashed: { ...st.stashed, [owner]: withView(l, had ? viewOf(had) : loadView(owner)) } });
  }
}

const layoutListeners = new Set<(prev: Layout, next: Layout) => void>();
export function onLayoutChange(fn: (prev: Layout, next: Layout) => void) {
  layoutListeners.add(fn);
  return () => layoutListeners.delete(fn);
}
function afterLayoutChange(prev: Layout, next: Layout) {
  for (const fn of layoutListeners) fn(prev, next);
}
