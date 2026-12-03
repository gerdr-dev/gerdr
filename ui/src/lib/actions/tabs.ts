import {
  activeTab,
  activeWs,
  allLeaves,
  attach,
  closePane,
  currentSpace,
  findLeaf,
  leaves,
  locateSession,
  newPane,
  newTab,
  newWorkspace,
  rid,
  sideRows,
  spaceOf,
  spaceWorkspaces,
  updateTab,
  updateWs,
  type Side,
  type Tab,
  type Workspace,
} from "../layout";
import { get, markRead, setLayout, useStore } from "../store";
import { onlyBlank, remember } from "./reopen";
import { createInPane } from "./sessions";
import { inheritDraft, inSpace, killTerms, removeTab, selectTabIn, shutdownGone } from "./shared";
import { showCode } from "./views";
import { ownerHost, showOwner, whenKnown } from "../hostView";

// ---- tab ----

export function addTab(opts?: { workspaceId?: string; cwd?: string; agent?: string; name?: string; sessionId?: string; after?: string; before?: string }) {
  setLayout((l) => {
    const ws = opts?.workspaceId ? (l.workspaces.find((w) => w.id === opts.workspaceId) ?? activeWs(l)) : activeWs(l);
    const draft = opts?.sessionId
      ? undefined
      : { ...(inheritDraft(l) ?? {}), ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(opts?.agent ? { agent: opts.agent } : {}) };
    const t = newTab(draft, opts?.sessionId, opts?.name);
    const tabs = [...ws.tabs];
    let at = tabs.length;
    if (opts?.after) at = tabs.findIndex((x) => x.id === opts.after) + 1;
    if (opts?.before)
      at = Math.max(
        0,
        tabs.findIndex((x) => x.id === opts.before),
      );
    tabs.splice(at, 0, t);
    return selectTabIn(
      updateWs(l, ws.id, (w) => ({ ...w, tabs })),
      ws.id,
      t.id,
    );
  });
  showCode(); // a new tab is opened to be seen
}

/**
 * A conversation with no tab yet, brought up (a notification, the inbox, the running list, a Work panel's "open in
 * Code"): it goes in the workspace for its directory (the one whose directory is its cwd, or the closest one above
 * it), else a new workspace for that directory, like the server places what a Work starts. Not the workspace on screen:
 * a board's worker in another repository ended up in whatever workspace the user happened to be looking at.
 */
export function addTabForSession(sessionId: string) {
  whenKnown(sessionId, () => addKnownTab(sessionId));
}
function addKnownTab(sessionId: string) {
  const s = get().sessions[sessionId];
  const cwd = (s?.cwd ?? "").replace(/\/+$/, "");
  // In its own side's layout (lib/hostView.ts): a panel's conversation in that panel's own panes, the rest in Code's.
  // The screen goes there first, so what follows acts on that layout
  showOwner(ownerHost(sessionId));
  if (!cwd) return addTab({ sessionId });
  setLayout((l) => {
    const space = currentSpace(l);
    let best: Workspace | undefined;
    for (const w of spaceWorkspaces(l, space)) {
      const wc = (w.cwd ?? "").replace(/\/+$/, "");
      if (wc && (cwd === wc || cwd.startsWith(wc + "/")) && wc.length > (best?.cwd?.length ?? -1)) best = w;
    }
    const t = newTab(undefined, sessionId);
    if (best)
      return selectTabIn(
        updateWs(l, best.id, (w) => ({ ...w, tabs: [...w.tabs, t] })),
        best.id,
        t.id,
      );
    const w = { ...newWorkspace(cwd.split("/").pop() || cwd, cwd), space: inSpace(space) };
    const fresh = { ...w, tabs: [t], activeTab: t.id };
    return { ...l, workspaces: [...l.workspaces, fresh], active: fresh.id, lastActive: l.active };
  });
}

export function selectTab(index: number) {
  setLayout((l) => {
    const ws = activeWs(l);
    const t = ws.tabs[index];
    return t ? selectTabIn(l, ws.id, t.id) : l;
  });
}

export function stepTab(delta: number) {
  setLayout((l) => {
    const ws = activeWs(l);
    const i = ws.tabs.findIndex((t) => t.id === ws.activeTab);
    const t = ws.tabs[(i + delta + ws.tabs.length) % ws.tabs.length];
    return selectTabIn(l, ws.id, t.id);
  });
}

