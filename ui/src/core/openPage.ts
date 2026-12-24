import { useContext, useLayoutEffect, useMemo } from "react";
import { startOpenDrag, type SplitOpen } from "@/components/TabDrag";
import { closeAt, openPanelView, panelPathOf, panelViewPane, setPanelPaneTitle, setPanelViewPath } from "@/lib/actions";
import { get, useStore } from "@/lib/store";
import { CodeSideContext, PanelKeyContext, PanelPaneContext } from "./visible";

/**
 * For a list a panel draws as a list's width: another page or a section (core PanelPart / Section, usePanelPane place "side") or the
 * panel's own list in its own Code (CodeView's sidebar), or anywhere on the screen of a panel hosting Code. Opens page `path` of this panel on the right, in a pane (one
 * already showing that page comes forward), while the list stays as it is: the 内容 panel's articles, the list on the
 * left, the article on the right. Null anywhere else: the page navigates itself there.
 */
export function useOpenPage(opts?: { fromPane?: boolean }): ((path: string) => void) | null {
  const key = useContext(PanelKeyContext);
  const where = useContext(PanelPaneContext);
  const side = useContext(CodeSideContext);
  // A panel that hosts Code (CodeView) has panes on its own screen too, also outside its list (the part around
  // CodeView that runs the list's clicks, ⌘K and the inbox: the Superagent's Fusion)
  const hosts = useStore((s) => !!key && !!s.codeHosts[key]);
  const on = !!key && (where?.place === "side" || (side && !where) || (hosts && (!where || (opts?.fromPane === true && where.place === "pane"))));
  // Its home is where it was opened: the list it came from is beside it, so no "‹" back to the panel's home page
  // Opened from a page drawn in a screen piece (an article from the 内容 list): left out of the lists while a piece
  // draws that page (PaneLeaf.from, lib/shownPieces.ts)
  const from = where?.from;
  // A page in a pane of a split opens the next one in that same pane, with its ‹ back to where it was: a panel dragged
  // whole into another's split stays inside its pane (docs/dev/OWNERSHIP.md rule 3). Answering null left the
  // Superagent's 待办 doing nothing there on a click; a page that navigates itself got the same result
  const here = where?.place === "pane" && !on ? where.id : undefined;
  return useMemo(
    () =>
      on ? (path: string) => openPanelView({ key: key!, path, home: path }, undefined, from) : here ? (path: string) => setPanelViewPath(here, path) : null,
    [key, on, from, here],
  );
}

/**
 * For a panel's rows that stand for its pages (the 内容 panel's articles): dragged, a row opens its page split where it is
 * dropped, as everything else dragged in Gerdr does (the person, 2026-12-24: 我们所有地方的拖拽都是分屏). Dropped on a
 * message box, `text` goes in it; `own`: the list's own sorting (TabDrag SplitOpen). Call it from the row's
 * onPointerDown. The same pointer drag as a pane's, not an HTML one: that can't share its preview or its ghost. Not for a
 * finger, whose press is a scroll or a menu. Null outside a panel.
 */
export type DragPage = { path: string; title: string; text?: string; own?: SplitOpen["own"] };
export function useDragPage(): ((e: React.PointerEvent<HTMLElement>, what: DragPage) => void) | null {
  const key = useContext(PanelKeyContext);
  // Opened from a screen piece (a block of the list), as a click there is (useOpenPage)
  const from = useContext(PanelPaneContext)?.from;
  return useMemo(
    () =>
      key
        ? (e, { path, title, text, own }) => {
            if (e.button !== 0 || e.pointerType === "touch") return;
            const view = { key, path, home: path };
            // The row whole, buttons in it included: a name in a tree is a button, and a press on it is still a click
            // until the pointer moves
            const press = { button: 0, pointerType: e.pointerType, pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY };
            startOpenDrag(
              { ...press, target: e.currentTarget, currentTarget: e.currentTarget } as unknown as React.PointerEvent<HTMLElement>,
              { open: (to) => openPanelView(view, to, from), from: panelViewPane(get().layout, view)?.pane.id, text, own },
              { label: title },
            );
          }
        : null,
    [key, from],
  );
}

/**
 * Closes the pane this page is in, as its × does (actions/close.ts closeAt: the view's own rule for a close); null
 * anywhere but a pane. For a page whose thing is gone (a to-do dropped from its own menu: the person, 2026-12-14, 「丢掉
 * 的就不要停留显示在这里了」), which would otherwise sit there showing what no longer applies.
 */
export function useClosePane(): (() => void) | null {
  const where = useContext(PanelPaneContext);
  const pane = where?.place === "pane" ? where.id : undefined;
  return useMemo(() => (pane ? () => closeAt(pane) : null), [pane]);
}

/**
 * The page in a pane names what it shows (an article's title): the pane's head, its row and its tab say that instead
 * of the panel's name. Anywhere else (its own screen, a sidebar block) it does nothing. Kept in the layout, so a tab
 * still says it while its page isn't drawn; a page that moves to another path drops it.
 */
export function usePageTitle(title: string | undefined) {
  const where = useContext(PanelPaneContext);
  const pane = where?.place === "pane" ? where.id : undefined;
  const name = title?.trim() || undefined;
  // Before the frame is drawn, the old page's title going and the new one's coming in one commit: apart, the panel's name
  // showed for a frame between the two (the person, 2026-12-14: 在切换的时候上面会闪烁)
  useLayoutEffect(() => {
    if (!pane) return;
    const at = panelPathOf(pane);
    setPanelPaneTitle(pane, name);
    // Only when the pane has gone on to another page: one that is merely not drawn any more keeps its title
    return () => {
      if (panelPathOf(pane) !== at) setPanelPaneTitle(pane, undefined);
    };
  }, [pane, name]);
}
