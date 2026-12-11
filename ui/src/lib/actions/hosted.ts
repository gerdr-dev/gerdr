// The keys while a panel hosts Code (core CodeView) and gave its list's order (core useCodeOrder). Its list shows
// conversations by where they stand, not Code's tabs and workspaces, so the keys that mean "the Nth", "the next" or
// "a workspace" went somewhere the list doesn't show: ⇧⌘] stepped through one workspace's tabs, ⌘W landed on the
// next tab of a workspace nobody sees (or on a blank new-conversation page), the workspace keys switched or closed
// workspaces the panel hides (the person, 2026-11-25: 「快捷键应该直接作用到面板上」). Here they go by the list.
// The pane keys (split, ⌘D, focus, zoom…) still act on what is on screen, as in Code.
import type { KeyAction } from "../keys";
import { codeCloseFallback } from "../codeMenu";
import { activeTab, allLeaves, leaves, locateSession, type Tab } from "../layout";
import { focusedSession, get, hostOrder, hostTasks, markRead, useStore } from "../store";
import { toggleOverview } from "../overview";
import { closePaneAt, focusPane } from "./panes";
import { addTabForSession, closeTab } from "./tabs";
import { closeWorkspace } from "./workspaces";
import { api } from "../api";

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
 *   - a split: that part of it goes, the rest of the tab fills its place (Code's own close). A conversation's pane goes
 *     this way only when the split holds another of the list's things (itemsIn): beside a Browser pane or a terminal it
 *     is still the task on screen, so its close is the panel's question as below. Closing it as a pane once let the
 *     Browser fill the tab, and closing that brought the task back (the person, 2026-12-04: 只有一个任务 pane 就进入这个弹窗);
 *   - a new conversation not spoken to yet (⌘T's, or the new-conversation page): it goes (a panel lists an empty task of
 *     its own only while it's on screen, so ⇧⌘T brings back the same task), and the one shown before comes back;
 *   - a task alone on screen: Gerdr closes nothing (a task isn't closed; it ends by moving it to 已完成) and hands the key
 *     to the panel (core useCodeCloseFallback): a task board asks where the task goes now (the person, 2026-11-26).
 *     Only a panel that answers it has tasks: in any other (the 内容 panel's chats) a conversation closes as in Code,
 *     where it once couldn't be closed at all (the person, 2026-12-10: 只有 task 是特殊逻辑, 其他的 pane 都有 ×).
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
  // A bot's conversation (tag bot): closing it closes it for the bot too, out of its group with the agent stopped, as
  // the secretary's chats close (the person, 2026-12-11: bots and the secretary are one, 「一样的代码，一样的结果」)
  const tags = id ? get().sessions[id]?.tags : undefined;
  if (id && tags?.bot && !tags.botClosed && !tags.botMain && (!split || itemsIn(at.tab) < 2))
    void api.closeBotChat(id).catch((e) => console.error("closing a bot's conversation", e));
  // The panel's to answer: a conversation alone on screen, in a panel that took closing (it may hand it back)
  if (!hostedEmpty(id) && hostTasks() && (!split || itemsIn(at.tab) < 2) && codeCloseFallback(paneId, id)) return;
  // The workspace's last tab: the workspace goes too. Code keeps an empty tab there (removeTab) so a workspace doesn't
  // vanish from its sidebar, but this list shows no workspaces: the blank came up as a "New session" row in the
  // folder of what was closed, and its × made another (the person, 2026-12-11: 「点击关闭之后，关不掉」)
  if ((whole || leaves(at.tab.root).length === 1) && at.ws.tabs.length === 1 && l.workspaces.length > 1) return closeWorkspace(at.ws.id);
  // What comes up after is the one seen before, as after any close of the tab in front (actions/nav.ts backAfterClose)
  if (whole) closeTab(at.tab.id, true);
  else closePaneAt(paneId, true);
}

/** An agent's conversation with nothing in it yet (no events, no title): what ⌘T opens. No conversation at all is the new-conversation page itself. */
function hostedEmpty(id?: string) {
  const s = id ? get().sessions[id] : undefined;
  return !id || (!!s && !s.lastSeq && !s.title);
}

/**
 * How many of a tab's panes are things of the list: conversations spoken to, and panel pages (an article opened from
 * the 内容 list is a row there as a conversation is). Not a Browser pane or a terminal: those go with the task they sit
 * beside. Counting only conversations made a conversation dragged beside an article the tab's one task, with no way
 * to close it (the person, 2026-12-10).
 */
function itemsIn(tab: Tab) {
  return leaves(tab.root).filter((p) => !!p.panel || !hostedEmpty(p.sessionId)).length;
}

/**
 * Whether pane `paneId` closes when asked (else it is a task, whose close asks the panel): a pane's × and its row's
 * show only then. Only the panel's tasks (store codeCloses, core useCodeCloseFallback's `tasks`) alone on screen don't.
 * Read in render: subscribe to the layout and to store hostTasks so it follows them.
 */
export function hostedClosable(paneId: string) {
  const at = allLeaves(get().layout).find((x) => x.pane.id === paneId);
  if (!at) return false;
  const tasks = hostTasks();
  const id = at.pane.sessionId;
  if (!tasks || hostedEmpty(id) || itemsIn(at.tab) > 1) return true;
  return tasks !== true && !tasks.includes(id!);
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