// The tab focused before the current one, across workspaces (and sessions). Workspace.lastTab only knows its own
// workspace, so jumping between two tabs in different workspaces had no shortcut. Kept in memory per window: it's
// "where I just was", not layout. A tab that was closed doesn't become the previous one (it can't be returned to).
let curTab = activeTab(get().layout).id;
let prevTab = "";
useStore.subscribe((s, p) => {
  if (s.layout === p.layout) return;
  const id = activeTab(s.layout).id;
  if (id === curTab) return;
  if (curTab && s.layout.workspaces.some((w) => w.tabs.some((t) => t.id === curTab))) prevTab = curTab;
  curTab = id;
});

/** Back to the previously focused tab, in whatever workspace it is; focus lands on the pane it had when you left. */
export function lastTab() {
  setLayout((l) => {
    const ws = l.workspaces.find((w) => w.tabs.some((t) => t.id === prevTab));
    return ws ? selectTabIn(l, ws.id, prevTab) : l;
  });
}

export function closeTab(tabId?: string, keepBusy = false) {
  const l = get().layout;
  const ws = l.workspaces.find((w) => w.tabs.some((t) => t.id === (tabId ?? activeWs(l).activeTab))) ?? activeWs(l);
  const id = tabId ?? ws.activeTab;
  const tab = ws.tabs.find((t) => t.id === id);
  if (tab && !onlyBlank(ws, tab)) remember({ kind: "tab", wsId: ws.id, index: ws.tabs.indexOf(tab), tab });
  killTerms(tab ? leaves(tab.root) : []);
  setLayout((l) => {
    const w = l.workspaces.find((x) => x.id === ws.id);
    return w ? removeTab(l, w, id) : l;
  });
  shutdownGone(tab ? leaves(tab.root) : [], keepBusy);
}

export function renameTab(tabId: string, name: string) {
  setLayout((l) => updateTab(l, tabId, (t) => ({ ...t, name: name.trim() || undefined })));
}

export function moveTab(wsId: string, from: number, to: number) {
  setLayout((l) =>
    updateWs(l, wsId, (w) => {
      const tabs = [...w.tabs];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t);
      return { ...w, tabs };
    }),
  );
}

/**
 * 把 fromId 这个 tab 整个并进 toId（拖 tab 到别的 tab 上 / 别的 pane 的某一边）：它的分屏原样搬过去，
 * 贴在 paneId 那个 pane（不给 = 整个 tab）的 side 那边，焦点跟过去。会话、终端都不动，只是换个地方显示。
 * 反过来拆开用 paneToTab。
 */
export function mergeTab(fromId: string, toId: string, paneId: string | undefined, side: Side) {
  if (fromId === toId) return;
  setLayout((l) => {
    const fw = l.workspaces.find((w) => w.tabs.some((t) => t.id === fromId));
    const from = fw?.tabs.find((t) => t.id === fromId);
    const tw = l.workspaces.find((w) => w.tabs.some((t) => t.id === toId));
    if (!fw || !from || !tw) return l;
    let out = updateTab(l, toId, (t) => ({ ...attach(t, paneId, side, from.root), focus: from.focus }));
    out = removeTab(
      out,
      out.workspaces.find((w) => w.id === fw.id)!,
      fromId,
    );
    // 「上一个 tab」别指向刚被并掉的那个
    const gone = (id?: string) => !id || id === fromId || id === toId;
    const last = !gone(tw.activeTab) ? tw.activeTab : !gone(tw.lastTab) ? tw.lastTab : undefined;
    out = updateWs(out, tw.id, (w) => ({ ...w, activeTab: toId, lastTab: last }));
    return tw.id === l.active ? out : { ...out, active: tw.id, lastActive: l.active };
  });
}

/** 把一个 pane 拆出来单独成一个 tab，放在原 tab 后面：合并 tab 的反操作。tab 里只有它一个时不动。 */
export function paneToTab(paneId: string) {
  setLayout((l) => {
    for (const w of l.workspaces)
      for (const t of w.tabs) {
        const p = findLeaf(t.root, paneId);
        if (!p) continue;
        const rest = closePane(t, paneId);
        if (!rest) return l;
        const nt: Tab = { id: rid("t"), root: p, focus: p.id };
        return updateWs(l, w.id, (w) => ({ ...w, tabs: w.tabs.flatMap((x) => (x.id === t.id ? [rest, nt] : [x])), activeTab: nt.id, lastTab: t.id }));
      }
    return l;
  });
}

