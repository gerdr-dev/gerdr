import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

/**
 * Streamed text fades in as it arrives, batch by batch: whatever reached the page in one render (a word, a sentence, a
 * whole closing paragraph) fades in together, as the model sent it. Nothing is staggered or held back.
 *
 * It paints with the CSS Custom Highlight API (::highlight rules in style.css): the text of the last DURATION_MS's
 * batches is covered by Ranges in a few shared highlights, one per opacity step, moved along each frame. The DOM is
 * never touched. streamdown's animate plugin did this by wrapping every character of the reply in its own styled
 * span; on a 6000-character reply that was ~5000 spans, and with the CPU slowed 4x (a phone) the stream took 23.6s
 * instead of 10s, half the frames over 50ms, the worst 0.7s, nearly all of it the browser's style and layout. With
 * Ranges the cost depends on how much text is fading, not how long the reply is. Its character counting also drifted
 * whenever Markdown was re-parsed, so new characters showed at once between fading ones.
 *
 * Batches are kept by offsets among the visible characters. Whitespace doesn't count: the newlines between blocks
 * and list items come and go as half-written Markdown is re-parsed, and counting them shifted later text onto other
 * offsets. A highlight can't read the element's own colour (currentColor inside ::highlight is not the text's), so
 * there is one set of highlights per text colour met, each with rules written from that colour: a fixed foreground
 * colour turned grey thinking, links and inline code white while fading, then back (user report). Browsers without
 * the API (Chrome < 105, Safari < 17.2) just show the text.
 */
const DURATION_MS = 600;
const LEVELS = 10; // opacity steps per colour: gerdr-fade-<colour>-0 … 9, rules written by levels()
// After streaming stops the last batch is still fading
const TAIL_MS = DURATION_MS + 100;

const supported = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

// One row of LEVELS highlights per text + underline colour, made on first sight, with ::highlight rules in our own <style>.
// Scoped like style.css's other highlights: global rules make unrelated UI pay for them on every style recalc.
const byColor = new Map<string, Highlight[]>();
let sheet: HTMLStyleElement | null = null;

function levels(color: string, deco: string): Highlight[] {
  const key = color + "|" + deco;
  let hs = byColor.get(key);
  if (hs) return hs;
  const n = byColor.size;
  sheet ??= document.head.appendChild(document.createElement("style"));
  let css = "";
  hs = Array.from({ length: LEVELS }, (_, i) => {
    const h = new Highlight();
    const name = `gerdr-fade-${n}-${i}`;
    CSS.highlights.set(name, h);
    const pct = Math.round(((i + 0.5) / LEVELS) * 100);
    css += `:where([data-gerdr-fade], [data-gerdr-fade] *)::highlight(${name}) { color: color-mix(in srgb, ${color} ${pct}%, transparent); text-decoration-color: color-mix(in srgb, ${deco} ${pct}%, transparent); }\n`;
    return h;
  });
  sheet.textContent += css;
  byColor.set(key, hs);
  return hs;
}

/**
 * The colours a text node is drawn in: its text and its underline. Without its own text-decoration-color the
 * highlight repaints a link's faint underline (decoration-brand/40) in the highlight's text colour, so it shone
 * brighter while fading (user report). Read every frame, only for the few nodes still fading: a cache outlived
 * theme switches.
 */
function textColors(n: Node): [string, string] {
  if (!n.parentElement) return ["currentColor", "currentColor"];
  const cs = getComputedStyle(n.parentElement);
  return [cs.color, cs.textDecorationColor];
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
type State = { root: Element | null; key: string | null; total: number; batches: Batch[]; ranges: [Range, Highlight][]; raf: number };

function clear(st: State) {
  for (const [r, h] of st.ranges) h.delete(r);
  st.ranges = [];
}

/** Cover each fading batch's text with a Range in the highlight for its current opacity. */
function paint(st: State) {
  st.raf = 0;
  clear(st);
  const now = performance.now();
  st.batches = st.batches.filter((b) => now - b.start < DURATION_MS);
  if (!st.root || !st.batches.length) return;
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
        const r = new Range();
        r.setStart(n, visibleIndex(text, Math.max(0, b.from - pos)));
        r.setEnd(n, visibleIndex(text, Math.min(c, b.to - pos)));
        const p = (now - b.start) / DURATION_MS;
        const level = Math.min(LEVELS - 1, Math.floor((1 - (1 - p) * (1 - p)) * LEVELS)); // ease-out
        hs ??= levels(...textColors(n));
        hs[level].add(r);
        st.ranges.push([r, hs[level]]);
      }
    }
    pos = end;
  }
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
  const st = useRef<State>({ root: null, key: null, total: -1, batches: [], ranges: [], raf: 0 });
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
    },
    [],
  );
  return { "data-gerdr-fade": id };
}
