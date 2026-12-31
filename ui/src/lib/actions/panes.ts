import { toast } from "sonner";
import { api } from "../api";
import type { ChipSpot } from "../chipDrag";
import { setChipPull, useChipPull, type PullMode } from "../chipPull";
import { growFrom, MORPH_MS } from "../morph";
import {
  activeTab,
  activeWs,
  allLeaves,
  closePane,
  closePaneWithSides,
  currentSpace,
  cycle,
  findLeaf,
  leaves,
  locateSession,
  neighbor,
  newPane,
  newTab,
  rid,
  spaceList,
  spaceWorkspaces,
  split,
  swap,
  toggleFloat,
  minimizeFloat,
  restoreFloat,
  updateTab,
  updateWs,
  type Layout,
  type PaneLeaf,
  type PaneNode,
  type Tab,
  type Workspace,
} from "../layout";
import { codeShown, get, hostNoun, hostStart, layoutOf, set, setLayout, setLayoutOf, titleNow } from "../store";
import type { SessionSummary } from "../types";
import { addActive, focusTile, joinActiveOnStart, MAX_TILES, overviewFocus, overviewIds, placeTilesAfter, toggleOverview } from "../overview";
import { spaceOfKey, workProjectOf } from "../work";
import { ownerOf } from "../panelRoute";
import { ownerHost } from "../hostView";
import { remember, rememberPane } from "./reopen";
import { createInPane, focusSession, openInWork } from "./sessions";
import { basename, focusedLeaf, inSpace, inheritDraft, killTerms, removeTab, selectTabIn, shutdownGone } from "./shared";
import { openTerminal } from "./terminal";
import { addTab } from "./tabs";
import { showCode } from "./views";
import { t } from "../i18n";
import { panelViewTitle } from "../panels";
import { subagentOpener } from "../subagents";

// ---- panes ----

/** tab 的默认名字：用户起过就用它，不然是它第一个会话所在目录的名字。 */
export function tabName(tab: Tab): string {
  if (tab.name) return tab.name;
  // Unnamed tab: follow its first pane, so it reads like the agent's title (most tabs are never named by hand).
  const { sessions } = get();
  for (const p of leaves(tab.root)) {
    const s = p.sessionId ? sessions[p.sessionId] : undefined;
    if (s) return titleNow(s) || basename(s.cwd);
    if (p.term?.cwd) return basename(p.term.cwd);
    if (p.file) return basename(p.file.path);
    // A hosting panel's page goes by its word for one (新任务), as its own bar does: by its folder, a phone's top bar
    // read "gerdr" and then the words said (the person, 2026-12-31)
    if (p.draft?.cwd) return hostNoun() || basename(p.draft.cwd);
    // Named "new" before: on a phone, where the top bar is the tab's name, a panel's page opened from a composed
    // panel's chip was headed "new" (the person, 2026-12-09)
    if (p.panel) return panelViewTitle(p.panel.key, p.panel.path, undefined, p.panel.title);
    if (p.browser) return t("browser.empty");
  }
  return hostNoun() || t("panes.newSession"); // the new-conversation page, named as its own bar does (Panes.tsx)
}

export function splitFocused(dir: "right" | "down") {
  setLayout((l) => {
    const t = activeTab(l);
    const fresh: PaneLeaf = { type: "pane", id: rid("p"), draft: inheritDraft(l) };
    return updateTab(l, t.id, (tab) => split(tab, tab.zoom ?? tab.focus, dir === "right" ? "row" : "col", fresh));
  });
}

/**
 * ⌘D：把焦点那个复制一份放旁边。会话 → 同 agent / 目录 / 模式的新会话直接开起来（只复制配置，不带对话）；
 * 终端 → 同目录终端；空面板 → 还是空面板（没东西可复制）。
 */
export function duplicateFocused(dir: "right" | "down") {
  const l = get().layout;
  const p = focusedLeaf(l);
  if (p?.term) return openTerminal(dir);
  const s = p?.sessionId ? get().sessions[p.sessionId] : undefined;
  if (!s) return splitFocused(dir);
  const fresh: PaneLeaf = { type: "pane", id: rid("p"), draft: { agent: s.agent, cwd: s.cwd } };
  set((st) => ({ starting: { ...st.starting, [fresh.id]: true } }));
  setLayout((l) => updateTab(l, activeTab(l).id, (tab) => split(tab, tab.zoom ?? tab.focus, dir === "right" ? "row" : "col", fresh)));
  // 开失败时 createInPane 已经 toast 过，pane 落回空面板，人可以自己再点开始
  createInPane(fresh.id, { agent: s.agent, cwd: s.cwd, mode: s.modeId ?? s.modes?.currentModeId ?? s.mode })
    .catch(() => {})
    .finally(() =>
      set((st) => {
        const { [fresh.id]: _, ...rest } = st.starting;
        return { starting: rest };
      }),
    );
}

