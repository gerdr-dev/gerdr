import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

/**
 * Streamed text fades in as it arrives, batch by batch: whatever reached the page in one render (a word, a sentence, a
 * whole closing paragraph) fades in together, as the model sent it. Nothing is staggered or held back.
 *
 * It paints with the CSS Custom Highlight API (::highlight rules written by make()): the text of the last DURATION_MS's
 * batches is covered by Ranges in a few shared highlights, one per opacity step, moved along each frame. Its text is
 * never split into elements. streamdown's animate plugin did this by wrapping every character of the reply in its own styled
 * span; on a 6000-character reply that was ~5000 spans, and with the CPU slowed 4x (a phone) the stream took 23.6s
 * instead of 10s, half the frames over 50ms, the worst 0.7s, nearly all of it the browser's style and layout. With
 * Ranges the cost depends on how much text is fading, not how long the reply is. Its character counting also drifted
 * whenever Markdown was re-parsed, so new characters showed at once between fading ones.
 *
 * Batches are kept by offsets among the visible characters. Whitespace doesn't count: the newlines between blocks
 * and list items come and go as half-written Markdown is re-parsed, and counting them shifted later text onto other
 * offsets. A highlight can't read the element's own colour (currentColor inside ::highlight is not the text's), so
 * there is one set of highlights per text colour met, each with rules written from that colour: a fixed foreground
 * colour turned grey thinking, links and inline code white while fading, then back (user report). The colour is read
 * every frame, only for the few nodes still fading: a cache outlived theme switches. The DOM is touched in one place:
 * an element with an underline under fading text (Deco). Browsers without the API (Chrome < 105, Safari < 17.2)
 * just show the text.
 */
const DURATION_MS = 600;
// Opacity steps per colour. 10 read as a flicker in the text as it brightened (user report), 20 doesn't.
const LEVELS = 20;
// After streaming stops the last batch is still fading
const TAIL_MS = DURATION_MS + 100;

const supported = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

/**
 * A link's underline (or any text decoration) under fading text. Chrome repaints the originating element's
 * decorations in the highlight's `color` and ignores the highlight's text-decoration-color for them, so a faint
 * underline (decoration-brand/40) shone at the text's opacity, brighter than it ends up (user report; measured: even a
 * transparent one did). So while its text fades the element's own decoration is switched off (data-gerdr-fading,
 * style.css) and the highlights draw it: faded with the text over the fading part, as it was over the rest. Offset,
 * thickness and position must be given too, or the line sits a pixel off (measured).
 */
type Deco = { line: string; style: string; thickness: string; color: string; offset: string; position: string };

function decoOf(cs: CSSStyleDeclaration): Deco | null {
  if (cs.textDecorationLine === "none") return null;
  return {
    line: cs.textDecorationLine,
    style: cs.textDecorationStyle,
    thickness: cs.textDecorationThickness,
    color: cs.textDecorationColor,
    offset: cs.textUnderlineOffset,
    position: cs.textUnderlinePosition,
  };
}

function decoCss(d: Deco, pct: number): string {
  const c = pct >= 100 ? d.color : `color-mix(in srgb, ${d.color} ${pct}%, transparent)`;
  return `text-decoration: ${d.line} ${d.style} ${d.thickness} ${c}; text-underline-offset: ${d.offset}; text-underline-position: ${d.position};`;
}

// Highlights are made on first sight of a colour (+ decoration), with ::highlight rules in our own <style>, and dropped
// again once nothing is fading (IDLE_MS). The :where() scope doesn't spare the rest of the page: Chrome still tries
// every ::highlight rule on every element at each style recalc, so the rules cost the whole UI as long as they exist.
// Kept forever they piled up (20 per colour met: 80 after a few turns) and made each recalc ~4.7x slower, 85ms instead
// of 18ms, measured in the App; a right-click menu, which forces two or three recalcs as it opens, then took 1-2s to
// show and switching panes stuttered (user report, 2026-12-15).
const made = new Map<string, Highlight[]>();
let sheet: HTMLStyleElement | null = null;
let names: string[] = [];
// States painting now; when the last stops, the rules go after IDLE_MS (not at once: the next turn usually follows)
const live = new Set<object>();
const IDLE_MS = 2000;
let dropTimer = 0;

