// A panel whose screen is another panel's: its ui.json names that panel ("base": "superagent") and its code draws what
// it adds there, other panels' pages in the regions Gerdr gives a screen (core UnderList under the sidebar's list,
// RightColumn beside the panes). docs/dev/COMPOSE.md.
//
// Why (the person, 2026-12-08): they work in the Superagent's task list and now and then need the 内容 panel's articles;
// switching the whole screen to it hid the tasks ("切来切去的成本就非常高"). The base's own list and panes stay what they
// are (it isn't mounted twice); the panel's own root is mounted out of sight (App ScreenAdditions) and draws into the
// regions. What it adds is code, not a JSON layout: that grew a key per arrangement until it was harder to write than
// JSX (2026-12-10: "现在 json 那么复杂，反而不如直接写 jsx 了").
//
// - base: a panel of the same project, Code included ("." or, as panels made before Code was a panel say, "code" or
//   unset). Picking the panel shows its base (workPanels, as picking the base would) and marks it (store `composed`);
//   that mark lights its button and mounts its code. Leaving the base (another panel) drops the mark.

import { currentSpace } from "./layout";
import { CODE, get, hostsCode, panelKeyOn, panelOn, set, setComposed, setWorkPanel, useStore, type State } from "./store";
import { panelsOf, usePanels, type Panel } from "./panels";
import { startLooked, useColumnChat } from "./looked";
import { isPhone, usePhone } from "./phone";
import { mountInfo } from "./mounts";
import { locale } from "./i18n";
import { openAssistant, setSlot, showPanelChat } from "./actions";
import { openWorkChat, useWorkSession } from "./work";

/** The splits' narrowest beside a right column (App.tsx): the column gives way below it (RightColumnFrame). */
export const MAIN_MIN = 200;
export const DEFAULT_RIGHT_WIDTH = 380;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * A part a panel offers to other panels' code (config.parts: its files in pages/part/ and user/ui/parts/, work.fileParts; core PanelPart, Section, Tile), and what the
 * layout tray (lib/layoutEdit.ts) lists. `page`: a whole page (资料库, 写法…), not made for a list's width: offered as a
 * Tile, an entry that opens it in the main area, rather than a Section. `icon`: its own (a line icon key), else the
 * panel's. `description`: what it shows, a line under its title in the tray (a title alone didn't say what a part
 * was, 2026-12-11).
 */
export type PanelPart = { path: string; title: string; page?: boolean; icon?: string; description?: string };
/** A ui.json text: a string, or one per language ({ "zh": "去向", "en": "Log" }) picked for this device. */
function localized(v: unknown): string | undefined {
  const o = obj(v);
  if (!o) return str(v);
  return str(o[locale()]) ?? str(o.en) ?? str(o.zh) ?? Object.values(o).map(str).find(Boolean);
}

export function parseParts(v: unknown): PanelPart[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.flatMap((x) => {
    const o = obj(x);
    const path = str(o?.path);
    // "titles" ({ "en": "Log" }) beside a plain "title": a Gerdr that predates it still reads the title
    const title = str(obj(o?.titles)?.[locale()]) || localized(o?.title) || path || "";
    const description = str(obj(o?.descriptions)?.[locale()]) || localized(o?.description);
    const extra = {
      ...(o?.page === true ? { page: true } : {}),
      ...(str(o?.icon) ? { icon: str(o?.icon) } : {}),
      ...(description ? { description } : {}),
    };
    return o && path ? [{ path: path.startsWith("/") ? path : `/${path}`, title, ...extra }] : [];
  });
  return out.length ? out : undefined;
}

/** A panel reference in code or ui.json → its key ("content" in project p → "p/content"). */
export const panelRef = (ref: string, space: string) => (ref.includes("/") ? ref : `${space}/${ref}`);

/** The base's panel name in `space`. A base in another project, one with a base itself or one that isn't there: Code. */
export function baseName(base: string, space: string, panels: Panel[]): string {
  const b = base.trim();
  if (!b || b === "code" || b === CODE) return CODE;
  const key = panelRef(b, space);
  const p = panels.find((x) => x.key === key);
  return p && !p.base ? p.name : CODE;
}