/**
 * ⌘D / ⌘T with the overview up, and its "new agent" button: start an agent like the focused tile's (agent, directory,
 * mode) and put it in as the next tile. Its pane is a new tab right after the focused tile's, in that tile's workspace,
 * opened in the background: the tabs under the overview don't move, so closing the overview lands where it was.
 * Returns false when no tile is focused (nothing to copy); the caller falls back to the plain key.
 */
export function newAgentInOverview(): boolean {
  const cur = overviewFocus(get());
  const s = cur ? get().sessions[cur] : undefined;
  if (!s) return false;
  if (overviewIds(get()).length >= MAX_TILES) {
    toast(t("actionsPanes.gridFull", { n: MAX_TILES }));
    return true;
  }
  const opening = toast.loading(t("actionsPanes.openingAgent"));
  const mode = s.modeId ?? s.modes?.currentModeId ?? s.mode;
  // A panel hosting Code starts it as its own (core useCodeStart), as createInPane does
  const viaPanel = s.host ? undefined : hostStart();
  (viaPanel
    ? viaPanel({ agent: s.agent, cwd: s.cwd, mode }).then((id) => get().sessions[id] ?? ({ id } as SessionSummary))
    : api.createSession({ agent: s.agent, cwd: s.cwd, mode, project: currentSpace(get().layout) })
  )
    .then((n) => {
      if (n.agent) set((st) => ({ sessions: { ...st.sessions, [n.id]: n } }));
      setLayout((l) => {
        const loc = locateSession(l, s.id);
        // A Work conversation's tile has no pane: its project's workspace, as openSessionNear does
        const key = loc ? undefined : workProjectOf(s.id);
        const project = key && spaceOfKey(key);
        const home = project ? spaceWorkspaces(l, project) : [];
        const ws = loc?.ws ?? home.find((w) => w.id === spaceList(l).find((x) => x.id === project)?.active) ?? home[0] ?? activeWs(l);
        const t = newTab(undefined, n.id);
        const tabs = [...ws.tabs];
        const at = loc ? tabs.findIndex((x) => x.id === loc.tab.id) + 1 : tabs.length;
        tabs.splice(at, 0, t);
        return updateWs(l, ws.id, (w) => ({ ...w, tabs }));
      });
      // Started from the grid: it's in "active" by hand (a blank conversation wouldn't join on its own)
      addActive([n.id]);
      placeTilesAfter([n.id], s.id);
      focusTile(n.id);
      toast.dismiss(opening);
    })
    .catch((e) => toast.error(t("actionsSessions.openFailed", { error: e.message ?? e }), { id: opening }));
  return true;
}

/**
 * The phone overview's "new tab": leaves the overview for a new tab on the new-session screen, where any agent, folder
 * or earlier conversation can be picked (newAgentInOverview only repeats the shown tile's). What starts there joins
 * "active" next to the tile it was opened from, and the view comes back to the overview on it (joinActiveOnStart).
 */
export function newTabForOverview() {
  const after = overviewFocus(get());
  addTab();
  const ws = activeWs(get().layout);
  const tab = ws.tabs.find((x) => x.id === ws.activeTab);
  if (tab) joinActiveOnStart(tab.focus, after);
  toggleOverview(false);
}

/**
 * An agent asking to put a session on screen (the server's "open": `gerdr session new / send / open / fork`).
 *   - Its own child (`parent` is `near`: a helper it started, or one it sends more work to) gets no pane: Code lists it
 *     under its parent's row while it works (CodeList childRows), a panel under its task. Splitting it beside the
 *     sender kept turning one-pane tabs into two (the person, 2026-12-07: 都应该是父子关系). Only when its parent has
 *     no row anywhere (a Work agent, a panel's conversation it doesn't own) does it get a tab, so it isn't at work unseen.
 *   - Asked for on purpose (`show`: `new --open`, `session open`, fork; or `focus`): a split beside the asker.
 *   - Anything else (a message to an unrelated closed session): a tab of its own in the workspace of its folder, never
 *     the sender's tab.
 * Not focused unless asked (the person may be typing elsewhere).
 */
