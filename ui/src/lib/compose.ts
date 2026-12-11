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
// - base: a panel of the same project, else Code ("code" or unset). Picking the panel shows its base (workPanels /
//   mode, as picking the base would) and marks it (store `composed`); that mark lights its button and mounts its code.
//   Leaving the base (another panel, Code) drops the mark.

import { currentSpace } from "./layout";
import { get, set, setComposed, setMode, setWorkPanel, useStore, type State } from "./store";
import { panelsOf, usePanels, type Panel } from "./panels";
import { startLooked } from "./looked";
import { usePhone } from "./phone";
import { locale } from "./i18n";
import { setSlot } from "./actions";

/** The splits' narrowest beside a right column (App.tsx): the column gives way below it (RightColumnFrame). */
export const MAIN_MIN = 200;
export const DEFAULT_RIGHT_WIDTH = 380;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * A part a panel offers to other panels' code (its ui.json "parts"; core PanelPart, Section, Tile), and what the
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

/** The base's panel name in `space`, "" = Code. A base in another project, one with a base itself or one that isn't there: Code. */
export function baseName(base: string, space: string, panels: Panel[]): string {
  const b = base.trim();
  if (!b || b === "code" || b === ".") return "";
  const key = panelRef(b, space);
  const p = panels.find((x) => x.key === key);
  return p && !p.base ? p.name : "";
}

/** Show panel `p` of project `space`, whose screen is another's: its base, with it marked as the panel on screen. */
export function showComposed(space: string, p: Panel) {
  const base = baseName(p.base ?? "", space, panelsOf(space) ?? []);
  if (base) {
    setWorkPanel(space, base);
    setMode("work");
  } else setMode("agents");
  setComposed(space, p.name);
}

/** Drop the mark in the project on screen: a pick of its base, or of Code, from the rail. */
export const leaveComposed = () => setComposed(currentSpace(get().layout), "");

/**
 * Keeps the mark honest, on every change: a panel with a base asked for as the panel to show (the palette, a link,
 * the phone's list all set workPanels) shows its base instead; and the mark goes once the screen is no longer its base
 * (another panel, Code, an agent's conversation opened elsewhere).
 */
function check(s: State) {
  const space = currentSpace(s.layout);
  const panels = panelsOf(space);
  if (!panels) return;
  const wp = s.workPanels[space] ?? "";
  const asked = s.mode === "work" && wp ? panels.find((p) => p.name === wp && p.base !== undefined) : undefined;
  if (asked) return showComposed(space, asked);
  const name = s.composed[space];
  if (!name) return;
  const p = panels.find((x) => x.name === name && x.base !== undefined);
  if (!p) return setComposed(space, "");
  const base = baseName(p.base!, space, panels);
  const on = base ? s.mode === "work" && wp === base : s.mode !== "work";
  if (!on) setComposed(space, "");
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
 * the panel shown. null on Code.
 */
export function screenHost(s: Pick<State, "layout" | "composed" | "mode" | "workPanels">): string | null {
  const space = currentSpace(s.layout);
  const marked = s.composed[space];
  if (marked) return `${space}/${marked}`;
  const wp = s.workPanels[space];
  return s.mode === "work" && wp ? `${space}/${wp}` : null;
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
 * the list does while the list is hidden; an assistant there no longer counts as beside (a page opens its own again).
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

/** Panel `key`'s code puts a right column on the screen (on), or no longer does. */
export function setRightCol(key: string, on: boolean) {
  const cur = get().rightCols;
  if (!!cur[key] === on) return;
  const next = { ...cur };
  if (on) next[key] = true;
  else delete next[key];
  set({ rightCols: next });
}

/** An assistant of `whose` ("" = the panel looked at) is in the right column, open (+1), or no longer is (-1). */
export function countBesideAssistant(whose: string, d: 1 | -1) {
  const cur = get().besideAssistants;
  const n = (cur[whose] ?? 0) + d;
  const next = { ...cur };
  if (n > 0) next[whose] = n;
  else delete next[whose];
  set({ besideAssistants: next });
}

/**
 * Whether the right column holds panel `key`'s assistant, open, and it is that panel's Work agent: one that follows
 * what is looked at (a page of `key` in front makes it that panel's) or is pinned to it. Then a page of that panel in a
 * pane opens no column of its own for the agent, and the conversations its page opens go to the right column
 * (PanelPane): the person saw one conversation twice side by side, the page squeezed to a third between them
 * (2026-12-09).
 */
export function useAssistantBeside(key: string): boolean {
  const phone = usePhone();
  const space = key.split("/")[0] ?? "";
  const work = usePanels(space).panels.find((x) => x.key === key)?.assistant;
  const there = useStore((s) => !!s.besideAssistants[""] || !!s.besideAssistants[key]);
  return !phone && !!key && !!work && "work" in work && there;
}