/**
 * 拖 pane 标题栏把一个 pane 挪走：贴到 tabId 那个 tab 里 paneId 那个 pane（不给 = 整个 tab）的 side 那边（同一个 tab 里换位置也走这里），
 * 或者单独成一个新 tab，插在 wsId 那个工作空间的第 index 个（不给 = 最后）。焦点跟过去。
 * tab 里只有它一个时不动 —— 那种情况拖的是整个 tab（mergeTab / moveTab / moveTabToWorkspace）。
 */
export function movePane(paneId: string, to: { tabId: string; paneId?: string; side: Side } | { wsId: string; index?: number }) {
  setLayout((l) => {
    const src = allLeaves(l).find((x) => x.pane.id === paneId);
    const rest = src && closePane(src.tab, paneId);
    if (!src || !rest) return l;
    let out = updateTab(l, src.tab.id, () => rest);
    let wsId: string;
    if ("tabId" in to) {
      const tw = out.workspaces.find((w) => w.tabs.some((t) => t.id === to.tabId));
      if (!tw || (to.paneId && to.paneId === paneId)) return l;
      wsId = tw.id;
      out = updateTab(out, to.tabId, (t) => ({ ...attach(t, to.paneId, to.side, src.pane), focus: paneId }));
      out = updateWs(out, wsId, (w) => (w.activeTab === to.tabId ? w : { ...w, activeTab: to.tabId, lastTab: w.activeTab }));
    } else {
      if (!out.workspaces.some((w) => w.id === to.wsId)) return l;
      wsId = to.wsId;
      const nt: Tab = { id: rid("t"), root: src.pane, focus: paneId };
      out = updateWs(out, wsId, (w) => {
        const tabs = [...w.tabs];
        tabs.splice(to.index ?? tabs.length, 0, nt);
        return { ...w, tabs, activeTab: nt.id, lastTab: w.activeTab };
      });
    }
    return wsId === l.active ? out : { ...out, active: wsId, lastActive: l.active };
  });
}

/** Bring a sidebar session into the chosen split. Sessions without a pane open directly at the drop point. */
export function splitWithSession(session: string, to: { tabId: string; paneId: string; side: Side }) {
  const { layout, sessions } = get();
  const target = allLeaves(layout).find(({ tab, pane }) => tab.id === to.tabId && pane.id === to.paneId);
  if (!target || !sessions[session]) return;
  const source = locateSession(layout, session);
  if (source?.pane.id === to.paneId) return;
  if (!source) {
    const fresh = newPane(undefined, session);
    setLayout((l) => {
      const next = updateTab(l, to.tabId, (tab) => ({ ...attach(tab, to.paneId, to.side, fresh), focus: fresh.id }));
      return selectTabIn(next, target.ws.id, to.tabId);
    });
  } else if (source.tab.root.type === "pane") {
    mergeTab(source.tab.id, to.tabId, to.paneId, to.side);
  } else {
    movePane(source.pane.id, to);
  }
  markRead(session);
}

/**
 * Move a pane into workspace wsId (at the end, switching to it): alone in its tab, the whole tab moves; in a split,
 * it leaves as a new tab. Nothing happens when it is already there. The new-session page uses it so a session started
 * in another workspace's folder lands in that workspace, not in the one the empty pane happened to be in.
 */
export function movePaneToWorkspace(paneId: string, wsId: string) {
  const loc = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  if (!loc || loc.ws.id === wsId) return;
  if (loc.tab.root.type === "pane") moveTabToWorkspace(loc.tab.id, wsId);
  else movePane(paneId, { wsId });
}

/** 把 tab 挪到另一个工作空间（拖到侧栏的工作空间上）：放到最后、切过去看着它。 */
export function moveTabToWorkspace(tabId: string, wsId: string, index?: number) {
  setLayout((l) => {
    const fw = l.workspaces.find((w) => w.tabs.some((t) => t.id === tabId));
    const tab = fw?.tabs.find((t) => t.id === tabId);
    if (!fw || !tab || fw.id === wsId || !l.workspaces.some((w) => w.id === wsId)) return l;
    // Its panes' sidebar places go too: they follow the tab to the new workspace's group
    const ids = new Set(leaves(tab.root).map((p) => p.id));
    const off = (xs?: string[]) => (xs?.some((id) => ids.has(id)) ? xs.filter((id) => !ids.has(id)) : xs);
    l = { ...l, workspaces: l.workspaces.map((w) => (off(w.rows) === w.rows && off(w.pins) === w.pins ? w : { ...w, rows: off(w.rows), pins: off(w.pins) })) };
    const out = updateWs(removeTab(l, fw, tabId), wsId, (w) => {
      const tabs = [...w.tabs];
      tabs.splice(index ?? tabs.length, 0, tab);
      return { ...w, tabs, activeTab: tab.id, lastTab: w.activeTab };
    });
    return { ...out, active: wsId, lastActive: l.active };
  });
}