export function openSessionNear(sessionId: string, near?: string, focus = false, how: { show?: boolean; parent?: string } = {}) {
  if (workProjectOf(sessionId)) {
    // An agent opening a Work conversation (`gerdr session open`): it stays in its Work view; switch there only when asked to focus
    if (focus) openInWork(sessionId);
    return;
  }
  // Its own side's layout (lib/hostView.ts), on screen or not: a panel's worker opening one leaves it in the panel
  const owner = ownerHost(sessionId);
  const mine = layoutOf(owner) ?? layoutOf("")!;
  if (locateSession(mine, sessionId)) {
    if (focus) focusSession(sessionId); // 已经开着：要焦点就切过去
    return;
  }
  const explicit = focus || !!how.show;
  const parent = how.parent ?? get().sessions[sessionId]?.parent;
  if (!explicit && near && parent === near) {
    // A panel's helper is listed by its panel; Code's under its parent's row, when the parent has one
    if (owner || ownerOf(sessionId)) return;
    if (locateSession(layoutOf("")!, near)) return;
  }
  const loc = near && explicit ? locateSession(mine, near) : undefined;
  setLayoutOf(layoutOf(owner) ? owner : "", (l) => {
    if (loc) {
      const fresh = newPane(undefined, sessionId);
      return updateTab(l, loc.tab.id, (tab) => {
        const next = split(tab, loc.pane.id, "row", fresh);
        return focus ? next : { ...next, focus: tab.focus };
      });
    }
    // Asked by a Work agent (no pane of its own), or forked from a Work conversation: into its project, in the
    // workspace for the session's folder, a new one when there is none. Its active workspace was whichever one the
    // person last had open in Code, unrelated to the session (user report: a panel's fork landed in a workspace of
    // another repo).
    // A panel's own conversation (tags.panel, e.g. a board's task) has no pane either: its project too
    const key = near ? (workProjectOf(near) ?? ownerOf(near)) : undefined;
    const project = key && spaceOfKey(key);
    const t = newTab(undefined, sessionId);
    // Into the workspace of its folder (a new one when there is none), as a tab opened from the list does
    const cwd = get().sessions[sessionId]?.cwd?.replace(/[\\/]+$/, "");
    if (cwd) {
      const space = project || currentSpace(l);
      const mine = spaceWorkspaces(l, space).filter((w) => w.cwd?.replace(/[\\/]+$/, "") === cwd);
      const hit = mine.find((w) => w.id === spaceList(l).find((s) => s.id === space)?.active) ?? mine[0];
      if (hit) return updateWs(l, hit.id, (w) => ({ ...w, tabs: [...w.tabs, t], activeTab: focus ? t.id : w.activeTab }));
      // Not made the active workspace: the person is in the panel, and Code shouldn't switch under them
      const ws: Workspace = { id: rid("w"), name: basename(cwd), cwd, tabs: [t], activeTab: t.id, space: inSpace(space) };
      return { ...l, workspaces: [...l.workspaces, ws] };
    }
    const home = project && project !== currentSpace(l) ? spaceWorkspaces(l, project) : [];
    const ws = home.find((w) => w.id === spaceList(l).find((s) => s.id === project)?.active) ?? home[0] ?? activeWs(l);
    return updateWs(l, ws.id, (w) => ({ ...w, tabs: [...w.tabs, t], activeTab: focus ? t.id : w.activeTab }));
  });
}

export type ImportNode = { sessionId: string; cwd: string } | { dir: "row" | "col"; ratio: number; a: ImportNode; b: ImportNode };

/**
 * 把从 herdr 导入的结构建成工作空间 / tab / 分屏（会话服务端已经建好）。tab 名只在和目录名不一样时才写死，
 * 不然留空让它跟着会话标题走（herdr 的 tab 名大多就是目录名）。
 */
