import { useSyncExternalStore } from "react";
import { currentSpace, type SlotState } from "./layout";
import { get } from "./store";

/**
 * Arranging a screen, like widgets on a phone's home screen: hold Alt (⌥) for two seconds and the pieces a panel's code
 * put on the screen (core Section, Tile, Assistant, Browser in UnderList / RightColumn / Stack) can be dragged where they
 * should go or taken out, and a tray of everything that can be added comes up at the bottom (components/LayoutEdit.tsx). Let
 * go of Alt and it is over. On a touch screen a long press on a header starts it and it stays until 完成.
 *
 * The screen is code (the panel's ui/src/screen.tsx, the person's own file), not a layout these drags write: the
 * person, 2026-12-10, "我们的 alt 可以保留，但是只是告知 ai 怎么改，而不是让 json 驱动" — a JSON layout the drags wrote
 * grew a key per arrangement until it was harder to write than JSX. So each drag is a step, and once Alt is let go
 * Gerdr makes the plain ones on the file's text itself (lib/screenEdit.ts: taken out, moved, added, block ↔ entry),
 * undoable, and the screen follows (hot reload); a step it can't place in the code is typed into the input box of the
 * panel's AI window, for its agent (2026-12-11, the person picked that over an agent turn for every step). What a
 * person changes as they work (a height, folded) is state and changes at once.
 */

/** A piece on screen, as edit mode tells the agent about it. */
export type Piece = {
  /** its key in the layout's slots (core useSlotId): the panel whose code draws it, and its id */
  sid: string;
  id: string;
  title: string;
  /** how the code writes it: `<Section id="log" panel="superagent" path="/part/log" />` */
  code: string;
  kind: "section" | "tile";
  /** the page it shows, when it is a panel's (so it can turn into the other kind) */
  panel?: string;
  path?: string;
};

/** Something the tray offers, and the code that puts it on the screen. */
export type Addition = { key: string; title: string; sub?: string; code: string; tile: boolean };

/**
 * Where a dragged piece would go: region `region` (how the code calls it: RightColumn, UnderList, Stack id="x") of the
 * screen drawn by panel `host`'s code, before the piece `before` (its id; null: at the end). A tile goes into the row
 * of tiles `dock` (null: a row of its own there). beforeTitle: what the person sees there, for the instruction.
 */
export type Target = {
  host: string;
  region: string;
  before: string | null;
  beforeTitle?: string;
  /** what it goes before is a row of tiles: its id is Gerdr's own (useId), not in the code; its tiles' titles name it */
  beforeDock?: string[];
  tile: boolean;
  dock: string | null;
  dockTitles?: string[];
};
export type EditDrop = Target | { remove: true } | null;

export type Gesture =
  | { kind: "remove"; piece: Piece }
  | { kind: "move"; piece: Piece; to: Target }
  | { kind: "add"; add: Addition; to: Target }
  | { kind: "toTile"; piece: Piece }
  | { kind: "toSection"; piece: Piece };

type State = {
  on: boolean;
  sticky: boolean;
  dragging: boolean;
  drop: EditDrop;
  /** the steps not made yet, in order: being made on the code, or waiting in the agent's window */
  steps: Gesture[];
  /** the steps are written into their panel's window, waiting there to be sent (Alt let go with some) */
  review: boolean;
  /**
   * Each panel's window for changing it: a conversation of its own with an agent in the panel's folder, floating over
   * that panel's screen, at most one per panel and shown only there (the person, 2026-12-10: "只存在于这个面板…切换到
   * 其他面板应该可以自动关闭"; "不同的面板可以开自己的"; "他不会常驻，所以一个弹窗就够了"). Letting go of Alt puts the
   * steps into its input box, written out, for the person to read and send: no card in between ("不要第一个弹窗，而是
   * 直接出现第二个 agent 对话框，input 里面就输入好了更改"). Not a split: a pane for it changed the very layout being
   * changed ("这个 ai 做成悬浮窗，不要右侧"). `folded`: shrunk to a pill; `drafted`: its input holds the steps.
   */
  windows: LayoutWindow[];
  /** the last change Gerdr made to a screen.tsx, to take back */
  undo: ScreenUndo | null;
};

/**
 * A change Gerdr wrote into panel `host`'s screen.tsx: the text before and after (undo writes `before` back over
 * `after`, so not over a change made since), and the state of the pieces it took out (their height, folded), cleared
 * with them and put back with them.
 */
export type ScreenUndo = { host: string; before: string; after: string; slots: Record<string, SlotState | undefined> };

/** `seq`: the conversation's last event when the steps were written in, to tell they were sent (it moves on). */
/** called: bumped each time it is called up ("Ask an agent" on a window already open), which puts the cursor in its box */
export type LayoutWindow = { host: string; id: string; folded: boolean; drafted: boolean; seq?: number; called?: number };

let state: State = { on: false, sticky: false, dragging: false, drop: null, steps: [], review: false, windows: [], undo: null };
const subs = new Set<() => void>();
const put = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const f of subs) f();
};