/**
 * The sidebar only: list pane `paneId` in group `wsId` at `index` (counted without it). Tabs and splits stay as they are:
 * the sidebar's groups are just how the list is arranged (layout.sideRows). A group shows its pins first, then the rest
 * by activity, so a drop among the pins (or just below them) pins it there, and a drop lower down unpins it: the order
 * there isn't the hand's. Dropped lower in another workspace's group, it is listed there without a pin.
 */
export function placeRow(paneId: string, wsId: string, index: number) {
  setLayout((l) => {
    const owner = allLeaves(l).find((x) => x.pane.id === paneId);
    const rows = owner && sideRows(l, spaceOf(owner.ws)).get(wsId);
    if (!owner || !rows) return l;
    const pins = rows.filter((r) => r.pinned && r.pane.id !== paneId).map((r) => r.pane.id);
    const pin = index <= pins.length;
    if (pin) pins.splice(index, 0, paneId);
    const away = !pin && owner.ws.id !== wsId;
    const drop = (ids?: string[]) => (ids?.includes(paneId) ? ids.filter((x) => x !== paneId) : ids);
    return {
      ...l,
      workspaces: l.workspaces.map((w) => {
        const rows = drop(w.rows);
        const next = w.id === wsId ? { ...w, pins, rows: away ? [...(rows ?? []), paneId] : rows } : { ...w, pins: drop(w.pins), rows };
        return next.rows === w.rows && next.pins === w.pins ? w : next;
      }),
    };
  });
}

/** Keep a row at the top of its sidebar group (after the ones already kept there), or let it sort by activity again. */
export function pinRow(paneId: string, wsId: string, on: boolean) {
  const owner = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  const rows = owner && sideRows(get().layout, spaceOf(owner.ws)).get(wsId);
  if (rows) placeRow(paneId, wsId, on ? rows.filter((r) => r.pinned && r.pane.id !== paneId).length : Infinity);
}

/** 复制一个 tab：同样的分屏结构，每个 pane 用同样的 agent / 目录开新会话（对话本身复制不了）。 */
export async function duplicateTab(tabId: string, where: "after" | "before") {
  const l = get().layout;
  const ws = l.workspaces.find((w) => w.tabs.some((t) => t.id === tabId));
  const tab = ws?.tabs.find((t) => t.id === tabId);
  if (!ws || !tab) return;
  const { sessions } = get();
  const clone = (n: any): any => {
    if (n.type === "pane") {
      const s = n.sessionId ? sessions[n.sessionId] : undefined;
      // 终端复制不了里面的东西：留一个同目录的空 pane，在那儿点「终端」再开
      return { type: "pane", id: rid("p"), draft: s ? { agent: s.agent, cwd: s.cwd } : n.term ? { cwd: n.term.cwd } : n.draft };
    }
    return { ...n, id: rid("s"), a: clone(n.a), b: clone(n.b) };
  };
  const root = clone(tab.root);
  const t: Tab = { id: rid("t"), name: tab.name, root, focus: leaves(root)[0].id };
  setLayout((l) =>
    selectTabIn(
      updateWs(l, ws.id, (w) => {
        const tabs = [...w.tabs];
        const i = tabs.findIndex((x) => x.id === tabId);
        tabs.splice(where === "after" ? i + 1 : i, 0, t);
        return { ...w, tabs };
      }),
      ws.id,
      t.id,
    ),
  );
  // 一个 pane 的直接开起来；多个的留着让人逐个确认（一下子起好几个 agent 进程太重）。
  const ls = leaves(root);
  if (ls.length === 1 && ls[0].draft?.agent && ls[0].draft?.cwd) {
    await createInPane(ls[0].id, { agent: ls[0].draft.agent, cwd: ls[0].draft.cwd });
  }
}