export function addImportedWorkspaces(list: { label: string; tabs: { label: string; tree: ImportNode }[] }[]) {
  let first: string | undefined;
  setLayout((l) => {
    let next = l;
    for (const w of list) {
      const tabs: Tab[] = w.tabs.map((t) => {
        const build = (n: ImportNode): PaneNode =>
          "sessionId" in n ? newPane(undefined, n.sessionId) : { type: "split", id: rid("s"), dir: n.dir, ratio: n.ratio, a: build(n.a), b: build(n.b) };
        const root = build(t.tree);
        const firstLeaf = (n: ImportNode): ImportNode & { cwd: string } => ("sessionId" in n ? n : firstLeaf(n.a));
        const name = t.label && t.label !== basename(firstLeaf(t.tree).cwd) ? t.label : undefined;
        const focus = root.type === "pane" ? root.id : leaves(root)[0].id;
        return { id: rid("t"), root, focus, name };
      });
      const ws: Workspace = {
        id: rid("w"),
        name: w.label,
        cwd: "sessionId" in w.tabs[0].tree ? w.tabs[0].tree.cwd : undefined,
        tabs,
        activeTab: tabs[0].id,
        space: inSpace(currentSpace(l)),
      };
      first ??= ws.id;
      next = { ...next, workspaces: [...next.workspaces, ws] };
    }
    return first ? { ...next, active: first, lastActive: l.active } : next;
  });
}

/** 在旁边开一个子 agent 的只读面板；已经开着就切过去。 */
export function openSubagent(sessionId: string, toolCallId: string, title?: string) {
  // A panel is shown and its chat of this session is on it: open there, not in a Code tab out of sight (lib/subagents)
  const mounted = !codeShown() ? subagentOpener(sessionId) : undefined;
  if (mounted) return mounted(toolCallId, title);
  const hit = allLeaves(get().layout).find((x) => x.pane.sub?.sessionId === sessionId && x.pane.sub.toolCallId === toolCallId);
  if (hit) return focusPane(hit.pane.id);
  setLayout((l) => {
    const t = activeTab(l);
    const fresh: PaneLeaf = { type: "pane", id: rid("p"), sub: { sessionId, toolCallId, title } };
    return updateTab(l, t.id, (tab) => split(tab, tab.zoom ?? tab.focus, "row", fresh));
  });
}

/** keepBusy: a conversation still working keeps going (shutdownGone); a panel hosting Code closes this way. */
export function closeFocusedPane(keepBusy = false) {
  const p = focusedLeaf(get().layout);
  if (p) closePaneAt(p.id, keepBusy);
}

/**
 * Close pane `paneId`, focused or not: kept for ⇧⌘T, its terminal killed, the rest of its split fills its place (the
 * last pane of a tab takes the tab, and so does one leaving only terminals / Browser panes: closePaneWithSides), its
 * agent stopped unless keepBusy and still working. Most callers want
 * actions/close.ts closeAt instead, which follows the view's rule for what a close means.
 */
export function closePaneAt(paneId: string, keepBusy = false) {
  const at = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  if (!at) return;
  // Its terminals / Browser panes go with it when nothing else stays (closePaneWithSides): ⌘⇧T then brings the tab back whole
  const whole = !closePaneWithSides(at.tab, paneId);
  if (whole && leaves(at.tab.root).length > 1) remember({ kind: "tab", wsId: at.ws.id, index: at.ws.tabs.indexOf(at.tab), tab: at.tab });
  else rememberPane(at.ws, at.tab, at.pane);
  killTerms(whole ? leaves(at.tab.root) : [at.pane]);
  setLayout((l) => {
    const at = allLeaves(l).find((x) => x.pane.id === paneId);
    if (!at) return l;
    const next = closePaneWithSides(at.tab, paneId);
    return next ? updateTab(l, at.tab.id, () => next) : removeTab(l, at.ws, at.tab.id);
  });
  shutdownGone([at.pane], keepBusy);
}

// Closing a pane ends its agent, cancelling a turn in flight, so ⌘W / prefix+x on an agent that is mid-turn (running, or
// waiting on a permission prompt) needs a second press within 2s, the same as double Ctrl+C. Idle agents, empty panes
// and terminals close on the first press: nothing is lost there, the session can be reopened with ⌘⇧T.
let closeArmed: { paneId: string; at: number } | undefined;

