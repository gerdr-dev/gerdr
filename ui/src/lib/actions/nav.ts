// Back / forward through where you've been, like a browser's history: the mouse's side buttons (watchNavButtons) and
// the navBack / navForward commands. A place is a pane in Code mode (it carries its tab and workspace with it, so
// jumping there brings back the workspace, tab and split you were looking at) or a project's Work view. Kept in memory
// per window, like lastTab: it's "where I just was", not layout, and another device moving its own focus doesn't touch
// it (that's its view, not ours). Places span panels: Code's panes and a panel's own (HOSTED-CODE.md) are separate
// layouts, so each place says whose layout its pane is in, and a jump brings that layout back on screen.
import { activeTab, allLeaves, blankLeaf, findLeaf, currentSpace, spaceList, type Layout } from "../layout";
import { settledView } from "../hostView";
import { isNative } from "../native";
import { codeLayout, codeShown, get, layoutOf, overviewShown, setMode, setWorkPanel, useStore } from "../store";
import { focusPane, focusPaneOf } from "./panes";
import { switchSpace } from "./spaces";

type Mode = "agents" | "work";
/** pane: the focused one, also kept for Work, where it says which project to come back to (the Work view shows the current one). */
/**
 * panel: which panel of the project the Work view showed. panes: Code's panes were what showed — Code mode, or a panel
 * that hosts Code (core CodeView), where going from one conversation to another is a step like in Code. Such a panel
 * used to count as one place whatever pane was in front (as a page that covers the panes does), so back from
 * conversation B went out of the panel instead of to A.
 */
/** tab: the tab the pane was in, to tell a closed tab (go back, closedPlace) from a pane moved or a split folded. */
/**
 * owner: whose layout the pane is in ("" = Code's, a panel key = that panel's own). Without it a jump looked for the
 * pane in the layout on screen only, so back from a Superagent task to a Code conversation (or the other way) found
 * nothing and skipped the place.
 */
type Place = { mode: Mode; owner: string; pane: string; tab: string; space: string; panel: string; panes: boolean };

const MAX = 100;
const back: Place[] = [];
const forward: Place[] = [];
let jumping: false | "history" | "close" = false;

// Closing the current pane can change focus twice: first to a neighbour, then backAfterClose restores
// the previous tab. Neither is a pick from the phone drawer, even if React draws both changes separately.
let fallbackPane: string | undefined;
export function focusedAfterClose(pane: string) {
  return fallbackPane === pane;
}

type Shown = Parameters<typeof codeShown>[0] & { mode: Mode; layoutOwner: string };
const here = (s: NonNullable<Shown>): Place => {
  const space = currentSpace(s.layout);
  const t = activeTab(s.layout);
  return {
    mode: s.mode,
    owner: s.layoutOwner,
    pane: t.focus,
    tab: t.id,
    space,
    panel: s.mode === "work" ? (s.workPanels[space] ?? "") : "",
    panes: codeShown(s),
  };
};
// In a Work page that covers the panes, the pane under it isn't seen, so moving it isn't going anywhere; only the
// project and its panel are
const key = (p: Place) => (p.panes ? `a:${p.mode}:${p.owner}:${p.panel}:${p.pane}` : `w:${p.space}:${p.panel}`);
let cur = here(get());

useStore.subscribe((s, p) => {
  if (s.layout === p.layout && s.mode === p.mode && s.workPanels === p.workPanels && s.codeHosts === p.codeHosts) return;
  // Halfway through a switch between Code's panes and a panel's own: the next change (hostView's sync) finishes it
  if (!settledView(s)) return;
  const next = here(s);
  // A panel saying it hosts Code (a moment after it is switched to) changes what kind of place this is, not where
  if (key(next) === key(cur) || (s.layout === p.layout && s.mode === p.mode && s.workPanels === p.workPanels)) return void (cur = next);
  // A panel switch puts another layout on screen. The old tab is still in its own layout.
  const closed = !jumping && s.layoutOwner === p.layoutOwner && s.layout !== p.layout && cur.panes ? closedPlace(s.layout, cur) : undefined;
  // Leaving the new-conversation page removes it too (dropIdleBlanks), even on an explicit pick.
  const before = closed && findLeaf(activeTab(p.layout).root, cur.pane);
  fallbackPane = jumping === "close" || (before && !blankLeaf(before)) ? next.pane : undefined;
  if (!jumping) {
    if (!back.length || key(back[back.length - 1]) !== key(cur)) back.push(cur);
    if (back.length > MAX) back.shift();
    forward.length = 0;
  }
  cur = next;
  if (closed === "tab") {
    const owner = s.layoutOwner;
    const landed = key(next);
    queueMicrotask(() => {
      // A notification can focus a different pane before this runs.
      if (get().layoutOwner === owner && key(cur) === landed) backAfterClose();
    });
  }
});

/**
 * The tab in front went, pane and all (⌘W, a task moved to 已完成 closing its conversation, another device): back to
 * where you were before it, as a browser does. Whatever Code put in front instead (the next tab, or the blank page a
 * workspace gets when its last tab goes) wasn't anywhere you chose to go: the new-conversation page is only for
 * starting something (the person, 2026-12-07: 这种空的只应该在新建任务才出现). One rule for Code and a panel hosting
 * it, however the tab was closed; a pane closed inside a split leaves its neighbour, still in the same tab, as it is.
 */
