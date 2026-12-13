import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef } from "react";
import { flushSync } from "react-dom";
import { Loader2 } from "lucide-react";
import { t as tr } from "../i18n";
import { RowView, type Row, type RowEnv } from "./Rows";

/**
 * Gerdr's own virtual list for the chat, in place of react-virtuoso (removed; in git history). Why our own: Virtuoso and
 * then TanStack Virtual each kept several parties writing scrollTop (the library's compensation, its following of the
 * end, our patches on top), each from a different frame, and the chat jumped wherever they disagreed
 * (docs/dev/SCROLL.md). Here one function, `sync`, owns scrollTop and the rows' positions:
 *
 * - It runs before paint: after every React commit (layout effect) and from a ResizeObserver on the rows. It measures
 *   rows, lays every row out from the sizes kept by row key, writes the positions straight to the DOM and puts
 *   scrollTop where it belongs, all in the frame the change happened in. Nothing is drawn at a stale size.
 * - Where scrollTop belongs: stuck to the bottom, the end. Otherwise the row at the top of the screen keeps its distance
 *   from the top of the screen, found by key in the layout from before the change. Rows above it growing, shrinking or
 *   being put in front (older messages) move nothing on screen; the top row growing at its bottom (a reply being
 *   written) moves nothing either, and the user's own scrolling isn't a layout change, so it's never undone.
 * - Stuck = the user was at the very bottom (2px). Leaving is decided by the input, the moment the user scrolls up
 *   (wheel up, a finger dragging down, up keys, dragging the scrollbar up): the scroll event lands a frame later.
 * - Every row is rendered and measured once when the chat first opens at a width (and when older messages come
 *   in), then only the rows near the screen stay mounted: a row scrolled back into view comes in at its real height.
 * - Smooth scrolls (jump to bottom, to a prompt) are animated here, frame by frame towards a target recomputed each
 *   frame, so a layout change during the animation neither cuts it short nor sends it to a stale place.
 */
export type ListHandle = {
  /** offset: with align start, stop this far below the top (what's drawn over it there, e.g. the pinned prompt). */
  scrollToIndex(o: { index: number | "LAST"; align?: "start" | "end"; behavior?: "smooth" | "auto"; offset?: number }): void;
  /** Put scrollTop at top, leaving the bottom (find in the chat: a match inside a row taller than the screen). */
  scrollTo(top: number): void;
};

const END = 2; // px from the end that still count as the bottom
const SETTLE = 150; // ms without a scroll after the finger lifts that end a touch (its fling has stopped)
const EST = 60; // a row never measured
const BATCH = 6; // rows never measured mounted per idle step to be measured (scheduleBatch)
const OVERSCAN = 800; // px mounted above and below the screen
const HEAD = 32; // the "load older" line
// A chat has been shown in this page: Tailwind has written the CSS its rows use (see the open effect below)
let stylesWarm = false;
// Row sizes measured by earlier mounts of a list (memKey), at the scroller width w. A tab not kept mounted remounts its
// chat on every switch; without these the whole chat was mounted and measured again each time (~700ms on a 15MB
// session). Rows whose cached size went stale (a group expanded before, collapsed now) are measured as they mount and
// the top row's anchor absorbs the difference, as after a width change.
const sizeMem = new Map<string, { w: number; sizes: Map<string, number> }>();
const SIZE_MEM_MAX = 40;

type Layout = { keys: string[]; tops: number[]; sizes: number[]; total: number; missing: number };

// What kind of row, for estimating one never measured (layout): a user message, a group header, a reply's text, a
// tool call… differ by an order of magnitude
const KIND_MIN = 5; // measured rows of a kind before its own median estimates it (layout)
const kindOf = (r: Row) => (r.kind === "part" ? `part:${r.part.type}` : r.kind);

export const ChatList = forwardRef<
  ListHandle,
  {
    rows: Row[];
    env: RowEnv;
    older?: "more" | "loading";
    /** data-item-index = firstIdx + position: the same row keeps it when older ones go in front. */
    firstIdx: number;
    /** Render every row (the virtual-list switch off). */
    all: boolean;
    /** Following the bottom stops at the start of a text being written that grows taller than the screen (readCap). */
    readFromTop?: boolean;
    /** How much of the screen's top is covered (the pinned prompt): where readFromTop's held text starts. */
    coverTop?: () => number;
    /** Keeps measured row sizes across remounts under this key (lists mounted at once under one key each keep their own). */
    memKey?: string;
    /** Where to open: a remembered scrollTop, else the bottom. */
    startTop?: number;
    /** A click just expanded something: don't follow the bottom while it grows (the clicked row stays put). */
    holding: () => boolean;
    scrollerRef: (el: HTMLElement | null) => void;
    onScroll: (el: HTMLElement) => void;
    onAtBottom: (b: boolean) => void;
    /** Rows changed height or the list changed size (the pinned prompt follows). */
    onLayout: () => void;
  }
