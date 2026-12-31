import type { ReactNode } from "react";
import { ownerHost } from "./hostView";
import { codeOn, get, panelKeyOn, setCodeCloses } from "./store";

/**
 * A panel's registrations by key, with a spare: what the panel's own screen registers, else what a copy of its list
 * in another panel's split registered (core CodeView in a pane), so its conversations shown there still get their
 * tag and menu when the panel's own screen isn't mounted. Each removes only its own: closing the split never takes
 * the own screen's away (docs/dev/OWNERSHIP.md, rule 5).
 */
class Reg<T> {
  private own = new Map<string, T>();
  private spare = new Map<string, T>();
  set(key: string, fn: T | null, spare = false) {
    const m = spare ? this.spare : this.own;
    if (fn) m.set(key, fn);
    else m.delete(key);
  }
  get = (key: string): T | undefined => this.own.get(key) ?? this.spare.get(key);
  has = (key: string) => this.own.has(key) || this.spare.has(key);
}

/**
 * A panel's page in a pane, given to that panel's own functions: an item with no conversation yet (a to-do) is a page,
 * and had a bare title bar where the same item as a conversation has its status and menu, so its page drew a second one.
 */
export type PanePage = { key: string; path: string };
type PaneRow = { pane: string; session?: string; page?: PanePage };

/**
 * Whose items a pane gets: the panel the conversation belongs to when that panel registered some (a Superagent task
 * opened beside its list in the 内容 panel's split is still a task: 移到…, its status tag, 2026-12-16), else the
 * hosting panel shown.
 */
function keyFor(s: ReturnType<typeof get>, has: (key: string) => boolean, session?: string, page?: PanePage): string | undefined {
  // A page is its own panel's, wherever its pane is: nobody else knows what it shows
  if (page) return has(page.key) ? page.key : undefined;
  const owner = session ? ownerHost(session, s) : "";
  if (owner && has(owner)) return owner;
  if (codeOn(s)) return;
  const key = panelKeyOn(s);
  return s.codeHosts[key] ? key : undefined;
}

/**
 * Menu items a panel that hosts Code (core CodeView) adds for a pane: in the pane's own ⋯ menu and in its row's
 * right-click menu. For what the panel knows about a conversation and Code doesn't (a task's status: 移到待验收).
 * The ⋯ menu is the one place a phone has for it: no hover, no drag, no right click there.
 */
export type CodeMenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Asks first: the first pick turns the item into this text, in red, with the menu still open; the second runs onSelect. */
  confirm?: string;
  /** A small number after the label: how many are under it. */
  count?: number;
  /** Drawn in red: it gives something up (放弃任务). */
  danger?: boolean;
  /**
   * Where in a pane's ⋯ menu: "low" under the window's part, with 复制对话 ID (an id to copy), "end" at the very end by
   * the close. Without it, at the top, in your order. A row's right-click menu only sets "end" apart.
   */
  place?: "low" | "end";
  onSelect?: () => void;
  /**
   * A second level: picking the item unfolds these under it, in place (as the pane menu's own 更多 does: on a phone a
   * submenu to the side has no room and is cut off). For a list of choices that would make the menu long (which
   * agent, of seven).
   */
  children?: CodeMenuItem[];
  /** With `children`: unfolded when the menu opens, for a short list used often. Picking the item folds it. */
  open?: boolean;
};
export type CodeMenuFn = (row: PaneRow) => CodeMenuItem[];

const byPanel = new Reg<CodeMenuFn>();

/** core useCodeRowMenu: panel `key`'s items; null takes them away. */
export function setCodeMenu(key: string, fn: CodeMenuFn | null, spare = false) {
  byPanel.set(key, fn, spare);
}

// Gerdr's own items for some conversations in any hosting panel, before the panel's: a bot's conversation's 更换
// agent / 关闭这条对话 (core/BotGroups.tsx sets it), so every panel's bots behave as one, the secretary's way
let gerdrItems: CodeMenuFn | null = null;
export function setGerdrCodeMenu(fn: CodeMenuFn | null) {
  gerdrItems = fn;
}

/** The hosting panel's items for a pane, while that panel is the one shown; none otherwise (Code, another panel). */
export function codeMenuItems(pane: string, session?: string, page?: PanePage): CodeMenuItem[] {
  const s = get();
  if (codeOn(s) && !keyFor(s, byPanel.has, session, page)) return [];
  const own = gerdrItems?.({ pane, session }) ?? [];
  if (own.length) return [...own, ...panelItems(s, pane, session, page)];
  return panelItems(s, pane, session, page);
}

function panelItems(s: ReturnType<typeof get>, pane: string, session?: string, page?: PanePage): CodeMenuItem[] {
  const key = keyFor(s, byPanel.has, session, page);
  if (!key) return [];
  try {
    return byPanel.get(key)?.({ pane, session, page }) ?? [];
  } catch {
    // A panel's function throwing mustn't take the pane's menu down with it
    return [];
  }
}

/**
 * What a hosting panel does when ⌘W / ⇧⌘W / a pane's × closes a conversation alone on screen (hosted.ts closes splits
 * and untouched new conversations itself). The panel answers its own way: a task board asks where the task goes now,
 * a chat leaves its list. `false`: not the panel's to answer, Gerdr closes it as Code does.
 */
export type CodeCloseFn = (row: { pane: string; session?: string }) => void | boolean;

const closeByPanel = new Reg<CodeCloseFn>();

/**
 * core useCodeCloseFallback: panel `key`'s handler; null takes it away. Having one makes the panel's tasks its own to
 * close (store codeCloses, all of them until setCodeTasks names them); without one they close as in Code.
 */