function closedPlace(l: Layout, p: Place) {
  const all = allLeaves(l);
  if (all.some((x) => x.pane.id === p.pane)) return;
  return all.some((x) => x.tab.id === p.tab) ? "pane" : "tab";
}

/** As navBack, staying in the view on screen (closing a Code tab never opens Work), and stopping where it already is. */
function backAfterClose() {
  if (overviewShown()) return;
  const l = get().layout;
  while (back.length) {
    const p = back.pop()!;
    if (p.mode !== cur.mode || p.panel !== cur.panel || p.owner !== cur.owner || !p.panes) continue;
    if (key(p) === key(cur)) return;
    if (!allLeaves(l).some((x) => x.pane.id === p.pane)) continue;
    jumping = "close";
    try {
      focusPane(p.pane);
    } finally {
      jumping = false;
    }
    return;
  }
}

/** Whether `p` can still be reached: its pane in its layout, or for a panel page only its project. */
function there(p: Place): boolean {
  if (!p.panes) return spaceList(codeLayout()).some((x) => x.id === p.space);
  const l = layoutOf(p.owner);
  return !!l && allLeaves(l).some((x) => x.pane.id === p.pane);
}

/**
 * Go to `p`: its pane focused in its own layout (on screen or not), then the project, panel and mode that show it.
 * hostView's sync puts that layout on screen as the view changes, so a step crosses between Code and a panel's panes.
 */
function go(p: Place) {
  if (p.panes) focusPaneOf(p.owner, p.pane);
  if (currentSpace(codeLayout()) !== p.space) switchSpace(p.space);
  if (p.mode === "work" && (get().workPanels[p.space] ?? "") !== p.panel) setWorkPanel(p.space, p.panel);
  if (get().mode !== p.mode) setMode(p.mode);
}

// Moves one step along `from`, putting where we are onto `to`. Places that are gone (pane or project closed, here or on
// another device) are dropped on the way, so one press never lands on nothing.
function step(from: Place[], to: Place[]) {
  // The overview covers the tabs: a jump under it would be invisible and only lose the place
  if (overviewShown()) return;
  while (from.length) {
    const p = from.pop()!;
    if (!there(p) || key(p) === key(cur)) continue;
    to.push(cur);
    jumping = "history";
    try {
      go(p);
    } finally {
      jumping = false;
    }
    return;
  }
}

export const navBack = () => step(back, forward);
export const navForward = () => step(forward, back);

/**
 * The mouse's back / forward buttons (MouseEvent.button 3 / 4). Caught on window in the capture phase so a terminal pane
 * (xterm eats mouse events) or the chat can't swallow them first, and the browser's own history navigation is cancelled:
 * this is a single page, "back" there would leave it.
 */
export function watchNavButtons() {
  const side = (e: MouseEvent) => e.button === 3 || e.button === 4;
  const onDown = (e: MouseEvent) => {
    if (side(e)) e.preventDefault();
  };
  const onUp = (e: MouseEvent) => {
    if (!side(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const isBack = e.button === 3;
    // In a page of its own (the Work site) its routes come first, like a browser: back undoes its own steps, and only
    // once it has none left does it go on to gerdr's places (to Code…). The Navigation API counts only that frame's
    // entries; the browser's own back would walk the whole window's joint history and could undo another frame's step.
    const nav = e.view && e.view !== window ? (e.view as any).navigation : undefined;
    if (nav && (isBack ? nav.canGoBack : nav.canGoForward)) return void (isBack ? nav.back() : nav.forward());
    if (isBack) navBack();
    else navForward();
  };
  const hook = (w: Window) => {
    w.addEventListener("mousedown", onDown, true);
    w.addEventListener("mouseup", onUp, true);
  };
  hook(window);
  // A press over an iframe goes to the iframe's window, not ours. The same-origin ones (the Work site, text in the file
  // viewer) get the same listeners, again on every page they load (each load is a new window); cross-origin ones and
  // Chrome's PDF viewer can't be reached and are left to the popstate guard below.
  const hookFrame = (f: HTMLIFrameElement) => {
    try {
      if (f.contentWindow && f.contentWindow.location.origin === location.origin) hook(f.contentWindow);
    } catch {}
  };
  const onLoad = (e: Event) => {
    if (e.target instanceof HTMLIFrameElement) hookFrame(e.target);
  };
  document.addEventListener("load", onLoad, true); // not window: a load event never reaches it
  document.querySelectorAll("iframe").forEach(hookFrame);
  // Whatever still gets past (a frame we can't reach) makes the browser go back through the window's joint history,
  // whose first entry in the desktop App is the shell's "Starting…" page (desktop/main.js shows it until the backend is
  // up): the window landed there and stayed black. So keep one entry of ours on top: such a back lands on it (same
  // document, a popstate), it's put straight back and counts as a back here. Not in a browser tab: there it would trap
  // the toolbar's back button, and the page before Gerdr is the user's own.
  let onPop: (() => void) | undefined;
  if (isNative()) {
    history.pushState(history.state, "", location.href);
    onPop = () => {
      history.pushState(history.state, "", location.href);
      navBack();
    };
    window.addEventListener("popstate", onPop);
  }
  return () => {
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("mouseup", onUp, true);
    document.removeEventListener("load", onLoad, true);
    if (onPop) window.removeEventListener("popstate", onPop);
  };
}
