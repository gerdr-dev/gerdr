// One way to close a pane, whatever asked: ⌘W / ⇧⌘W, a sidebar row's × and its 关闭 item, a pane's own ×. Each used to
// call its own close (Code's closeTab, closePaneById, closeFocusedPane), so where a panel hosting Code gives closing its
// own meaning (actions/hosted.ts) only the keys followed it: the row's × on the new-conversation page did nothing
// visible while ⌘W closed it (the person, 2026-12-03). New close buttons call closeAt.
import { allLeaves } from "../layout";
import { get, hostOrder } from "../store";
import { hostedClose } from "./hosted";
import { closePaneAt } from "./panes";
import { closeTab } from "./tabs";

/** Close pane `paneId`, or with `whole` the tab holding it, as the view on screen closes things. */
export function closeAt(paneId: string, whole = false) {
  if (hostOrder()) return hostedClose(paneId, whole);
  if (!whole) return closePaneAt(paneId);
  const at = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  if (at) closeTab(at.tab.id);
}
