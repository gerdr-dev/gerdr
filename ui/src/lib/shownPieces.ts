import { useEffect, useSyncExternalStore } from "react";
import type { PaneLeaf } from "./layout";

/**
 * What the screen pieces drawn now are (core Section, Assistant, Browser, Tile: their slot ids; a panel's page drawn in
 * one: pagePiece), and what that means for the panes opened from them. A pane a piece opened (PaneLeaf.block: by slot,
 * it is that piece's own page moved out), or a page inside one did (PaneLeaf.from: by page, an article picked in the
 * 内容 list), has a way back while such a piece is on screen: the list lights what is in front and a click there
 * brings the pane up again. So the lists leave such a pane out (Code's list, a hosting panel's through core
 * useCodeRows' `inBlock`): listed again it was the 内容 block's articles a second time, under 其他 (the person,
 * 2026-12-11: "我在内容打开的东西，会出现在 other"; "内容列表本来就有入口了，再来一次是不是就重复了"). By page, not
 * by slot, for those: the same list drawn on another screen (the Superagent's own and a panel laid out on it each
 * have a 内容 block) is the same way back, and by slot the articles were 其他 again there, beside the list showing
 * them. Nothing drawn that leads back (taken out of the code, its screen not the one shown, the right column hidden):
 * they are listed again, so nothing open is out of reach.
 *
 * Page-wide on window, not module state: a hot update evaluates a new copy of this module beside the old one, and each
 * copy would count its own pieces (lib/keptPages.ts had that split).
 */
type Shared = { count: Map<string, number>; subs: Set<() => void>; snap: ReadonlySet<string> };
const shared: Shared = ((window as unknown as { __gerdrShownPieces?: Shared }).__gerdrShownPieces ??= {
  count: new Map(),
  subs: new Set(),
  snap: new Set(),
});

function countPiece(sid: string, on: boolean) {
  const n = (shared.count.get(sid) ?? 0) + (on ? 1 : -1);
  if (n > 0) shared.count.set(sid, n);
  else shared.count.delete(sid);
  shared.snap = new Set(shared.count.keys());
  for (const f of shared.subs) f();
}

/** The id of panel `key`'s page `path` drawn in a piece (a block's list): what the panes it opens record (PaneLeaf.from). */
export const pagePiece = (key: string, path?: string) => `${key}:${path || "/"}`;

/** Piece `sid` (a slot id, or a pagePiece) is drawn while the calling component is mounted. */
export function useShownPiece(sid: string | undefined) {
  useEffect(() => {
    if (!sid) return;
    countPiece(sid, true);
    return () => countPiece(sid, false);
  }, [sid]);
}

/** The pieces drawn now. */
export const useShownPieces = (): ReadonlySet<string> =>
  useSyncExternalStore(
    (f) => (shared.subs.add(f), () => void shared.subs.delete(f)),
    () => shared.snap,
  );

/** The pieces drawn now, outside React (an action deciding whose a pane is). */
export const shownNow = (): ReadonlySet<string> => shared.snap;

/**
 * The piece pane `p` was opened from, while that piece is drawn: then the piece is its way back, not a list's row.
 * Either of its records counts (the piece itself opened it, or a page inside one did): a pane opened by a block's ⋯ and
 * reopened later from a page in another block has both.
 */
export function openedFromShown(p: PaneLeaf, shown: ReadonlySet<string>): string | undefined {
  return [p.block, p.from].find((x): x is string => !!x && shown.has(x));
}