/**
 * On any panel's screen: what the person arranges goes into the panel's ui/src/screen.tsx, which is theirs and not
 * the panel author's, so an installed panel takes it too (an update never touches that file; the person, 2026-12-10:
 * "改 ui 是和面板无关的"). Not on Code's own screen (not a panel: no code to write it to) nor on a phone held upright.
 */
function canEdit() {
  const s = get();
  if (window.innerWidth < 768) return false;
  const space = currentSpace(s.layout);
  if (s.composed[space]) return true;
  return s.mode === "work" && !!s.workPanels[space];
}

export function enterEdit(sticky = false) {
  if (!canEdit()) return;
  if (!state.on || state.sticky !== sticky) put({ on: true, sticky: sticky || state.sticky, review: false });
}

let offAfterDrop = false;
export function leaveEdit() {
  if (state.dragging) return void (offAfterDrop = true);
  offAfterDrop = false;
  if (state.on) put({ on: false, sticky: false, drop: null, review: state.steps.length > 0 });
}

/** A drag in edit mode started / ended (ending it ends the mode when Alt was let go meanwhile). */
export function setEditDragging(on: boolean) {
  put({ dragging: on, ...(on ? {} : { drop: null }) });
  if (!on && offAfterDrop) leaveEdit();
}

export function setEditDrop(drop: EditDrop) {
  const same = JSON.stringify(drop) === JSON.stringify(state.drop);
  if (!same) put({ drop });
}

/**
 * A step for the agent. A piece's earlier step of the same kind is replaced (moved twice: the last place counts), and so
 * is an earlier addition of the same thing: dragging it in again is putting it somewhere else, not a second copy (the
 * agent was asked to add one list twice, and gave the second another id, 2026-12-10).
 */
export function recordEdit(g: Gesture) {
  const sid = "piece" in g ? g.piece.sid : null;
  const same = (x: Gesture) =>
    sid
      ? "piece" in x && x.piece.sid === sid && (x.kind === g.kind || g.kind === "remove")
      : g.kind === "add" && x.kind === "add" && x.add.code === g.add.code && x.to.host === g.to.host;
  put({ steps: [...state.steps.filter((x) => !same(x)), g] });
}

/** Take back step i. */
export function dropStep(i: number) {
  const steps = state.steps.filter((_, j) => j !== i);
  put({ steps, review: state.review && steps.length > 0 });
}

/** The steps were sent, or thrown away (those of panel `host`'s code only, given one). */
export function clearSteps(host?: string) {
  const steps = host ? state.steps.filter((g) => ("to" in g ? g.to.host : g.piece.sid.split("#")[0]) !== host) : [];
  put({ steps, review: state.review && steps.length > 0 });
}

/** Steps made on the code: they leave (none: the list is new all the same, and who waits on it looks again). */
export function takeSteps(done: Gesture[]) {
  const steps = state.steps.filter((g) => !done.includes(g));
  put({ steps, review: state.review && steps.length > 0 });
}

export const screenUndo = () => state.undo;
export const setScreenUndo = (undo: ScreenUndo | null) => put({ undo });

/** The steps, outside React. */
export const layoutSteps = () => state.steps;

/** Panel `host`'s window, outside React. */
export const layoutWindow = (host: string) => state.windows.find((w) => w.host === host);

/** Panel `host`'s window: opened for conversation `id`, or changed (unfolded when it gets the steps). */
export function putLayoutWindow(host: string, patch: Partial<LayoutWindow> & { id?: string }) {
  const cur = layoutWindow(host);
  const next = cur ? { ...cur, ...patch } : { host, id: patch.id ?? "", folded: false, drafted: false, ...patch };
  put({ windows: [...state.windows.filter((w) => w.host !== host), next] });
}

/** Close panel `host`'s window. With the steps still in its input, unsent: they are thrown away too. */
export function closeLayoutWindow(host: string) {
  const w = layoutWindow(host);
  put({ windows: state.windows.filter((x) => x.host !== host), ...(w?.drafted ? { steps: [], review: false } : {}) });
}

/** Whether edit mode is on, outside React. */
export const layoutEditOn = () => state.on;

export const useLayoutEdit = (): State =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => state,
  );

/** What is waiting for the agent about piece `sid` (its last step's kind), for its mark on screen. */
export function useEditMark(sid: string): Gesture["kind"] | null {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => [...state.steps].reverse().find((g) => "piece" in g && g.piece.sid === sid)?.kind ?? null,
  );
}

/** The pieces directly in a region (its sections, its docks and their tiles), in order; not what a section's page holds. */
export const piecesIn = (region: HTMLElement) =>
  [...region.querySelectorAll<HTMLElement>("[data-piece]")].filter(
    (x) => x.closest("[data-region]") === region && !x.parentElement?.closest("[data-piece='section']"),
  );

