import { useMemo, useSyncExternalStore } from "react";
import { activeWs, allLeaves, findLeaf, type PaneLeaf } from "./layout";
import { layoutEditOn } from "./layoutEdit";
import { get, hostsCode, panelKeyOn, useStore } from "./store";

/**
 * What the main area is on: the panel looked at last and, when that is a conversation (a Superagent task, an agent a
 * panel started), the conversation. The screen's pieces follow it (core/sections.tsx): an Assistant shows that
 * panel's assistant, a following Browser that thing's page. It is the panel of the pane in front (a
 * panel's page; a conversation a panel started), or of a section the person touched. A pane in front with no panel (a
 * terminal, a browser, Code's own conversation) leaves it as it was.
 *
 * Why: the person wanted the right column linked to the main area, the agent of what they work on beside it by itself
 * (2026-12-09: "当我切换到内容页面来的时候右边就直接换成内容页面的 agent，当我正在看任务的时候，右边就应该是秘书"; "右侧布局应该和
 * 主布局有联动的关系"), not a fixed block per agent to pick from.
 */
export type Looked = { panel: string; session?: string };
let current: Looked = { panel: "" };
const subs = new Set<() => void>();

function setLooked(next: Looked) {
  if (!next.panel || (next.panel === current.panel && next.session === current.session)) return;
  current = next;
  for (const f of subs) f();
}

/** What the main area is on ({ panel: "" } until a panel's thing is). */
export function useLooked(): Looked {
  const seen = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => current,
  );
  // A panel drawing its own pages has no panes on screen: the main area is on the panel itself, not on the pane last
  // looked at, which is out of sight
  const own = useStore((s) => (hostsCode(s) ? "" : panelKeyOn(s)));
  return useMemo(() => (own ? { panel: own } : seen), [own, seen]);
}

/**
 * The panel whose assistant's chat in the right column was touched last, after any pane ("" = a pane was). A panel of
 * pages marks that conversation's row as the current one then (core/PagesView.tsx): the layout's focus only knows panes.
 */
let columnChat = "";

export function setColumnChat(key: string) {
  if (key === columnChat) return;
  columnChat = key;
  for (const f of subs) f();
}

export const useColumnChat = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => columnChat,
  );

/** What pane `p` shows, as Looked: a panel's page, or a conversation a panel started (panel "" otherwise). */
function paneOf(s: ReturnType<typeof get>, p: PaneLeaf | null | undefined): Looked {
  if (!p) return { panel: "" };
  if (p.panel) return { panel: p.panel.key };
  const sid = p.sessionId ?? p.sub?.sessionId;
  return { panel: (sid && s.sessions[sid]?.tags?.panel) || "", ...(sid ? { session: sid } : {}) };
}

/** The pane in front: the focused (or zoomed) one of the tab on screen. */
export function frontLeaf(s: ReturnType<typeof get>): PaneLeaf | null {
  const ws = activeWs(s.layout);
  const tab = ws.tabs.find((t) => t.id === ws.activeTab);
  return (tab && findLeaf(tab.root, tab.zoom ?? tab.focus)) || null;
}

/** The attribute a section carries with the panel it shows (core/sections.tsx): a touch there makes it the one looked at. */
export const LOOKED_ATTR = "data-looked-panel";

let started = false;
/**
 * Follow what the main area is on (once, at start-up, with lib/compose's startCompose): another pane coming in front (a task
 * picked in the list, a tab switched), and a press in a pane or a block, which is also how the pane already in front
 * wins back from a block touched since.
 */
export function startLooked() {
  if (started) return;
  started = true;
  let shown = "";
  const follow = (s: ReturnType<typeof get>) => {
    const pane = frontLeaf(s);
    const at = paneOf(s, pane);
    // Only another pane, or another thing in it, counts: the layout changes all the time (a path saved, a split
    // dragged). What is in it too: a panel's screen first comes up as a blank pane its home page then fills, and by the
    // pane alone the panel left behind stayed (剪辑台 had the Superagent's secretary on its right, the person, 2026-12-22)
    const now = [s.layoutOwner, pane?.id, at.panel, at.session].join("\n");
    if (now === shown) return;
    const moved = !shown.startsWith(`${s.layoutOwner}\n`);
    shown = now;
    setColumnChat("");
    // Come to another panel's screen with nothing of a panel in front (a browser, a terminal): that panel, not the last
    setLooked(at.panel || !moved ? at : { panel: s.layoutOwner });
  };
  follow(get());
  useStore.subscribe((s, prev) => {
    if (s.layout !== prev.layout || s.layoutOwner !== prev.layoutOwner) follow(s);
  });
  window.addEventListener(
    "pointerdown",
    (e) => {
      // Arranging blocks is not looking at them: a press to drag one in edit mode leaves the assistant as it is
      if (layoutEditOn()) return;
      const el = e.target instanceof Element ? e.target : null;
      const block = el?.closest(`[${LOOKED_ATTR}]`);
      if (el?.closest("[data-pane-id]")) setColumnChat("");
      else if (block && el?.closest('[data-region="RightColumn"] [data-composer-scope]')) setColumnChat(block.getAttribute(LOOKED_ATTR) ?? "");
      if (block) return setLooked({ panel: block.getAttribute(LOOKED_ATTR) ?? "" });
      const id = el?.closest("[data-pane-id]")?.getAttribute("data-pane-id");
      if (id) setLooked(paneOf(get(), allLeaves(get().layout).find((x) => x.pane.id === id)?.pane));
    },
    { capture: true, passive: true },
  );
}
