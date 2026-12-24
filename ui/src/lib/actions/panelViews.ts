// A panel's page in a pane (PaneLeaf.panel, components/PanelPane.tsx), and the pieces a panel's code puts on a screen
// (core/sections.tsx) whose state lives in the layout (Layout.slots). Why: the person works
// in one panel's list (the Superagent's tasks) and now and then needs another panel (the 内容 panel's articles);
// switching the whole screen to it hid the tasks, and switching back and forth was the cost (2026-12-08). Everything
// here acts on the layout on screen.

import {
  activeTab,
  activeWs,
  allLeaves,
  attach,
  rid,
  setPane,
  updateTab,
  updateWs,
  type Layout,
  type PaneLeaf,
  type PanelView,
  type SlotState,
  type Side,
} from "../layout";
import { openedFromShown, shownNow } from "../shownPieces";
import { get, setLayout } from "../store";
import { replacing } from "./nav";
import { mergeTab, movePane } from "./tabs";
import { selectTabIn } from "./shared";
import { showCode } from "./views";

/** Where a dragged thing lands on the main area: beside pane `paneId` (TabDrag paneTarget). */
export type PaneSpot = { tabId: string; paneId: string; side: Side };

/** The pane showing panel page `v` (same panel, same page), if one is open. */
export function panelViewPane(l: Layout, v: PanelView) {
  return allLeaves(l).find((x) => x.pane.panel?.key === v.key && (x.pane.panel?.path ?? "/") === (v.path ?? "/"));
}

/** Put a new pane with `content` on screen: beside `to` (dropped onto a split), else as a tab of its own. */
export function placeLeaf(content: Omit<PaneLeaf, "type" | "id">, to?: PaneSpot) {
  const fresh: PaneLeaf = { type: "pane", id: rid("p"), ...content };
  setLayout((l) => {
    if (to) {
      const ws = l.workspaces.find((w) => w.tabs.some((t) => t.id === to.tabId));
      if (ws)
        return selectTabIn(
          updateTab(l, to.tabId, (tab) => ({ ...attach(tab, to.paneId, to.side, fresh), focus: fresh.id })),
          ws.id,
          to.tabId,
        );
    }
    const ws = activeWs(l);
    const tab = { id: rid("t"), root: fresh, focus: fresh.id };
    return selectTabIn(
      updateWs(l, ws.id, (w) => ({ ...w, tabs: [...w.tabs, tab] })),
      ws.id,
      tab.id,
    );
  });
  showCode();
  return fresh.id;
}

/**
 * Show panel page `v`: its pane when one is open (focused, or moved to `to`), else a new pane, as a tab of its own in
 * the workspace on screen or, with `to`, split beside pane `to.paneId` (a block dragged onto a split). `v.chat` opens
 * that conversation in the pane's column. `from`: the screen piece it is opened from (PaneLeaf.from), when it is. An
 * open pane whose recorded piece isn't drawn now (it came from another list, a block since taken out, or from before
 * panes kept where they came from) becomes this piece's: the piece is how it is reached now, and otherwise it stayed a
 * second row in the list for good (a pane recorded under an old block id never left 其他).
 */
export function openPanelView(v: PanelView, to?: PaneSpot, from?: string) {
  const open = panelViewPane(get().layout, v);
  if (open) {
    showLeaf(open, to);
    if (v.chat && open.pane.panel?.chat !== v.chat) setLayout((l) => setPane(l, open.pane.id, { panel: { ...open.pane.panel!, chat: v.chat } }));
    if (from && !openedFromShown(open.pane, shownNow())) setLayout((l) => setPane(l, open.pane.id, { from }));
    return;
  }
  placeLeaf(
    {
      panel: {
        key: v.key,
        ...(v.path && v.path !== "/" ? { path: v.path } : {}),
        ...(v.chat ? { chat: v.chat } : {}),
        ...(v.home && v.home !== "/" ? { home: v.home } : {}),
      },
      ...(from ? { from } : {}),
    },
    to,
  );
}

