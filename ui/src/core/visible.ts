import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * Whether a panel is on screen. Gerdr keeps a panel mounted (hidden) while another panel or Code is shown, and a
 * panel's page lives inside gerdr's own page, so `document.visibilityState` says "visible" the whole time the app is
 * open: pages that polled "while visible" polled all day (two installs of one panel were ~1 function run a second).
 * WorkView sets each panel's state; PanelKeyContext tells the hook which panel it is in.
 */
export const PanelKeyContext = createContext<string | null>(null);

/**
 * Where a panel's page is drawn when it isn't its own whole screen (null there): a pane on the right ("pane",
 * components/PanelPane.tsx) or a page inside a panel's page or a screen region ("side", core PanelPart / Section), `id` being the pane's or the
 * piece's.
 */
export type PanelPlace = {
  id: string;
  place: "pane" | "side";
  /** drawn in a screen piece (core PanelPart, a Section's, an Assistant's page): lib/shownPieces pagePiece, recorded as
   * PaneLeaf.from on the panes it opens */
  from?: string;
  /** drawn in the list's box (a block under the list, or in a panel's own list): Gerdr keeps the list's margins round
   * it, 6px each side and the scrollbar's gutter, so the page draws its rows without side margins of its own and they
   * line up with the list's */
  inList?: boolean;
  /** a pane that has the keyboard (its tab shown and this its focused pane), as a chat pane's `focused`: core usePaneFocused */
  focused?: boolean;
};
export const PanelPaneContext = createContext<PanelPlace | null>(null);

/**
 * The place id of a panel's root mounted out of sight while its screen is another's (ui.json "base",
 * components/LayoutEdit.tsx ScreenAdditions). Only that mount and a panel's own whole-screen one draw its screen's
 * regions (core UnderList / RightColumn): its page opened in a pane or nested in another page drew them a second time.
 */
export const SCREEN_MOUNT = "screen";

/**
 * The panel's list drawn in its own Code (core CodeView's sidebar): like a page in a section (core Section), what is
 * picked there opens beside it as a pane (core useOpenPage), as the panel's own page is hidden under Code.
 */
export const CodeSideContext = createContext(false);

/**
 * Inside a block's body that sits in the list's box (core Section / Assistant under the list, or in a panel's own list):
 * Gerdr keeps the list's margins round it, and a page drawn there (core PanelPart) is told so (PanelPlace.inList).
 */
export const ListBoxContext = createContext(false);

const shown = new Map<string, boolean>();
// Panes showing a panel's page right now (tab in front, layout on screen), by panel: the panel counts as shown while
// its own page is or any of these is
const inPanes = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const f of listeners) f();
};

export function setPanelShown(key: string, on: boolean) {
  if (shown.get(key) === on) return;
  shown.set(key, on);
  changed();
}

/** Pane or block `pane` shows panel `key`'s page (on) or no longer does: it says so as it comes and goes from sight. */
export function setPanelPaneShown(key: string, pane: string, on: boolean) {
  const set = inPanes.get(key) ?? new Set<string>();
  if (set.has(pane) === on) return;
  if (on) set.add(pane);
  else set.delete(pane);
  inPanes.set(key, set);
  changed();
}

/** Whether pane or block `pane` ("" = the panel's own screen) is showing panel `key`'s page right now (in front, on screen). */
export const isPlaceShown = (key: string, pane: string) => (pane ? !!inPanes.get(key)?.has(pane) : shown.get(key) === true);

/** Called whenever a panel or one of its panes / blocks comes into or goes out of sight. */
export function onShownChange(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

const shownAnywhere = (key: string) => shown.get(key) === true || !!inPanes.get(key)?.size;

function subscribe(f: () => void) {
  listeners.add(f);
  document.addEventListener("visibilitychange", f);
  return () => {
    listeners.delete(f);
    document.removeEventListener("visibilitychange", f);
  };
}

/** True while this panel is the one on screen and the window isn't hidden. Outside a panel: the window alone. */
export function usePanelVisible(): boolean {
  const key = useContext(PanelKeyContext);
  return useSyncExternalStore(subscribe, () => document.visibilityState === "visible" && (key == null || shown.get(key) !== false || !!inPanes.get(key)?.size));
}

/** Whether panel `key` is the one on screen (WorkView's state; unknown counts as not). */
export const isPanelShown = (key: string) => shownAnywhere(key) && document.visibilityState === "visible";

/**
 * Where this panel's page is drawn when it isn't its own whole screen (null there): a pane on the right, or inside another
 * page or a section (core PanelPart / Section). It then has that width only, with Gerdr's list beside it: no menu column of its own, laid
 * out by its own width (core usePanelPane, the panel guide).
 */
export const usePanelPane = (): PanelPlace | null => useContext(PanelPaneContext);

/**
 * Whether this page is in the pane that has the keyboard, the way a conversation's pane knows it (Panes.tsx focused):
 * for a page with an input box that should behave like the chat's composer (focused when the pane is, typing anywhere
 * in it lands there). False on a panel's own screen and in a side piece, which have no pane focus.
 */
export const usePaneFocused = (): boolean => useContext(PanelPaneContext)?.focused === true;