export function setCodeCloseFallback(key: string, fn: CodeCloseFn | null, spare = false) {
  closeByPanel.set(key, fn, spare);
  // Which conversations show no × is the screen's: only the panel's own screen says
  if (!spare) setCodeCloses(key, fn ? (get().codeCloses[key] ?? true) : null);
}

/** core useCodeCloseFallback's `tasks`: the conversations of panel `key` that show no × (closing them asks the panel). */
export function setCodeTasks(key: string, tasks: string[]) {
  if (closeByPanel.has(key)) setCodeCloses(key, tasks);
}

/** Panel `key`'s Code has been up a while: a remembered close (store codeCloses) it didn't take again is dropped. */
export function confirmCodeCloses(key: string) {
  if (!closeByPanel.has(key)) setCodeCloses(key, null);
}

/** Hands the close of a conversation alone on screen to the hosting panel shown: whether it answered (else Gerdr closes it). */
export function codeCloseFallback(pane: string, session?: string): boolean {
  const s = get();
  const key = keyFor(s, closeByPanel.has, session);
  const fn = key ? closeByPanel.get(key) : undefined;
  if (!fn) return false;
  try {
    return fn({ pane, session }) !== false;
  } catch (e) {
    console.error("panel close fallback", e);
    return true;
  }
}

/**
 * A tag a hosting panel puts after a pane's title: what the panel knows about the conversation in it (a task's number
 * and status). Data, not an element: Gerdr draws the chip and, with `items`, the menu it opens (the way to change it,
 * one tap from the pane on a phone too).
 */
/** `short`: what it reads on a phone instead of `label`, whose title bar has little room ("": the icon alone). */
export type CodePaneTag = { label: string; short?: string; icon?: ReactNode; tone?: "warn" | "ok" | "brand"; title?: string; items?: CodeMenuItem[] };
// Several for one pane when the panel tells apart what it knows: where a task stands and what in it waits on the person
export type CodePaneTagFn = (row: PaneRow) => CodePaneTag | CodePaneTag[] | null | undefined;

const tagByPanel = new Reg<CodePaneTagFn>();
let tagVersion = 0;
const tagSubs = new Set<() => void>();

/** core useCodePaneTag: panel `key`'s tag; null takes it away. Called again whenever what it would answer may have changed. */
export function setCodePaneTag(key: string, fn: CodePaneTagFn | null, spare = false) {
  tagByPanel.set(key, fn, spare);
  tagVersion++;
  for (const f of tagSubs) f();
}

export const subscribePaneTags = (f: () => void) => (tagSubs.add(f), () => void tagSubs.delete(f));
export const paneTagVersion = () => tagVersion;

// Gerdr's own tags, before any panel's and wherever the pane is (core BotGroups: which bot a conversation is with)
let gerdrTag: CodePaneTagFn | null = null;
export function setGerdrPaneTag(fn: CodePaneTagFn | null) {
  gerdrTag = fn;
  tagVersion++;
  for (const f of tagSubs) f();
}

const tagList = (got: ReturnType<CodePaneTagFn>) => (Array.isArray(got) ? got : got ? [got] : []).filter(Boolean);

/** Gerdr's tags for a pane, then the hosting panel's while that panel is the one shown. */
export function codePaneTags(pane: string, session?: string, page?: PanePage): CodePaneTag[] {
  let own: CodePaneTag[] = [];
  try {
    own = tagList(gerdrTag?.({ pane, session }));
  } catch {}
  const s = get();
  const key = keyFor(s, tagByPanel.has, session, page);
  if (!key) return own;
  try {
    return [...own, ...tagList(tagByPanel.get(key)?.({ pane, session, page }))];
  } catch {
    return own;
  }
}

/**
 * What a panel's page in a pane stands for, so its title bar is the one it will have as a conversation: `dir`, where it
 * will work (the path, a terminal beside it); `task`: alone on the panel's own screen it shows no × (as its
 * conversations that are tasks, setCodeTasks).
 */
export type CodePageInfo = { dir?: string; task?: boolean };
export type CodePageFn = (page: PanePage) => CodePageInfo | null | undefined;
const pageByPanel = new Reg<CodePageFn>();

/** core useCodePage: panel `key`'s answer; null takes it away. The bars are drawn again as for the tags. */
export function setCodePage(key: string, fn: CodePageFn | null, spare = false) {
  pageByPanel.set(key, fn, spare);
  tagVersion++;
  for (const f of tagSubs) f();
}

export function codePageInfo(page: PanePage): CodePageInfo {
  try {
    return pageByPanel.get(page.key)?.(page) ?? {};
  } catch {
    return {};
  }
}

/**
 * A jump the hosting panel asked for (core jumpInCode): scroll the pane showing `session` to the card with `ref` (a
 * tool result's gerdrCard.ref) and flash it, as a panel's own SessionChat does with its `jump`. Kept for a few seconds
 * only: the pane's chat remounts (a subagent's view and back, a split), and a jump still standing would scroll it back
 * to that card each time and lose the person's place.
 */
const jumps = new Map<string, { ref: string; seq: number; at: number }>();
let jumpSeq = 0;
const jumpSubs = new Set<() => void>();
export function setCodeJump(session: string, ref: string) {
  jumps.set(session, { ref, seq: ++jumpSeq, at: Date.now() });
  for (const f of jumpSubs) f();
}
export const subscribeCodeJumps = (f: () => void) => (jumpSubs.add(f), () => void jumpSubs.delete(f));
export const codeJumpVersion = () => jumpSeq;
export function codeJump(session: string) {
  const j = jumps.get(session);
  return j && Date.now() - j.at < 5000 ? j : undefined;
}