/**
 * Where a drag at (x, y) would land. A tile goes among tiles: before the first one right of the pointer in its row or
 * in a row below; past a row's last one, at its end; between sections, a row of its own. A section takes a row of tiles
 * as one piece: it goes before or after it, never into it.
 */
function targetAt(x: number, y: number, tile: boolean, moving: boolean): EditDrop {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  if (el.closest("[data-layout-tray]")) return moving ? { remove: true } : null;
  const region = el.closest<HTMLElement>("[data-region]");
  if (!region) return null;
  const base = { host: region.dataset.host ?? "", region: region.dataset.region ?? "", tile };
  const pieces = piecesIn(region).filter((p) => (tile ? p.dataset.piece !== "dock" : p.dataset.piece !== "tile"));
  const titleOf = (p: HTMLElement) => p.dataset.title ?? p.dataset.id ?? "";
  const i = pieces.findIndex((p) => {
    const rc = p.getBoundingClientRect();
    if (tile && p.dataset.piece === "tile") return y < rc.top || (y < rc.bottom && x < rc.left + rc.width / 2);
    return y < rc.top + rc.height / 2;
  });
  const at = i < 0 ? null : pieces[i];
  const before = (p: HTMLElement | null) =>
    p
      ? {
          before: p.dataset.id ?? null,
          beforeTitle: titleOf(p),
          ...(p.dataset.piece === "dock" ? { beforeDock: [...p.querySelectorAll<HTMLElement>("[data-piece='tile']")].map(titleOf) } : {}),
        }
      : { before: null };
  if (!tile) return { ...base, ...before(at), dock: null };
  const dockOf = (p: HTMLElement | undefined) => p?.closest<HTMLElement>("[data-piece='dock']")?.dataset.id ?? null;
  if (at?.dataset.piece === "tile") return { ...base, before: at.dataset.id ?? null, beforeTitle: titleOf(at), dock: dockOf(at) };
  // Past the last tile of a row: at its end
  const prev = i < 0 ? pieces.at(-1) : pieces[i - 1];
  if (prev?.dataset.piece === "tile") {
    const dock = dockOf(prev);
    const titles = pieces.filter((p) => dockOf(p) === dock).map(titleOf);
    return { ...base, before: null, dock, dockTitles: titles };
  }
  return { ...base, ...before(at), dock: null };
}

/**
 * Drag a piece to another place, or something from the tray onto the screen: a card follows the pointer, the place it
 * would go is marked, and letting go there records the step (recordEdit). Over the tray a piece is taken out. Pointer
 * events on the window, captured, touch-none on what starts it: a finger's drag stays a drag.
 */
export function startEditDrag(e: React.PointerEvent, what: { piece: Piece } | { add: Addition }) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  const y0 = e.clientY;
  const tile = "piece" in what ? what.piece.kind === "tile" : what.add.tile;
  const label = "piece" in what ? what.piece.title : what.add.title;
  let ghost: HTMLDivElement | null = null;
  let target: EditDrop = null;
  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      ghost = document.createElement("div");
      ghost.className = "pointer-events-none fixed z-[100] rounded-lg border bg-popover px-3 py-1.5 text-[12px] font-medium shadow-lg";
      ghost.textContent = label;
      // Over a Browser pane's page too, which is a window above the UI in the App (BrowserScreen's OVER)
      ghost.dataset.overPage = "";
      document.body.appendChild(ghost);
      setEditDragging(true);
    }
    ghost.style.left = `${ev.clientX + 12}px`;
    ghost.style.top = `${ev.clientY + 12}px`;
    target = targetAt(ev.clientX, ev.clientY, tile, "piece" in what);
    setEditDrop(target);
  };
  const up = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", up, true);
    const dragged = !!ghost;
    ghost?.remove();
    if (dragged && target) {
      if ("remove" in target) {
        if ("piece" in what) recordEdit({ kind: "remove", piece: what.piece });
      } else if ("piece" in what) {
        // Dropped where it is: nothing to do
        if (target.before !== what.piece.id) recordEdit({ kind: "move", piece: what.piece, to: target });
      } else recordEdit({ kind: "add", add: what.add, to: target });
    }
    setEditDragging(false);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
}

if (typeof window !== "undefined") {
  const HOLD_MS = 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && state.on) return leaveEdit();
      // Alt with another key is a shortcut (or a character on a mac): not a hold
      if (e.key !== "Alt") return cancel();
      if (e.repeat || e.shiftKey || e.ctrlKey || e.metaKey) return;
      cancel();
      // Two seconds, not a moment: the person, 2026-12-11, "改成 alt 按住 2s 才出现". At 200ms an Alt pressed for
      // anything else (the start of a shortcut, a pause while thinking) brought the tray up over their work.
      timer = setTimeout(() => enterEdit(), HOLD_MS);
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key !== "Alt") return;
      cancel();
      if (state.on && !state.sticky) leaveEdit();
    },
    true,
  );
  // The keyup of an Alt held while switching away never reaches the page
  window.addEventListener("blur", () => {
    cancel();
    if (state.on && !state.sticky) leaveEdit();
  });
}