function setLive(st: object, on: boolean) {
  if (on) {
    live.add(st);
    clearTimeout(dropTimer);
    dropTimer = 0;
    return;
  }
  if (!live.delete(st) || live.size || dropTimer) return;
  dropTimer = window.setTimeout(() => {
    dropTimer = 0;
    if (live.size) return;
    for (const n of names) CSS.highlights.delete(n);
    names = [];
    made.clear();
    if (sheet) sheet.textContent = "";
  }, IDLE_MS);
}

function make(key: string, count: number, priority: number, css: (i: number) => string): Highlight[] {
  let hs = made.get(key);
  if (hs) return hs;
  const n = made.size;
  sheet ??= document.head.appendChild(document.createElement("style"));
  let rules = "";
  hs = Array.from({ length: count }, (_, i) => {
    const h = new Highlight();
    h.priority = priority;
    const name = `gerdr-fade-${n}-${i}`;
    CSS.highlights.set(name, h);
    names.push(name);
    rules += `:where([data-gerdr-fade], [data-gerdr-fade] *)::highlight(${name}) { ${css(i)} }\n`;
    return h;
  });
  sheet.textContent += rules;
  made.set(key, hs);
  return hs;
}

/** One highlight per opacity step for text of this colour (under this decoration). */
function levels(color: string, deco: Deco | null): Highlight[] {
  return make(JSON.stringify([color, deco]), LEVELS, 1, (i) => {
    const pct = Math.round(((i + 0.5) / LEVELS) * 100);
    return `color: color-mix(in srgb, ${color} ${pct}%, transparent); ${deco ? decoCss(deco, pct) : ""}`;
  });
}

/** The decoration at full strength, over the rest of an element whose own is switched off. Below the steps. */
function restDeco(deco: Deco): Highlight {
  return make(JSON.stringify(["rest", deco]), 1, 0, () => decoCss(deco, 100))[0];
}

const isSpace = (c: string) => c <= " " || /\s/.test(c);

function countVisible(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (!isSpace(s[i])) n++;
  return n;
}

/** Where in `s` its k-th visible character starts (s.length when k is past the last one). */
function visibleIndex(s: string, k: number): number {
  for (let i = 0; i < s.length; i++) {
    if (isSpace(s[i])) continue;
    if (k-- === 0) return i;
  }
  return s.length;
}

/**
 * How much of each text has already been shown, across mounts: a reply's Markdown remounts while the turn is still
 * running (switching tabs, a resize that rebuilds the row, the virtual list dropping it off screen and back), and a
 * fresh hook took everything already there for a new batch, so the whole reply faded in again each time (user report).
 * Keyed by the text's first visible characters, so the same text met again starts where it was; text never seen
 * (a part that arrives whole, often the closing paragraph together with the end of the turn) still fades in.
 */
const KEY_CHARS = 64;
const MAX_SEEN = 200;
const seen = new Map<string, number>();

function seenKey(text: string): string {
  let k = "";
  for (let i = 0; i < text.length && k.length < KEY_CHARS; i++) if (!isSpace(text[i])) k += text[i];
  return k;
}

function remember(prev: string | null, key: string, total: number) {
  if (prev !== null && prev !== key) seen.delete(prev);
  seen.delete(key); // re-insert: Map order is the eviction order
  seen.set(key, total);
  if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!);
}

type Batch = { from: number; to: number; start: number };
type State = {
  root: Element | null;
  key: string | null;
  total: number;
  batches: Batch[];
  ranges: [Range, Highlight][];
  /** Elements whose own decoration is switched off while their text fades, with what it was */
  decor: Map<Element, Deco>;
  raf: number;
};

function clear(st: State) {
  for (const [r, h] of st.ranges) h.delete(r);
  st.ranges = [];
}

/** Hand the elements in `st.decor` but not in `next` their own decoration back. */
function restore(st: State, next: Map<Element, Deco>) {
  for (const el of st.decor.keys()) if (!next.has(el)) el.removeAttribute("data-gerdr-fading");
  st.decor = next;
}

/** The element whose decoration this text is drawn with, and that decoration (computed: decorations don't inherit). */
function decorator(st: State, n: Node, next: Map<Element, Deco>): [Element, Deco] | null {
  for (let el = n.parentElement; el && el !== st.root?.parentElement; el = el.parentElement) {
    // Switched off already, so its computed style says none now
    const known = next.get(el) ?? st.decor.get(el);
    if (known) return [el, known];
    const d = decoOf(getComputedStyle(el));
    if (d) return [el, d];
  }
  return null;
}