/** Bring pane `open` up: focused in its tab, the tab in front; or moved beside `to` (dropped onto a split). */
function showLeaf(open: ReturnType<typeof allLeaves>[number], to?: PaneSpot) {
  // Alone in its tab the whole tab merges in (movePane only takes a pane out of a split), as splitWithSession does
  if (to && open.pane.id !== to.paneId) open.tab.root.type === "pane" ? mergeTab(open.tab.id, to.tabId, to.paneId, to.side) : movePane(open.pane.id, to);
  else
    setLayout((l) =>
      selectTabIn(
        updateTab(l, open.tab.id, (t) => ({ ...t, focus: open.pane.id })),
        open.ws.id,
        open.tab.id,
      ),
    );
  showCode();
}

/** A tile can open several splits. A click stays with its focused pane, then prefers one in the current tab. */
export function blockPane(l: Layout, block: string) {
  const panes = allLeaves(l).filter((x) => x.pane.block === block);
  if (panes.length < 2) return panes[0];
  const tab = activeTab(l);
  return panes.find((x) => x.pane.id === (tab?.zoom ?? tab?.focus)) ?? panes.find((x) => x.tab.id === tab?.id) ?? panes[0];
}

/**
 * Open what composed block `block` shows (`content`: its panel page or browser page) as a pane: the pane opened from
 * it before, wherever its page went since, else a new one that remembers the block (PaneLeaf.block). Matching by the
 * page instead opened a new pane at the block's page each time: on a phone, an article opened from the list chip was
 * back at the list after a trip elsewhere, and the tabs piled up (the person, 2026-12-09: "我认为在手机上应该保持状态").
 */
export function openFromBlock(block: string, content: Omit<PaneLeaf, "type" | "id" | "block">, to?: PaneSpot) {
  const open = blockPane(get().layout, block);
  if (open) return showLeaf(open, to);
  placeLeaf({ ...content, block }, to);
}

/**
 * Show conversation `chat` of panel `key`, asked for by its page in a sidebar block: in the column of a pane of that
 * panel already open (the one in front first: the page opened from the block, which asked for it as it came up),
 * else in a new pane at `path`. A block is a list's width; and every page of a panel posts on one window, so a pane's
 * openChat can reach the block (core panelMessages: the place touched last).
 */
export function showPanelChat(key: string, chat: string, path?: string) {
  const l = get().layout;
  const ws = activeWs(l);
  const tab = ws.tabs.find((x) => x.id === ws.activeTab);
  const inTab = tab ? allLeaves(l).filter((x) => x.tab.id === tab.id && x.pane.panel?.key === key) : [];
  const at =
    inTab.find((x) => x.pane.id === tab?.focus) ??
    inTab[0] ??
    allLeaves(l)
      .filter((x) => x.pane.panel?.key === key)
      .at(-1);
  if (!at) return openPanelView({ key, path, chat });
  if (at.pane.panel!.chat !== chat) setLayout((cur) => setPane(cur, at.pane.id, { panel: { ...at.pane.panel!, chat } }));
}

/**
 * Show or hide panel pane `paneId`'s assistant (the panel's own agent, PanelView.assistant) over its page, on a phone. Shown, it
 * takes the column from a conversation the page asked for (that one is a click away in the page again).
 */
export function setPanelAssistant(paneId: string, on: boolean) {
  setLayout((l) => {
    const p = allLeaves(l).find((x) => x.pane.id === paneId)?.pane.panel;
    if (!p || (!!p.assistant === on && !(on && p.chat))) return l;
    const { assistant: _, chat: __, ...rest } = p;
    return setPane(l, paneId, { panel: on ? { ...rest, assistant: true } : p.chat ? { ...rest, chat: p.chat } : rest });
  });
}

/**
 * Panel `key`'s assistant as a pane (a phone, where an Assistant section is a chip; a section's "open on the
 * right"): the page it names (`path`, Panel.assistant) like any page of it; else its Work agent beside a page of it,
 * in the pane in front when that is one, else in the one opened last, else in a new one.
 */