export function confirmCloseFocusedPane() {
  const p = focusedLeaf(get().layout);
  const status = p?.sessionId ? get().sessions[p.sessionId]?.status : undefined;
  if (p && (status === "running" || status === "waiting")) {
    const armed = closeArmed?.paneId === p.id && Date.now() - closeArmed.at < 2000;
    if (!armed) {
      closeArmed = { paneId: p.id, at: Date.now() };
      toast(t("actionsPanes.closeArmed"), { id: "closepane", duration: 2000 });
      return;
    }
    toast.dismiss("closepane");
  }
  closeArmed = undefined;
  closeFocusedPane();
}

/**
 * 关掉显示某个会话的 pane（`gerdr session close`，别的 agent 关它开的会话）：和人手动关一样。
 * agent 那边服务端已经关了，这里只收 pane；会话记录留着（`gerdr session open` / prefix+g 能找回来）。
 */
export function closeSessionPanes(sessionId: string) {
  if (!sessionId || !locateSession(get().layout, sessionId)) return;
  setLayout((l) => {
    for (let loc = locateSession(l, sessionId); loc; loc = locateSession(l, sessionId)) {
      const tabId = loc.tab.id;
      const ws = l.workspaces.find((w) => w.tabs.some((t) => t.id === tabId));
      if (!ws) break;
      const next = closePaneWithSides(loc.tab, loc.pane.id);
      if (!next) killTerms(leaves(loc.tab.root));
      l = next ? updateTab(l, tabId, () => next) : removeTab(l, ws, tabId);
    }
    return l;
  });
}

/** 按 id 关一个 pane（不一定是焦点那个）：终端里的 shell 退出了就这样收掉。 */
export function closePaneById(paneId: string) {
  setLayout((l) => {
    for (const ws of l.workspaces)
      for (const tab of ws.tabs)
        if (findLeaf(tab.root, paneId)) {
          const next = closePane(tab, paneId);
          return next ? updateTab(l, tab.id, () => next) : removeTab(l, ws, tab.id);
        }
    return l;
  });
}

export function toggleZoom() {
  setLayout((l) => {
    const t = activeTab(l);
    if (leaves(t.root).length < 2 && !t.zoom) return l;
    if (!t.zoom && t.float?.[t.focus]) return l; // a floating pane isn't in the split to zoom
    return updateTab(l, t.id, (tab) => ({ ...tab, zoom: tab.zoom ? undefined : tab.focus }));
  });
}

/** Float a pane over the others in its tab (picture-in-picture), or dock it back where it was (layout.toggleFloat). */
export function toggleFloatPane(paneId: string) {
  setLayout((l) => {
    const hit = allLeaves(l).find((x) => x.pane.id === paneId);
    return hit ? updateTab(l, hit.tab.id, (t) => toggleFloat(t, paneId)) : l;
  });
}

/** Fold a Browser pane to a chip in its tab's corner (layout.minimizeFloat), or open it again (restoreFloat). */
export function minimizePane(paneId: string, on = true) {
  setLayout((l) => {
    const hit = allLeaves(l).find((x) => x.pane.id === paneId);
    return hit ? updateTab(l, hit.tab.id, (t) => (on ? minimizeFloat(t, paneId) : restoreFloat(t, paneId))) : l;
  });
}

// how each pane pulled out of its chip and still held (pullFromChip) was folded: put back so if pulled back in
const pulledFrom = new Map<string, boolean>();

/**
 * A minimized pane pulled out of its chip by an edge (Panes.tsx MinChip, components/ChipGrow.tsx), still held: docked
 * into the split (a pull mostly up / down) or its floating box (any other), whichever way it was folded (asked for:
 * a pull that is plainly vertical wants a column, not a box). fold: pulled back in before letting go, folded again as
 * it was, so a click on the chip later opens it the way it did before.
 */
export function pullFromChip(paneId: string, to: "dock" | "float" | "fold") {
  setLayout((l) => {
    const hit = allLeaves(l).find((x) => x.pane.id === paneId);
    if (!hit) return l;
    return updateTab(l, hit.tab.id, (t) => {
      if (to === "fold") {
        const was = pulledFrom.get(paneId);
        pulledFrom.delete(paneId);
        const m = minimizeFloat(t, paneId);
        const b = m.float?.[paneId];
        if (!b || was === undefined) return m;
        const { docked: _, ...rest } = b;
        return { ...m, float: { ...m.float, [paneId]: was ? { ...rest, docked: true } : rest } };
      }
      const b = t.float?.[paneId];
      if (!b?.min) return t;
      pulledFrom.set(paneId, !!b.docked);
      return restoreFloat({ ...t, float: { ...t.float, [paneId]: { ...b, docked: to === "dock" } } }, paneId);
    });
  });
}