/** Cover each fading batch's text with a Range in the highlight for its current opacity. */
function paint(st: State) {
  st.raf = 0;
  clear(st);
  const now = performance.now();
  st.batches = st.batches.filter((b) => now - b.start < DURATION_MS);
  const next = new Map<Element, Deco>();
  if (!st.root || !st.batches.length) {
    setLive(st, false);
    return restore(st, next);
  }
  setLive(st, true);
  const first = st.batches[0].from;
  const walk = document.createTreeWalker(st.root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = n.nodeValue ?? "";
    const c = countVisible(text);
    const end = pos + c;
    if (c && end > first) {
      let hs: Highlight[] | null = null;
      for (const b of st.batches) {
        if (b.to <= pos || b.from >= end) continue;
        if (!hs) {
          const dec = decorator(st, n, next);
          if (dec) next.set(dec[0], dec[1]);
          hs = levels(n.parentElement ? getComputedStyle(n.parentElement).color : "currentColor", dec?.[1] ?? null);
        }
        const r = new Range();
        r.setStart(n, visibleIndex(text, Math.max(0, b.from - pos)));
        r.setEnd(n, visibleIndex(text, Math.min(c, b.to - pos)));
        const p = (now - b.start) / DURATION_MS;
        const level = Math.min(LEVELS - 1, Math.floor((1 - (1 - p) * (1 - p)) * LEVELS)); // ease-out
        hs[level].add(r);
        st.ranges.push([r, hs[level]]);
      }
    }
    pos = end;
  }
  for (const [el, d] of next) {
    if (!st.decor.has(el)) el.setAttribute("data-gerdr-fading", "");
    const r = new Range();
    r.selectNodeContents(el);
    const h = restDeco(d);
    h.add(r);
    st.ranges.push([r, h]);
  }
  restore(st, next);
  st.raf = requestAnimationFrame(() => paint(st));
}

/**
 * True while `on`, and for `ms` after it turns false. Decided during render: a flag set from an effect is still false
 * for the one render where `on` drops, and that render ended the fade (seen: the batches still fading vanished the
 * moment the turn's last text arrived together with its end).
 */
export function useLinger(on: boolean, ms: number) {
  const was = useRef(on);
  const until = useRef(0);
  const [, rerender] = useState(0);
  if (was.current && !on) until.current = performance.now() + ms;
  was.current = on;
  const lingering = !on && performance.now() < until.current;
  useEffect(() => {
    if (!lingering) return;
    const timer = setTimeout(() => rerender((n) => n + 1), until.current - performance.now() + 1);
    return () => clearTimeout(timer);
  }, [lingering]);
  return on || lingering;
}

/**
 * Props for the element (a Streamdown: it passes data-* through to its own root) whose text fades in while
 * `streaming`. Used by the reply (Markdown.tsx) and the thinking (ai/reasoning.tsx).
 */
export function useStreamFade(streaming: boolean) {
  const active = useLinger(streaming, TAIL_MS);
  const id = useId();
  const st = useRef<State>({ root: null, key: null, total: -1, batches: [], ranges: [], decor: new Map(), raf: 0 });
  // Every render: text past what was there before is a new batch. Text already there on mount fades in too (a closing
  // paragraph often arrives in one batch together with the end of the turn), unless this text was shown before this
  // mount (`seen`). Painted before the browser paints, so new text never shows at full first.
  useLayoutEffect(() => {
    const s = st.current;
    if (!active || !supported || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (s.raf) cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.batches = [];
      if (s.ranges.length) clear(s);
      restore(s, new Map());
      setLive(s, false);
      return;
    }
    s.root = document.querySelector(`[data-gerdr-fade="${id}"]`);
    if (!s.root) return;
    const text = s.root.textContent ?? "";
    const total = countVisible(text);
    const key = seenKey(text);
    if (s.total < 0) s.total = Math.min(seen.get(key) ?? 0, total);
    if (total > Math.max(s.total, 0)) s.batches.push({ from: Math.max(s.total, 0), to: total, start: performance.now() });
    s.total = total;
    remember(s.key, key, total);
    s.key = key;
    if (s.raf) cancelAnimationFrame(s.raf);
    paint(s);
  });
  useEffect(
    () => () => {
      const s = st.current;
      if (s.raf) cancelAnimationFrame(s.raf);
      if (s.ranges.length) clear(s);
      restore(s, new Map());
      setLive(s, false);
    },
    [],
  );
  return { "data-gerdr-fade": id };
}