>(function ChatList({ rows, env, older, firstIdx, all, readFromTop, coverTop, memKey, startTop, holding, scrollerRef, onScroll, onAtBottom, onLayout }, ref) {
  const el = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
  const foot = phone ? 20 : 48; // the gap above the composer
  // Sizes from an earlier mount: used if the width is still the same (checked on opening). A copy, written back on
  // unmount: the same session can be open in two panes at once at different widths, and one shared Map had each list
  // overwrite the other's sizes with its own width's, so the other laid rows out at wrong heights (rows overlapping in
  // one pane, a blank gap in the other; user report).
  const mem = useRef(memKey ? sizeMem.get(memKey) : undefined);
  const sizes = useRef(new Map<string, number>(mem.current?.sizes));
  const width = useRef(mem.current?.w ?? 0); // this list's scroller width, saved with its sizes
  // Rows measured off screen while the chat sits at the bottom (the idle batches after a cold open), whose sizes the layout
  // doesn't use yet: they're above the screen, so their real sizes change nothing on it, only the content's height, and
  // applying each batch as it came made the scrollbar thumb jump ~25 times in the second after opening (a panel's chat
  // column, user report; settle.mjs --reload). Applied all at once when every row is measured or the chat leaves the
  // bottom (sync); until then they count at the estimate, which they also don't feed (layout).
  const pending = useRef(new Set<string>());
  const warm = useRef(!!mem.current?.w);
  // Back into the cache on unmount (the most recent last, for SIZE_MEM_MAX to drop the oldest)
  useEffect(() => {
    if (!memKey) return;
    return () => {
      if (!width.current) return;
      sizeMem.delete(memKey);
      sizeMem.set(memKey, { w: width.current, sizes: sizes.current });
      if (sizeMem.size > SIZE_MEM_MAX) sizeMem.delete(sizeMem.keys().next().value!);
    };
  }, [memKey]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const cb = useRef({ holding, onScroll, onAtBottom, onLayout });
  cb.current = { holding, onScroll, onAtBottom, onLayout };

  const stuck = useRef(startTop === undefined);
  const topPad = useRef(0); // the whole-pixel total's fraction, above the first row (layout)
  const setStuck = (b: boolean) => {
    if (stuck.current === b) return;
    stuck.current = b;
    cb.current.onAtBottom(b);
  };

  // Measure everything: on open, then for a while after the width changed. Ends once no row changed size for 300ms
  // (2s at most). Rows never measured (older messages put in front) are mounted along with the range for one commit,
  // measured and dropped (`missing`): mounting the whole chat again for them was a phone's worst frame
  // (touchscroll.mjs --cpu=4 counts it as a remount).
  // A cold open (no cached sizes) mounts only the rows near where it opens and measures the rest in batches when idle
  // (BATCH, scheduleBatch): mounting every loaded row at once to measure it was one long task, 350ms+ at CPU x4 for a
  // phone overview page coming in, the swipe stuck meanwhile. Only a cold open that must land mid-chat (startTop: a pixel
  // offset means nothing without the sizes above it) still measures everything first.
  const measuring = useRef(!warm.current && startTop !== undefined);
  const settle = useRef(0);
  const settleMax = useRef(0);
  const [, render] = useReducer((x: number) => x + 1, 0);
  const endMeasuring = () => {
    clearTimeout(settle.current);
    clearTimeout(settleMax.current);
    if (!measuring.current) return;
    measuring.current = false;
    flushSync(render);
  };
  const measureAll = (inEffect: boolean) => {
    measuring.current = true;
    clearTimeout(settle.current);
    clearTimeout(settleMax.current);
    settleMax.current = window.setTimeout(endMeasuring, 2000);
    settle.current = window.setTimeout(endMeasuring, 300);
    if (inEffect) render();
    else flushSync(render);
  };
  const batchTimer = useRef(0);
  const scheduleBatch = () => {
    if (batchTimer.current) return;
    const run = () => {
      batchTimer.current = 0;
      // Mounting rows mid-gesture costs its frames: after it
      if (touch.current || dragging.current || anim.current) return void (batchTimer.current = window.setTimeout(run, 200));
      render();
    };
    batchTimer.current = window.setTimeout(() => {
      if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 500 });
      else run();
    }, 16);
  };
  useEffect(() => () => clearTimeout(batchTimer.current), []);
  const changed = () => {
    if (!measuring.current) return;
    clearTimeout(settle.current);
    settle.current = window.setTimeout(endMeasuring, 300);
  };

  const layout = (rs: Row[]): Layout => {
    const keys: string[] = [];
    const tops: number[] = [];
    const sz: number[] = [];
    let y = HEAD;
    let missing = 0;
    // A row never measured is estimated from the measured rows of its kind (all measured rows while its kind has none,
    // EST before any). A flat 60px was far off for replies hundreds of px tall: once the rows off screen
    // were measured in batches after a cold open, the content's height grew by a third in ~25 steps, and the scrollbar
    // thumb jumped with each while the chat sat still at the bottom (a panel's chat column, user report; settle.mjs --reload).
    // The median, not the mean: the rows measured first are the ones on screen, often one long reply (1700px in a
    // task drawer), and their mean overestimated every row above it: 4.7k px too tall, then one big drop of the
    // content's height (the scrollbar) once they were measured.
    const byKind = new Map<string, number[]>();
    const every: number[] = [];
    for (const r of rs) {
      const h = pending.current.has(r.key) ? undefined : sizes.current.get(r.key);
      if (h === undefined) continue;
      const k = kindOf(r);
      const l = byKind.get(k);
      if (l) l.push(h);
      else byKind.set(k, [h]);
      every.push(h);
    }
    const median = (l: number[]) => (l.sort((x, y) => x - y), l[l.length >> 1]);
    // A kind's own median only from enough of its rows: two long user messages on screen made every user message above
    // them 2.8k px (real median ~470), 97k px too tall in all; fewer than KIND_MIN fall back to all measured rows
    const kindEst = new Map<string, number>();
    for (const [k, l] of byKind) if (l.length >= KIND_MIN) kindEst.set(k, median(l));
    const anyEst = every.length ? median(every) : EST;
    const est = (r: Row) => kindEst.get(kindOf(r)) ?? anyEst;
    for (const r of rs) {
      if (!sizes.current.has(r.key)) missing++;
      const known = pending.current.has(r.key) ? undefined : sizes.current.get(r.key);
      const h = known ?? est(r);
      keys.push(r.key);
      tops.push(y);
      sz.push(h);
      y += h;
    }
    // A whole-pixel total, the fraction put above the first row (in the "load older" line's room): rows measure to
    // fractions (57.5px), scrollTop at the bottom is whole (the end of a whole-pixel scrollHeight), so the rows'
    // distance from the end moved by the total's fraction whenever the total changed. Every such change moved the text
    // at the bottom by up to a pixel, some rows a device pixel and some not (each row is positioned on its own): the
    // shaking while the rows off screen were measured, then once when their sizes came in (scroll probe in the user's
    // page: -0.49px on every row at that moment).
    // Only while stuck to the bottom, though: reading mid-chat, the rows on screen are kept in place by the top row's
    // position, and a pad changing with every chunk of a reply streaming in below moved them all by a fraction (0.3px
    // a chunk, midstream.mjs; under half a pixel the anchor in sync doesn't correct). Off the bottom the pad stays as
    // it was and the end's fraction goes below the last row.
    const end = y + foot;
    if (stuck.current) topPad.current = Math.max(0, Math.ceil(end - 1e-6) - end);
    const pad = topPad.current;
    if (pad > 1e-6) for (let i = 0; i < tops.length; i++) tops[i] += pad;
    return { keys, tops, sizes: sz, total: Math.ceil(end + pad - 1e-6), missing };
  };
  // What's in the DOM now (positions written by the last sync)
  const shown = useRef<Layout>({ keys: [], tops: [], sizes: [], total: 0, missing: 0 });
  const range = useRef<[number, number]>([0, 0]); // rows mounted by the last render, [from, to)
  const extra = useRef(0); // rows never measured mounted by the last render besides the range
  // scrollTop the range was computed for. Opening with known sizes, the first render mounts only the rows near where it
  // opens: guess the screen's height until there is one.
  const lastTop = useRef(0);
  const lastEnd = useRef(0); // endOf(scroller) when sync last placed it
  if ((warm.current || !measuring.current) && !el.current && lastTop.current === 0)
    lastTop.current = startTop ?? Math.max(0, layout(rows).total - (typeof window !== "undefined" ? window.innerHeight : 800));

  // A cold open at the bottom (no sizes known, no position to keep) first mounts only the rows covering the screen, from
  // the bottom up, and adds the overscan above a frame later. Mounting the overscan at once mounted 11-12 rows for the
  // 2 on screen (a reply is often 900px+, the 800px above held several), and the 60px estimate per unknown row made the
  // first commit mount even more (16, cut to 12 once measured): the bulk of a tab's first visit (tabswitch.mjs).
  // Unknown rows count as a third of the screen here: closer to a reply than EST, so the first pass rarely overshoots,
  // and a pass that falls short mounts the next rows in the same frame, before paint (sync, from the ResizeObserver).
  const cold = useRef(!warm.current && startTop === undefined && !all);
  const coldRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(coldRaf.current), []);
  const coldFrom = (lay: Layout, height: number) => {
    const h = Math.min(height, typeof window !== "undefined" ? window.innerHeight : height);
    let a = lay.keys.length;
    for (let y = 0; a > 0 && y < h;) y += sizes.current.get(lay.keys[--a]) ?? Math.max(EST, h / 3);
    return a;
  };

  const want = (lay: Layout, top: number, height: number): [number, number] => {
    const n = lay.keys.length;
    if (all || measuring.current) return [0, n];
    if (cold.current) return [coldFrom(lay, height), n];
    const lo = top - OVERSCAN;
    const hi = top + height + OVERSCAN;
    // first row ending below lo
    let a = 0;
    let b = n;
    while (a < b) {
      const m = (a + b) >> 1;
      if (lay.tops[m] + lay.sizes[m] <= lo) a = m + 1;
      else b = m;
    }
    let to = a;
    while (to < n && lay.tops[to] < hi) to++;
    return [a, Math.max(to, Math.min(a + 1, n))];
  };

  // Rows a text selection starts and ends in (keys), kept mounted with everything between them however far the chat
  // scrolls. Unmounting the row a selection starts in moves its start onto the list itself (a DOM range's boundary
  // falls back to the removed node's parent), and the rows between would be missing from the copy (select.mjs).
  // Only ends inside rows count: a selection reaching outside the list keeps just its end in here.
  const held = useRef<[string, string] | null>(null);
  useEffect(() => {
    const rowKey = (n: Node | null) => {
      const e = n instanceof Element ? n : n?.parentElement;
      const r = e?.closest<HTMLElement>("[data-chat-key]");
      return r && box.current?.contains(r) ? r.dataset.chatKey! : undefined;
    };
    // The last selection with both ends in rows, for putting back the end Android's handle drag throws out (below)
    let last: { an: Node; ao: number; fn: Node; fo: number } | null = null;
    const y = (n: Node, o: number) => {
      const r = document.createRange();
      r.setStart(n, o);
      const b = r.getClientRects()[0] ?? (n instanceof Element ? n : n.parentElement)?.getBoundingClientRect();
      return b ? b.top : 0;
    };
    const onSel = () => {
      const sel = document.getSelection();
      // Android Chrome re-places BOTH ends while a selection handle is dragged: the dragged one under the finger, the
      // other at the screen point of its own handle. After scrolling, that other handle sits above (or below) the
      // chat's visible area, clipped, and the point lands on whatever is drawn there: the page header. The selection
      // then ran from the session title in the header down to the finger (a phone trace: the anchor went from a row
      // to the title text on the first drag after a scroll, the row still mounted). So an anchor that leaves the rows
      // while the focus is in them is put back where the end that isn't being dragged was. Only the anchor: a mouse
      // drag never moves it, so dragging a selection out of the chat with a mouse is left as it is.
      if (sel && sel.rangeCount && !sel.isCollapsed && last && sel.anchorNode && sel.focusNode) {
        if (!rowKey(sel.anchorNode) && rowKey(sel.focusNode) && last.an.isConnected && last.fn.isConnected) {
          const fy = y(sel.focusNode, sel.focusOffset);
          // The dragged end is the one of the last selection nearer the finger now; keep the other
          const keepAnchor = Math.abs(y(last.fn, last.fo) - fy) <= Math.abs(y(last.an, last.ao) - fy);
          const [kn, ko] = keepAnchor ? [last.an, last.ao] : [last.fn, last.fo];
          sel.setBaseAndExtent(kn, ko, sel.focusNode, sel.focusOffset);
          return; // its own selectionchange follows
        }
      }
      if (!sel || !sel.rangeCount || sel.isCollapsed) last = null;
      else if (sel.anchorNode && sel.focusNode && rowKey(sel.anchorNode) && rowKey(sel.focusNode))
        last = { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset };
      let next: [string, string] | null = null;
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        const a = rowKey(r.startContainer);
        const b = rowKey(r.endContainer);
        if (a || b) next = [a ?? b!, b ?? a!];
      }
      const cur = held.current;
      if (cur === next || (cur && next && cur[0] === next[0] && cur[1] === next[1])) return;
      held.current = next;
      render();
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const dragging = useRef(false); // the scrollbar
  // A finger is down. The touchend can be lost when the row under the finger is replaced (a tool call's "peek" row
  // turning into its group: events go to the detached node and never bubble up); the next touchstart resets it.
  const finger = useRef(false);
  // A touch, from touchstart until its fling has settled (SETTLE after the last scroll once the finger is up). "At the
  // bottom" is a position, the same for touches as for everything else: within END of the end. Never the finger's
  // direction (at the bottom a finger pushing up, jittering or slipping back reads as "scrolling up" though nothing
  // scrolls: the button showed at the very end, four phone recordings), nor a distance threshold (a deliberate pull of
  // 12px snapped back to the end on lifting, read off a trace from the phone).
  // - While it runs: the chat scrolled up by the user and now off the end → not stuck. Getting back to the end doesn't
  //   stick again yet: a fling may still carry it on.
  // - When it ends: at the end → stuck, however it started.
  // Taps in quick succession are one touch (a touchstart before the settle carries it on). Touchmoves aren't read at
  // all, so a replaced row swallowing them (above) doesn't matter.
  const touch = useRef(false);
  const settleTouch = useRef(0);
  // Last wheel / key input upwards. A Mac trackpad starting a slow scroll moves half a pixel per event on a Retina
  // screen: not "up" by the scroll event's 0.5px test, still within END of the end, so each step was stuck again and
  // put back, and a small scroll up couldn't leave the bottom (user report). Shortly after an up input, landing within
  // END doesn't stick again; a wheel down there does (see the wheel listener).
  const upAt = useRef(-Infinity);
  const UP_HOLD = 300; // ms
  // A smooth scroll we're animating: towards target(), recomputed each frame
  const anim = useRef<{ raf: number; target: () => number | undefined } | null>(null);
  const stopAnim = () => {
    if (!anim.current) return;
    cancelAnimationFrame(anim.current.raf);
    anim.current = null;
  };
  // The end: scrollTop at the bottom. From the scroller's own height as laid out, fractions kept: clientHeight rounds
  // it, so in a box 792.5px tall (a panel's task drawer) the end was put 0.5px short; the browser then clamped to the
  // real end whenever the content's height changed, and back: the text moved a device pixel up and down (scroll probe
  // in the user's page). getComputedStyle, not getBoundingClientRect: the overview scales its tiles.
  const viewH = (s: HTMLElement) => parseFloat(getComputedStyle(s).height) || s.clientHeight;
  const endOf = (s: HTMLElement) => s.scrollHeight - viewH(s);
  const readRef = useRef(readFromTop);
  readRef.current = readFromTop;
  const coverRef = useRef(coverTop);
  coverRef.current = coverTop;

  /**
   * readFromTop (Labs): following the bottom while a long text is written runs its start off the screen, and the reader
   * has to scroll up after it every few lines (which is what stops following today). Instead, where following would
   * take the start of the text being written under the pinned prompt (coverTop), stop there and leave the bottom: from then on the anchor
   * in sync keeps the screen still while that text grows and whatever comes after it is added below.
   * - Only the last row, only text being streamed: its start is what the reader is reading from. Short rows coming one
   *   after another still scroll by as before; only one row taller than the screen holds.
   * - Never moves on to the next text by itself: the reader may be halfway down this one, and following on would push
   *   the rest of it away (the case with several stretches of text in one turn). New output shows on the ↓ button.
   * - Only while that start is still on screen (at or below coverTop): back at the bottom by the reader's choice (↓,
   *   scrolling down) the same text is past that point and following carries on; the next long text holds again.
   * Not during a touch, an animated scroll or the opening measure pass: those own scrollTop then.
   */
  const readCap = (lay: Layout, s: HTMLElement): number | undefined => {
    if (!readRef.current || touch.current || anim.current || measuring.current || !ready.current) return;
    const rs = rowsRef.current;
    let i = rs.length - 1;
    while (i >= 0 && rs[i].kind === "working") i--;
    const r = rs[i];
    if (!r || r.kind !== "part" || !r.streaming || r.part.type !== "text") return;
    // The row's top right at the pinned prompt's bottom edge: the row before goes behind the bar whole. A fixed gap
    // taller than the bar left a strip of that row showing between them (user report 2026-12-13, phone).
    const cap = lay.tops[i] - (coverRef.current?.() ?? 0);
    if (cap < s.scrollTop - 0.5 || endOf(s) <= cap + 0.5) return;
    return cap;
  };

  /**
   * Measure, lay out, place rows, place scrollTop. `measure`: rows whose size may have changed (all mounted ones if
   * omitted). `inEffect`: called from a layout effect, where a re-render is a plain setState.
   */
  const sync = (measure?: Iterable<Element>, inEffect = false) => {
    const s = el.current;
    const b = box.current;
    // Not laid out (a pane hidden with display:none): every row would measure 0. Its ResizeObservers fire again on showing.
    if (!s || !b || !s.clientHeight) return;
    const prev = shown.current;
    const top = s.scrollTop;
    // Scrolled up by a finger or the scrollbar since we last placed it, its scroll event maybe not in yet: theirs, not
    // ours to undo
    // A touch by how far it got from the end we last placed, not by each scroll event's step: a slow finger on a dpr-3
    // phone moves a third of a pixel per event, never "up by more than 0.5" from the last one.
    if (stuck.current && touch.current && top < lastTop.current && lastEnd.current - top > END) setStuck(false);
    if (stuck.current && dragging.current && top < lastTop.current - 0.5 && endOf(s) - top > END) setStuck(false);
    // The row at the top of the screen in the layout on screen until now (where it starts relative to the screen's top
    // is prev.tops[a] - top)
    let a = -1;
    for (let i = 0; i < prev.keys.length; i++)
      if (prev.tops[i] + prev.sizes[i] > top) {
        a = i;
        break;
      }
    let grew = false;
    const [r0, r1] = range.current;
    for (const n of measure ?? b.querySelectorAll("[data-chat-key]")) {
      const k = (n as HTMLElement).dataset.chatKey!;
      if (!n.isConnected) continue;
      const i = +(n as HTMLElement).dataset.index!;
      const inRange = i >= r0 && i < r1;
      // A pending row that came into the range: its real size from now on (the anchor below absorbs the difference)
      if (inRange && pending.current.delete(k)) grew = true;
      const h = n.getBoundingClientRect().height;
      const old = sizes.current.get(k);
      if (old !== undefined && Math.abs(old - h) < 0.5) continue;
      if (old === undefined && !inRange && stuck.current && !all) pending.current.add(k);
      sizes.current.set(k, h);
      grew = true;
    }
    // Every row measured, or the chat left the bottom: the pending sizes in, one change of the content's height
    if (pending.current.size && (!stuck.current || rowsRef.current.every((r) => sizes.current.has(r.key)))) {
      pending.current.clear();
      grew = true;
    }
    if (grew) changed();
    const lay = layout(rowsRef.current);
    const moved = grew || lay.total !== prev.total || lay.keys.length !== prev.keys.length || lay.keys[0] !== prev.keys[0];
    shown.current = lay;
    b.style.height = lay.total + "px";
    const at = new Map<string, number>();
    lay.keys.forEach((k, i) => at.set(k, i));
    for (const n of b.querySelectorAll<HTMLElement>("[data-chat-key]")) {
      const i = at.get(n.dataset.chatKey!);
      if (i === undefined) continue;
      const t = `translateY(${lay.tops[i]}px)`;
      if (n.style.transform !== t) n.style.transform = t;
    }
    // A click expanded something at the bottom (holding) and the chat grew below the screen: that leaves the bottom.
    // Staying stuck only postponed following it: the button didn't show, and once the hold ran out (500ms) the next
    // sync snapped to the end, a jump about a second after the click (user report).
    if (stuck.current && cb.current.holding() && endOf(s) - s.scrollTop > END) setStuck(false);
    // Where scrollTop belongs
    const cap = stuck.current && !cb.current.holding() ? readCap(lay, s) : undefined;
    if (cap !== undefined) {
      if (Math.abs(cap - s.scrollTop) > 0.5) s.scrollTop = cap;
      setStuck(false);
    } else if (stuck.current && !cb.current.holding()) {
      // A touch pulling up within END keeps its offset from the end instead of being put back: a slow drag moves ~1px
      // per scroll event, and snapping each one back meant it never got past END and couldn't leave the bottom.
      // Getting stuck again is up to the touch ending (endTouch).
      const off = touch.current ? Math.min(END, Math.max(0, lastEnd.current - top)) : 0;
      const to = endOf(s) - off;
      // Past the end during a touch is iOS rubber-banding (a finger pushing up at the bottom, or a fling landing on
      // the end): scrollTop reads beyond endOf while the bounce runs. Writing the end back cut the bounce off each
      // scroll event, so the chat jumped back and forth under the finger (iPhone screen recording). The bounce comes
      // back to the end by itself.
      const bouncing = touch.current && s.scrollTop > endOf(s);
      if (!anim.current && !bouncing && Math.abs(to - s.scrollTop) > 0.5) s.scrollTop = to;
    } else if (a >= 0) {
      // By key. If that row is gone, the next one still there: the rows of a message cut off at the top get new keys
      // once the rest of it comes in with older messages (fling.mjs --to-top: the whole screen swapped on the first load)
      for (let j = a; j < prev.keys.length; j++) {
        const i = at.get(prev.keys[j]);
        if (i === undefined) continue;
        const t = lay.tops[i] - (prev.tops[j] - top);
        if (Math.abs(t - s.scrollTop) > 0.5) s.scrollTop = t;
        break;
      }
    }
    // The layout changed and put us at the end, not the user's scrolling (a row collapsed after an expand left the
    // bottom, and the browser clamped scrollTop to the new end): follow again. onScroll can't tell, it sees the clamp as
    // a move up; the button stayed up at the very bottom.
    if (
      moved &&
      !stuck.current &&
      !touch.current &&
      !dragging.current &&
      !anim.current &&
      performance.now() - upAt.current > UP_HOLD &&
      endOf(s) - s.scrollTop <= END
    )
      setStuck(true);
    lastTop.current = s.scrollTop;
    lastEnd.current = endOf(s);
    const [f, t] = want(lay, s.scrollTop, s.clientHeight);
    if (f !== range.current[0] || t !== range.current[1]) {
      if (inEffect) render();
      else flushSync(render);
    } else if (cold.current && lay.keys.slice(f, t).every((k) => sizes.current.has(k))) {
      // The screen is covered by measured rows: the overscan after this frame is painted. Two frames: when this runs
      // from a commit outside a frame (the catch-up's message), one rAF still lands before that frame's paint
      cold.current = false;
      coldRaf.current = requestAnimationFrame(() => (coldRaf.current = requestAnimationFrame(() => render())));
    }
    // Rows never measured: the next batch when idle (and the last one dropped once all are known)
    if (lay.missing > 0 || extra.current > 0) scheduleBatch();
    if (moved) cb.current.onLayout();
  };

  // Rows' sizes, before paint
  const ro = useRef<ResizeObserver | null>(null);
  if (!ro.current && typeof ResizeObserver !== "undefined")
    ro.current = new ResizeObserver((entries) => sync(entries.map((e) => e.target).filter((n) => n.isConnected)));
  const observed = useRef(new Set<Element>());
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    const now = new Set<Element>(b.querySelectorAll("[data-chat-key]"));
    const fresh: Element[] = [];
    for (const n of now)
      if (!observed.current.has(n)) {
        ro.current?.observe(n);
        fresh.push(n);
      }
    for (const n of observed.current) if (!now.has(n)) ro.current?.unobserve(n);
    observed.current = now;
    // New rows (or rows in a new order) get measured and placed now, before paint
    sync(fresh, true);
  });
  useEffect(
    () => () => {
      ro.current?.disconnect();
      observed.current = new Set();
    },
    [],
  );

  // Open where it was, else at the bottom. The first chat opened in this page stays hidden for two frames: the UI runs
  // Tailwind in the browser, which writes the CSS for classes it hasn't seen yet a frame or so after they mount, so
  // every row resizes once (open.mjs --reload: 29 rows, the chat 320px shorter, everything on screen moved). Later
  // opens find those styles already there and show from the first frame: hiding them too was a blank chat for two
  // frames on every session switch (a phone screen recording).
  const ready = useRef(stylesWarm);
  useLayoutEffect(() => {
    const s = el.current;
    if (!s) return;
    if (width.current && s.clientWidth && Math.abs(width.current - s.clientWidth) > 1) {
      // Another width since: those sizes are someone else's
      sizes.current.clear();
      pending.current.clear();
      warm.current = false;
    }
    if (s.clientWidth) width.current = s.clientWidth;
    if (startTop !== undefined) s.scrollTop = startTop;
    else s.scrollTop = endOf(s);
    if (warm.current || startTop === undefined) sync(undefined, true);
    else measureAll(true);
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => {
        stylesWarm = true;
        if (!ready.current) {
          ready.current = true;
          flushSync(render);
        }
        cb.current.onLayout();
      });
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
      clearTimeout(settle.current);
      clearTimeout(settleMax.current);
      stopAnim();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The scroller's own size: the keyboard, the IME candidate bar, a seam dragged, a pane zoomed. Width changes reflow
  // every row, but only the mounted ones are measured again: the rest keep their size from the old width as an estimate
  // and are measured when they mount, which the top row's anchor in sync absorbs. Mounting the whole chat to measure it
  // here (as on opening) cost ~700ms per pane zoom on a long session, more with every page of older messages loaded.
  useEffect(() => {
    const s = el.current;
    if (!s) return;
    let w = s.clientWidth;
    const r = new ResizeObserver(() => {
      // Hidden (display:none) reads as width 0: not a width change, it comes back at the old one
      if (!s.clientWidth) return;
      const reflow = Math.abs(s.clientWidth - w) > 1;
      w = s.clientWidth;
      width.current = w;
      sync(reflow ? undefined : []);
    });
    r.observe(s);
    return () => r.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const animate = (target: () => number | undefined) => {
    stopAnim();
    const s = el.current;
    if (!s) return;
    // From far away, start a screen and a half short: no need to fly over (and mount) everything in between
    const t0 = target();
    if (t0 !== undefined && Math.abs(t0 - s.scrollTop) > s.clientHeight * 1.5) s.scrollTop = t0 - Math.sign(t0 - s.scrollTop) * s.clientHeight * 1.5;
    const a = { raf: 0, target };
    const step = () => {
      const t = Math.max(0, Math.min(endOf(s), a.target() ?? s.scrollTop));
      const d = t - s.scrollTop;
      if (Math.abs(d) < 1) {
        s.scrollTop = t;
        anim.current = null;
        sync([]);
        return;
      }
      s.scrollTop += Math.abs(d) * 0.2 < 2 ? Math.sign(d) * Math.min(2, Math.abs(d)) : d * 0.2;
      a.raf = requestAnimationFrame(step);
    };
    anim.current = a;
    a.raf = requestAnimationFrame(step);
  };
  useImperativeHandle(ref, () => ({
    scrollToIndex: ({ index, align, behavior, offset = 0 }) => {
      const s = el.current;
      if (!s) return;
      clearTimeout(settleTouch.current);
      touch.current = false;
      if (index === "LAST") {
        setStuck(true);
        if (behavior === "smooth") animate(() => endOf(s));
        else {
          stopAnim();
          s.scrollTop = endOf(s);
        }
        return;
      }
      const key = rowsRef.current[index]?.key;
      if (!key) return;
      setStuck(false);
      const target = () => {
        const lay = shown.current;
        const i = lay.keys.indexOf(key);
        if (i < 0) return undefined;
        return align === "end" ? lay.tops[i] + lay.sizes[i] - viewH(s) : Math.max(0, lay.tops[i] - offset);
      };
      if (behavior === "smooth") animate(target);
      else {
        stopAnim();
        const t = target();
        if (t !== undefined) s.scrollTop = t;
      }
    },
    scrollTo: (top) => {
      const s = el.current;
      if (!s) return;
      clearTimeout(settleTouch.current);
      touch.current = false;
      setStuck(false);
      stopAnim();
      s.scrollTop = Math.max(0, top);
    },
  }));

  const endTouch = () => {
    clearTimeout(settleTouch.current);
    const was = touch.current;
    touch.current = false;
    const s = el.current;
    if (!was || !s) return;
    if (!stuck.current && endOf(s) - s.scrollTop <= END) setStuck(true);
    sync([]); // stuck: back to the end
  };
  const waitSettle = () => {
    clearTimeout(settleTouch.current);
    settleTouch.current = window.setTimeout(endTouch, SETTLE);
  };

  // Which way the user scrolls, from the input. Wheel and keys say it outright; touches see the touch ref above.
  useEffect(() => {
    const s = el.current;
    if (!s) return;
    const up = () => {
      stopAnim();
      upAt.current = performance.now();
      if (s.scrollTop > 0) setStuck(false);
    };
    const down = () => {
      stopAnim();
      upAt.current = -Infinity;
    };
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0) return up();
      if (e.deltaY <= 0) return;
      down();
      // Back down to the end (the scroll is usually applied before this event): follow again. Also covers a wheel down
      // at the end, which fires no scroll event.
      if (!stuck.current && !touch.current && endOf(s) - s.scrollTop <= END) {
        setStuck(true);
        sync([]);
      }
    };
    // Listened on window, not the scroller: while a modal menu is open (Radix sets pointer-events: none on body) a
    // finger landing on the chat targets <html>, the menu closes on that touch, and the same finger then scrolls the
    // chat. The scroller never saw a touchstart, took the scroll as not the user's and put it back at the end every frame.
    const tstart = (e: TouchEvent) => {
      const t = e.target as Node | null;
      const bare = t === document.documentElement || t === document.body;
      if (!(t && s.contains(t)) && !bare) return;
      if (bare) {
        const p = e.touches[0];
        const r = s.getBoundingClientRect();
        if (!p || p.clientX < r.left || p.clientX > r.right || p.clientY < r.top || p.clientY > r.bottom) return;
      }
      stopAnim();
      clearTimeout(settleTouch.current);
      touch.current = true;
      finger.current = true;
    };
    const tend = (e: TouchEvent) => {
      finger.current = e.touches.length > 0;
      if (!finger.current && touch.current) waitSettle();
    };
    // A finger landing on an <audio> / <video> player's built-in controls: Chromium's media controls take the touch, the
    // page gets no touchstart / touchmove / touchend for it, only a pointercancel as the pan starts (before its first
    // scroll), then the scroll events. Without this every step was taken as not the user's and put back on the end: a
    // drag starting on a player couldn't leave the bottom (phone screen recording; audiotouch.mjs). With no touchend to
    // come, the touch ends as a lifted one does: SETTLE after its last scroll (onScroll keeps it going).
    const pcancel = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || finger.current) return;
      const t = e.target as Node | null;
      if (!(t && s.contains(t))) return;
      stopAnim();
      touch.current = true;
      waitSettle();
    };
    const key = (e: KeyboardEvent) => {
      if (["ArrowUp", "PageUp", "Home"].includes(e.key)) up();
      else if (["ArrowDown", "PageDown", "End", " "].includes(e.key)) down();
    };
    // The scrollbar: a press on the scroller itself, not on a row
    const press = (e: PointerEvent) => {
      if (e.target !== s) return;
      stopAnim();
      dragging.current = true;
    };
    const release = () => (dragging.current = false);
    s.addEventListener("wheel", wheel, { passive: true });
    window.addEventListener("touchstart", tstart, { capture: true, passive: true });
    window.addEventListener("touchend", tend, { passive: true });
    window.addEventListener("touchcancel", tend, { passive: true });
    window.addEventListener("pointercancel", pcancel, { capture: true, passive: true });
    s.addEventListener("keydown", key);
    s.addEventListener("pointerdown", press, { passive: true });
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      s.removeEventListener("wheel", wheel);
      window.removeEventListener("touchstart", tstart, { capture: true });
      clearTimeout(settleTouch.current);
      window.removeEventListener("touchend", tend);
      window.removeEventListener("touchcancel", tend);
      window.removeEventListener("pointercancel", pcancel, { capture: true });
      s.removeEventListener("keydown", key);
      s.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => scrollerRef(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Render: the rows the range covers, from the layout for these rows and the last known scrollTop. sync corrects it
  // before paint if that was off (new sizes, a new scrollTop).
  const lay = layout(rows);
  const s0 = el.current;
  const [from, to] = want(lay, s0 ? s0.scrollTop : lastTop.current, s0 ? s0.clientHeight : 2000);
  range.current = [from, to];
  // The selection's rows (held): by key, as older rows put in front shift every index
  let hf = -1;
  let ht = -2;
  if (held.current) {
    const a = lay.keys.indexOf(held.current[0]);
    const b = lay.keys.indexOf(held.current[1]);
    if (a >= 0 || b >= 0) {
      hf = Math.min(a < 0 ? b : a, b < 0 ? a : b);
      ht = Math.max(a, b);
    }
  }
  // Rows never measured outside the range: BATCH of them per render, the nearest first (above before below: scrolling
  // up is where they come into view), mounted beside the range to be measured and dropped
  const batch = new Set<number>();
  // Not during a cold open's first paint: that's what it keeps small
  if (lay.missing > 0 && !cold.current)
    for (let d = 1; batch.size < BATCH && (from - d >= 0 || to - 1 + d < rows.length); d++) {
      for (const i of [from - d, to - 1 + d]) if (i >= 0 && i < rows.length && batch.size < BATCH && !sizes.current.has(rows[i].key)) batch.add(i);
    }
  const idx: number[] = [];
  for (let i = 0; i < rows.length; i++) if ((i >= from && i < to) || (i >= hf && i <= ht) || batch.has(i)) idx.push(i);
  extra.current = batch.size;
  const items = [];
  for (const i of idx) {
    const r = rows[i];
    // A row mounted only to be measured (the batch): never seen. It sits at an estimated position and, with its size
    // pending (above), stays there while drawn at its real size, over its neighbours above the screen
    const only = batch.has(i) && !(i >= hf && i <= ht);
    items.push(
      <div
        key={r.key}
        data-chat-key={r.key}
        data-index={i}
        data-item-index={firstIdx + i}
        data-measure-only={only || undefined}
        className="absolute inset-x-0 top-0"
        style={only ? { visibility: "hidden" } : undefined}
      >
        <RowView row={r} env={env} />
      </div>,
    );
  }
  return (
    <div
      ref={(n) => {
        el.current = n;
        if (n) scrollerRef(n);
      }}
      data-chat-scroller=""
      className="h-full overflow-y-auto [overflow-anchor:none]"
      onScroll={(e) => {
        const s = e.currentTarget;
        const dist = endOf(s) - s.scrollTop;
        const wentUp = s.scrollTop < lastTop.current - 0.5;
        if (dragging.current && wentUp && dist > END) setStuck(false);
        // A touch decides when it ends (see touch); its fling keeps it going
        if (touch.current) {
          if (!finger.current) waitSettle();
        }
        // Back at the very bottom (scrolled or dragged down to it): follow again. Not right after a wheel / key up: those
        // can move less than 0.5px a step (upAt)
        else if (!stuck.current && dist <= END && !wentUp && performance.now() - upAt.current > UP_HOLD) setStuck(true);
        // Off the bottom while following it, not by the user: the browser clamped the scroll position in a layout where
        // the list was briefly shorter (the composer measuring itself did that). Back to the end.
        else if (stuck.current && dist > END && !anim.current && !cb.current.holding()) s.scrollTop = endOf(s);
        sync([]);
        cb.current.onScroll(s);
      }}
    >
      <div ref={box} data-chat-list="" className="relative w-full" style={{ visibility: ready.current ? undefined : "hidden" }}>
        <div className="absolute inset-x-0 top-0 flex h-8 items-center justify-center text-[12px] text-muted-foreground">
          {older === "loading" && <Loader2 className="size-3.5 animate-spin" />}
          {older === "more" && tr("chat.scrollForOlder")}
        </div>
        {items}
      </div>
    </div>
  );
});