export function openAssistant(key: string, path: string | undefined, to?: PaneSpot, from?: string) {
  if (path) return openPanelView({ key, path }, to, from);
  const l = get().layout;
  const ws = activeWs(l);
  const tab = ws.tabs.find((x) => x.id === ws.activeTab);
  const mine = allLeaves(l).filter((x) => x.pane.panel?.key === key);
  const at = mine.find((x) => x.tab.id === tab?.id && x.pane.id === tab?.focus) ?? mine.at(-1);
  if (!at) return void placeLeaf({ panel: { key, assistant: true }, ...(from ? { from } : {}) }, to);
  showLeaf(at, to);
  setPanelAssistant(at.pane.id, true);
}

/** Where a panel's page in pane `paneId` is now (its router moved): kept so the pane opens there again. */
/** A page's path without its query and hash: the page it is on. */
const pageOf = (path?: string) => (path || "/").replace(/[?#].*$/, "") || "/";

/** Whether panel pane `v`'s page has moved on from the one it was opened at. */
export const panelAway = (v: PanelView) => pageOf(v.path) !== pageOf(v.home);

/**
 * Whether its bar shows the ‹ back to the page it was opened at: once it has moved on, unless the panel's pages have a
 * way back of their own (ui.json "ownBack": the 内容 panel's go to the page above; the person, 2026-12-24: 重复了).
 */
export const panelBack = (v: PanelView, info?: { ownBack?: boolean }) => panelAway(v) && !info?.ownBack;

/**
 * Back to the page panel pane `paneId` was opened at (its back button; its entry clicked while it is in front): the
 * page's router goes there (WorkView MountRoot follows the pane's path). A page shown in a pane has no list beside it,
 * as on its own screen: an article opened from the 内容 list had no way back to the list (the person, 2026-12-09).
 */
export function panelHome(paneId: string) {
  const v = allLeaves(get().layout).find((x) => x.pane.id === paneId)?.pane.panel;
  if (v) setPanelViewPath(paneId, v.home ?? "/");
}

/** replace: the page replaced where it was, so back / forward replace their step too instead of adding one (nav.ts) */
export function setPanelViewPath(paneId: string, path: string, replace?: boolean) {
  const set = () =>
    setLayout((l) => {
      const at = allLeaves(l).find((x) => x.pane.id === paneId);
      const p = at?.pane.panel;
      if (!p || (p.path ?? "/") === path) return l;
      // The title stays for now: the old page is still what is drawn (its router tells the path first and draws the
      // new page some frames later), and it takes its title with it when it goes (core usePageTitle). Dropped here,
      // the panel's name showed in between (the person, 2026-12-24: 标题在切换过程中会闪烁)
      return setPane(l, paneId, { panel: { ...p, path } });
    });
  if (replace) replacing(set);
  else set();
}

/** Where panel pane `paneId`'s page is; undefined: no such pane. */
export const panelPathOf = (paneId: string) => {
  const p = allLeaves(get().layout).find((x) => x.pane.id === paneId)?.pane.panel;
  return p && (p.path ?? "/");
};

/** Pane `paneId`'s page names what it shows (core usePageTitle); undefined goes back to the panel's name. */
export function setPanelPaneTitle(paneId: string, title: string | undefined) {
  setLayout((l) => {
    const p = allLeaves(l).find((x) => x.pane.id === paneId)?.pane.panel;
    if (!p || p.title === title) return l;
    const { title: _, ...rest } = p;
    return setPane(l, paneId, { panel: title ? { ...rest, title } : rest });
  });
}

/** Change the state of sidebar block `id` (Layout.slots) in the layout on screen; null drops it (the block was closed). */
export function setSlot(id: string, patch: Partial<SlotState> | null) {
  setLayout((l) => {
    const cur = l.slots?.[id];
    if (!patch) {
      if (!cur) return l;
      const { [id]: _, ...rest } = l.slots!;
      return { ...l, slots: rest };
    }
    const next = { ...cur, ...patch };
    if (cur && Object.keys(next).every((k) => next[k as keyof SlotState] === cur[k as keyof SlotState])) return l;
    return { ...l, slots: { ...l.slots, [id]: next } };
  });
}