/** Show panel `p` of project `space`, whose screen is another's: its base, with it marked as the panel on screen. */
export function showComposed(space: string, p: Panel) {
  setWorkPanel(space, baseName(p.base ?? "", space, panelsOf(space) ?? []));
  setComposed(space, p.name);
}

/**
 * Keeps the mark honest, on every change: a panel with a base asked for as the panel to show (the palette, a link,
 * the phone's list all set workPanels) shows its base instead; and the mark goes once the screen is no longer its base
 * (another panel, Code, an agent's conversation opened elsewhere).
 */
function check(s: State) {
  const space = currentSpace(s.layout);
  const panels = panelsOf(space);
  if (!panels) return;
  const wp = panelOn(s, space);
  const asked = panels.find((p) => p.name === wp && p.base !== undefined);
  if (asked) return showComposed(space, asked);
  const name = s.composed[space];
  if (!name) return;
  const p = panels.find((x) => x.name === name && x.base !== undefined);
  if (!p) return setComposed(space, "");
  if (wp !== baseName(p.base!, space, panels)) setComposed(space, "");
}

/** Start keeping the mark (once, at start-up). */
export function startCompose() {
  startLooked();
  useStore.subscribe(check);
  window.addEventListener("gerdr:panels-loaded", () => check(get()));
  check(get());
}

/** The panel marked as on screen with a base, if one is. */
export function useComposition(): Panel | null {
  const space = useStore((s) => currentSpace(s.layout));
  const name = useStore((s) => s.composed[space] ?? "");
  const { panels } = usePanels(space);
  return (name && panels.find((x) => x.name === name && x.base !== undefined)) || null;
}

/**
 * The panel whose code draws the screen's regions (core UnderList / RightColumn) now: the one marked with a base, else
 * the panel shown, Code too (its screen.tsx). Never null any more; the type stays for callers that read "no screen".
 */
export function screenHost(s: Pick<State, "layout" | "composed" | "workPanels">): string | null {
  const space = currentSpace(s.layout);
  const marked = s.composed[space];
  if (marked) return `${space}/${marked}`;
  return panelKeyOn(s);
}
export const useScreenHost = () => useStore(screenHost);

/** Where the regions are drawn (an element), set by Gerdr as they come and go. */
export function setRegionSlot(which: "under" | "right" | "drawer", el: HTMLElement | null) {
  const cur = get().regionSlots;
  if (cur[which] !== el) set({ regionSlots: { ...cur, [which]: el } });
}

/**
 * The person hid the right column to give the splits its room (the person, 2026-12-11: "我需要右边的侧边栏是可以收起来的。
 * 不然当我想要分屏看东西的话，就太挤了"): its button on its top row, the one on the top-right pane's bar that brings it
 * back, ⌥⌘B. Kept with its width (`<host>#right` folded), per screen. What is in it unmounts meanwhile, as what is under
 * the list does while the list is hidden; an assistant there no longer counts as beside (another panel's page opens its
 * own again; for the screen's own panel the hidden column is still where its assistant is: homeFolded).
 */
export function rightFolded(s: State): boolean {
  const host = screenHost(s);
  return !!host && !!s.rightCols[host] && !!s.layout.slots?.[`${host}#right`]?.folded;
}

/** Hide / show the right column of the screen on now; nothing when it has none. */
export function toggleRightColumn() {
  const s = get();
  const host = screenHost(s);
  if (host && s.rightCols[host]) setSlot(`${host}#right`, { folded: !rightFolded(s) });
}

/**
 * Panel `key`'s own screen is on with its right column hidden. Its assistant is in there, a button away: its pages in
 * the splits offer no second one (the person, 2026-12-22, of the robot button that came up on the page's title bar as
 * the column was hidden: "这个是不是不应该存在"), and a conversation that must be seen brings the column back.
 */
function homeFolded(s: State, key: string): boolean {
  return screenHost(s) === key && rightFolded(s);
}

// Who draws a right column for each panel: Gerdr's default and then its screen.tsx overlap for a moment as the file is
// first written, and with a flag the default leaving took the new one's column with it
const rightCounts = new Map<string, number>();