/**
 * A Code Browser pane held by an edge of its box or its chip becomes `m` (lib/chipPull.ts): the layout changes to it,
 * the box and its chip turning into each other through useChipPull. chip: where a chip being pulled out of is, for
 * the box to grow out of.
 */
export function pullPane(paneId: string, m: PullMode, chip?: DOMRect) {
  const hit = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  if (!hit) return;
  const b = hit.tab.float?.[paneId];
  const now = !b ? "dock" : b.min ? "chip" : "float";
  const shown = useChipPull.getState()[paneId];
  if (now === "dock") return;
  if (m === "dock") setChipPull(paneId, "dock");
  else if (m === "float") {
    if (now === "chip") {
      setChipPull(paneId, "out");
      if (chip) growFrom.set(paneId, chip);
      pullFromChip(paneId, "float");
    } else if (shown) setChipPull(paneId, "out");
  } else if (now === "float") setChipPull(paneId, "in");
  // a chip shown as the column's preview, pulled back in: the chip again
  else if (shown === "dock") setChipPull(paneId, undefined);
}

/**
 * The gesture let go: shown as the column's preview, it docks now (the preview was where it goes); a box drawn as its
 * chip is folded once it has finished turning into it.
 */
export function pullPaneEnd(paneId: string) {
  const shown = useChipPull.getState()[paneId];
  if (shown === "dock") {
    const b = allLeaves(get().layout).find((x) => x.pane.id === paneId)?.tab.float?.[paneId];
    if (b?.min) pullFromChip(paneId, "dock");
    else if (b) toggleFloatPane(paneId);
    pulledFrom.delete(paneId);
    setChipPull(paneId, undefined);
    return;
  }
  setTimeout(() => {
    if (shown === "in" && useChipPull.getState()[paneId] === "in") pullFromChip(paneId, "fold");
    pulledFrom.delete(paneId);
    setChipPull(paneId, undefined);
  }, MORPH_MS);
}

/** A minimized pane's chip dragged elsewhere in its tab (Panes.tsx MinChip): it stays there, also when minimized again. */
export function moveMinChip(paneId: string, chip: ChipSpot) {
  setLayout((l) => {
    const hit = allLeaves(l).find((x) => x.pane.id === paneId);
    const b = hit?.tab.float?.[paneId];
    return hit && b ? updateTab(l, hit.tab.id, (t) => ({ ...t, float: { ...t.float, [paneId]: { ...b, chip } } })) : l;
  });
}

export function toggleFloatFocused() {
  setLayout((l) => {
    const t = activeTab(l);
    return updateTab(l, t.id, (tab) => toggleFloat(tab, tab.focus));
  });
}

export function focusDir(dir: "left" | "right" | "up" | "down") {
  setLayout((l) => {
    const t = activeTab(l);
    if (t.zoom) return l;
    const n = neighbor(t, dir);
    return n ? updateTab(l, t.id, (tab) => ({ ...tab, focus: n })) : l;
  });
}

export function swapDir(dir: "left" | "right" | "up" | "down") {
  setLayout((l) => updateTab(l, activeTab(l).id, (tab) => swap(tab, dir)));
}

export function cyclePane(delta: number) {
  setLayout((l) => updateTab(l, activeTab(l).id, (tab) => cycle(tab, delta)));
}

/** Focus a pane, switching to its tab / workspace / project, and show it: from Work this goes to Code (views.showCode). */
export function focusPane(paneId: string) {
  setLayout((l) => focusIn(l, paneId));
  showCode();
}

/**
 * Focus a pane in `owner`'s layout ("" = Code's, a panel key = that panel's own), on screen or not, without changing
 * what the screen shows: back / forward (nav.ts) goes to a place in the other side's layout and then switches the view.
 */
export function focusPaneOf(owner: string, paneId: string) {
  setLayoutOf(owner, (l) => focusIn(l, paneId));
}

function focusIn(l: Layout, paneId: string): Layout {
  for (const ws of l.workspaces)
    for (const tab of ws.tabs)
      if (findLeaf(tab.root, paneId))
        return selectTabIn(
          updateTab(l, tab.id, (t) => ({ ...t, focus: paneId, zoom: t.zoom ? paneId : undefined })),
          ws.id,
          tab.id,
        );
  return l;
}
