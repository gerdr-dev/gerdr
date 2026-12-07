// The keys while a panel hosts Code (core CodeView) and gave its list's order (core useCodeOrder). Its list shows
// conversations by where they stand, not Code's tabs and workspaces, so the keys that mean "the Nth", "the next" or
// "a workspace" went somewhere the list doesn't show: ⇧⌘] stepped through one workspace's tabs, ⌘W landed on the
// next tab of a workspace nobody sees (or on a blank new-conversation page), the workspace keys switched or closed
// workspaces the panel hides (the person, 2026-11-25: 「快捷键应该直接作用到面板上」). Here they go by the list.
// The pane keys (split, ⌘D, focus, zoom…) still act on what is on screen, as in Code.
import type { KeyAction } from "../keys";
import { codeCloseFallback } from "../codeMenu";
import { activeTab, allLeaves, blankLeaf, findLeaf, leaves, locateSession, type Tab } from "../layout";
import { focusedSession, get, hostOrder, markRead, useStore } from "../store";
import { toggleOverview } from "../overview";
import { closePaneAt, closeSessionPanes, focusPane } from "./panes";
import { addTabForSession, closeTab } from "./tabs";

type Run = () => void;

/** As core showInCodeView: its pane when it has one, else a tab for it. Also the phone's swipe between conversations (PhonePager). */
export function show(id: string) {
  toggleOverview(false);
  const loc = locateSession(get().layout, id);
  if (loc) focusPane(loc.pane.id);
  else addTabForSession(id);
  markRead(id);
}

const order = () => hostOrder() ?? [];
const here = () => focusedSession(get().layout);

/** The next / previous row of the list (round), from the conversation in front; the first / last when it isn't listed. */
function step(d: 1 | -1) {
  const ids = order();
  if (!ids.length) return;
  const i = ids.indexOf(here() ?? "\0");
  show(ids[i < 0 ? (d > 0 ? 0 : ids.length - 1) : (i + d + ids.length) % ids.length]);
}

// ⌘E: the conversation shown before this one, and back again (as Code's last tab)
let shown: { now?: string; before?: string } = {};
useStore.subscribe((s) => {
  if (!hostOrder(s)) return;
  const id = focusedSession(s.layout);
  if (id && id !== shown.now) shown = { now: id, before: shown.now };
});
function previous() {
  const id = shown.before;
  if (id && get().sessions[id]) show(id);
}

/**
 * Closing a pane, or its whole tab, where the list is tasks, not tabs (the person, 2026-11-25: 任务和窗口的概念不应该暴露出来,
 * and a ⌘W that only moved to the next row meant nothing anyone could tell). It acts only where there is something to
 * close that one can see go:
 *   - a split: that part of it goes, the rest of the tab fills its place (Code's own close). A task's pane goes this way
 *     only when another task is in the split: beside a Browser pane or a terminal it is still the task on screen, so its
 *     close is the panel's question as below. Closing it as a pane once let the Browser fill the tab, and closing that
 *     brought the task back (the person, 2026-12-04: 只有一个任务 pane 就进入这个弹窗);
 *   - a new conversation not spoken to yet (⌘T's, or the new-conversation page): it goes (a panel lists an empty task of
 *     its own only while it's on screen, so ⇧⌘T brings back the same task) and, when it was the one in front, the one
 *     shown before it comes back. That step is what makes it go from the list: Code keeps a blank tab in every
 *     workspace, so closing the last one of its workspace only put a new blank one in front, and the row stayed;
 *   - a task alone on screen: Gerdr closes nothing (a task isn't closed; it ends by moving it to 已完成) and hands the key
 *     to the panel (core useCodeCloseFallback): a task board asks where the task goes now (the person, 2026-11-26).
 * Nothing it closes is stopped while working, and there is no second press to confirm.
 * Every way of closing comes here (⌘W, Ctrl+D, a row's × and 关闭, a pane's ×: actions/close.ts closeAt). The row's
 * × and menu once went straight to Code's closeTab and did nothing visible on the new-conversation page, while ⌘W
 * worked (the person, 2026-12-03).
 */