/** A RightColumn of panel `key` came onto the screen (+1) or left it (-1). */
export function countRightCol(key: string, d: 1 | -1) {
  const n = (rightCounts.get(key) ?? 0) + d;
  rightCounts.set(key, n);
  const cur = get().rightCols;
  if (!!cur[key] === n > 0) return;
  const next = { ...cur };
  if (n > 0) next[key] = true;
  else delete next[key];
  set({ rightCols: next });
}

/** The assistant block `slot` of `whose` ("" = the panel looked at) came into the right column, open or folded, or left it. */
export function setBesideAssistant(whose: string, slot: string, there: boolean) {
  const cur = get().besideAssistants;
  const slots = (cur[whose] ?? []).filter((x) => x !== slot);
  if (there) slots.push(slot);
  const next = { ...cur };
  if (slots.length) next[whose] = slots;
  else delete next[whose];
  set({ besideAssistants: next });
}

/**
 * A conversation of panel `key`'s agent asked to be seen (its page, a notification) with no assistant of it in the right
 * column (taken out by the person, the column hidden, a page that doesn't build so screen.tsx draws nothing): over the
 * page, as one a page asks to show (WorkPeek), or in a pane on a panel of pages with splits ("chat": true). Its own
 * column hidden: that comes back instead, and then this again, for a column with no assistant in it. Not on a phone's
 * panel without panes (its own chat tab), nor for a panel drawing its own chats.
 */
export function peekUnlessBeside(key: string, session: string) {
  const s = get();
  const chat = mountInfo(key)?.config?.chat;
  if (chat === false) return;
  if (!isPhone() && homeFolded(s, key)) {
    toggleRightColumn();
    // Once its content has mounted and said whether an assistant is in it (setBesideAssistant)
    setTimeout(() => peekUnlessBeside(key, session), 300);
    return;
  }
  if (panelKeyOn(s) !== key) return;
  const slots = s.besideAssistants[""] ?? s.besideAssistants[key];
  if (slots) {
    // Folded to its header: open it, or what was asked for shows nowhere
    if (!slots.some((x) => s.layout.slots?.[x]?.folded === false)) setSlot(slots[0]!, { folded: false });
    return;
  }
  // With panes (core PagesView): beside a page of it; a phone its assistant over the page, as it has no 助手 tab there
  if (hostsCode(s)) return void (chat === true && (isPhone() ? openAssistant(key, undefined) : showPanelChat(key, session)));
  if (isPhone()) return;
  set({ workPeek: { id: session, project: key } });
}

/**
 * Whether the right column holds panel `key`'s assistant, open or folded, and it is that panel's Work agent: one that follows
 * what is looked at (a page of `key` in front makes it that panel's) or is pinned to it. Then the
 * conversations a page of that panel opens in a pane go to the right column, not a column of the pane's own
 * (PanelPane): the person saw one conversation twice side by side, the page squeezed to a third between them
 * (2026-12-09). Also while that panel's own column is hidden (homeFolded).
 */
export function useAssistantBeside(key: string): boolean {
  const phone = usePhone();
  const space = key.split("/")[0] ?? "";
  const work = usePanels(space).panels.find((x) => x.key === key)?.assistant;
  const there = useStore((s) => !!s.besideAssistants[""] || !!s.besideAssistants[key] || homeFolded(s, key));
  return !phone && !!key && !!work && "work" in work && there;
}

/** The conversation the right column's assistant of panel `key` shows ("" with none there): its row in the list goes to it. */
export function useBesideChat(key: string): string {
  const beside = useAssistantBeside(key);
  const session = useWorkSession(key);
  return (beside && session) || "";
}

/** Whether that conversation is the thing in hand: its chat touched last (lib/looked.ts) and in sight, neither the column nor its block folded. */
export function useBesideInHand(key: string): boolean {
  const inHand = useColumnChat() === key;
  const inSight = useStore((s) => {
    const slots = s.besideAssistants[""] ?? s.besideAssistants[key];
    return !rightFolded(s) && !!slots?.some((x) => !s.layout.slots?.[x]?.folded);
  });
  return inHand && inSight;
}

/** Show conversation `session` in the right column's assistant of panel `key` (useAssistantBeside), bringing the column back when hidden. */
export function openBeside(session: string, key: string) {
  openWorkChat(session, key);
  peekUnlessBeside(key, session);
}