export function hostedClose(paneId: string, whole: boolean) {
  const l = get().layout;
  const at = allLeaves(l).find((x) => x.pane.id === paneId);
  if (!at) return;
  const split = !whole && leaves(at.tab.root).length > 1;
  const id = at.pane.sessionId;
  if (!hostedEmpty(id) && (!split || tasksIn(at.tab) < 2)) return codeCloseFallback(paneId, id);
  const front = activeTab(l).focus === paneId;
  // The one seen before: the new-conversation page has no conversation, so the last one seen is still "now"
  const back = id ? shown.before : shown.now;
  if (whole) closeTab(at.tab.id, true);
  else closePaneAt(paneId, true);
  if (split || !front) return;
  const ids = order();
  const to = back && back !== id && get().sessions[back] ? back : ids.find((x) => x !== id);
  if (to) show(to);
}

/**
 * A conversation closed by someone else (`gerdr session close`; a task board closes a task's when it moves to 已完成):
 * its panes go. While a panel lists tasks, the one shown before comes back when that left the new-conversation page
 * in front (its workspace's last tab gone, Code keeps a blank one there): that page is for starting something, not
 * what a close lands on (the person, 2026-12-07: 这种空的只应该在新建任务才出现).
 */
export function closedElsewhere(id: string) {
  // Only when it was the one in front: a new-conversation page the person opened stays put whatever closes elsewhere
  const front = !!id && here() === id;
  closeSessionPanes(id);
  if (!front || !hostOrder()) return;
  const t = activeTab(get().layout);
  const p = findLeaf(t.root, t.focus);
  if (!p || !blankLeaf(p)) return;
  // Only what the list still shows: the one seen before may have just moved to 已完成 itself
  const ids = order().filter((x) => x !== id && get().sessions[x]);
  const back = shown.now === id ? shown.before : shown.now;
  const to = back && ids.includes(back) ? back : ids[0];
  if (to) show(to);
}

/** An agent's conversation with nothing in it yet (no events, no title): what ⌘T opens. No conversation at all is the new-conversation page itself. */
function hostedEmpty(id?: string) {
  const s = id ? get().sessions[id] : undefined;
  return !id || (!!s && !s.lastSeq && !s.title);
}

/** How many of a tab's panes are tasks (not a Browser pane, a terminal or a conversation not spoken to yet). */
function tasksIn(tab: Tab) {
  return leaves(tab.root).filter((p) => !hostedEmpty(p.sessionId)).length;
}

/** Whether hostedClose closes pane `paneId` (else it is a task, handed to the panel): a row shows its × only then. */
export function hostedClosable(paneId: string) {
  const at = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  return !!at && (hostedEmpty(at.pane.sessionId) || tasksIn(at.tab) > 1);
}

const close =
  (whole: boolean): Run =>
  () =>
    hostedClose(activeTab(get().layout).focus, whole);

const nothing: Run = () => {};

/** What replaces Code's table entries while hosted; the rest stay Code's. `nth`: ⌘N's go-to. */
export function hostedKeys(nth: (i: number) => void): Partial<Record<KeyAction, Run>> {
  const digits = (prefix: string, f: (i: number) => void) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => [`${prefix}${i}`, () => f(i)]));
  return {
    nextTab: () => step(1),
    prevTab: () => step(-1),
    lastTab: previous,
    ...digits("tab", nth),
    closePane: close(false),
    closeTab: close(true),
    // No tab names in the list (they were taken out of Code's rows too)
    renameTab: nothing,
    // No workspaces in the list: switching one only changed what's behind it, closing one closed its tasks' panes
    ...digits("ws", nothing),
    newWorkspace: nothing,
    renameWorkspace: nothing,
    closeWorkspace: nothing,
    workspaces: nothing,
    nextWorkspace: nothing,
    prevWorkspace: nothing,
  } as Partial<Record<KeyAction, Run>>;
}
