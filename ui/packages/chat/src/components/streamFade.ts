import { createElement, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Block, type BlockProps } from "streamdown";

/**
 * Streamed text fades in as it arrives, batch by batch: whatever reached the page in one render (a word, a sentence, a
 * whole closing paragraph) fades in together, as the model sent it. Nothing is staggered or held back.
 *
 * Each batch still fading is one <span class="gerdr-fade-in"> with a CSS opacity animation, made while the Markdown is
 * rendered (a rehype step run for the block that changed, through Streamdown's BlockComponent), so React owns it like
 * any other element. Once its DURATION_MS are over the next render leaves that text plain again, so only the last
 * fraction of a second of text is ever wrapped, however long the reply. A span drawn again (the block re-rendered, or
 * remounted) gets a negative animation-delay of the time already gone, so its fade carries on instead of restarting.
 *
 * Two earlier ways, measured against this one in the App's real page (a full style recalc forced every 250ms during a
 * 6s stream, the cost of a right-click menu or a pane switch; normal CPU / 4x slower):
 * - no fade: 17 / 75ms; these spans: 17 / 75ms, nothing measurable.
 * - every character its own animated span, kept (streamdown's animate plugin): a 6000-character reply was ~5000 spans
 *   and with the CPU slowed 4x the stream took 23.6s instead of 10s, mostly the browser's style and layout.
 * - the CSS Custom Highlight API (Ranges in 20 opacity-step ::highlight()s per text colour): Chrome tries every
 *   ::highlight rule on every element at each style recalc, whatever the :where() scope says, so the whole UI paid for
 *   them: 34ms with one colour, 122ms with four (the App had 80 rules piled up; a right-click menu took 1-2s to show,
 *   user report 2026-12-15), 513ms with four at 4x.
 *
 * Batches are kept by offsets among a block's visible characters. Whitespace doesn't count: the newlines between
 * blocks and list items come and go as half-written Markdown is re-parsed, and counting them shifted later text onto
 * other offsets. Code blocks (pre) are left alone: their text is highlighted by Shiki from the plain string. Browsers
 * that honour prefers-reduced-motion just show the text.
 */
const DURATION_MS = 600;
// After streaming stops the last batch is still fading
const TAIL_MS = DURATION_MS + 100;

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
 * How much of each block has already been shown, across mounts: a reply's Markdown remounts while the turn is still
 * running (switching tabs, a resize that rebuilds the row, the virtual list dropping it off screen and back), and a
 * fresh one took everything already there for a new batch, so the whole reply faded in again each time (user report).
 * Keyed by the block's first visible characters, so the same text met again starts where it was; text never seen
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
type BlockFade = { key: string | null; shown: number; batches: Batch[] };
type Fade = { active: boolean; blocks: Map<number, BlockFade> };

// hast, the little of it used here
type HText = { type: "text"; value: string; children?: undefined };
type HElement = { type: "element"; tagName: string; properties?: Record<string, unknown>; children: HNode[] };
type HNode = HText | HElement | { type: string; children?: HNode[] };

const SKIP = new Set(["pre", "svg", "math"]);

/** The text nodes outside code blocks, in order, with the parent that holds each. */
function texts(root: HNode): [HText, HNode][] {
  const out: [HText, HNode][] = [];
  const walk = (n: HNode) => {
    if (n.type === "element" && SKIP.has((n as HElement).tagName)) return;
    for (const c of n.children ?? []) {
      if (c.type === "text") out.push([c as HText, n]);
      else walk(c);
    }
  };
  walk(root);
  return out;
}

const fadeSpan = (value: string, elapsed: number): HElement => ({
  type: "element",
  tagName: "span",
  properties: { className: ["gerdr-fade-in"], style: `animation-delay:-${Math.round(elapsed)}ms` },
  children: [{ type: "text", value }],
});

/** The rehype step for block `index`: new text since its last render becomes a batch; batches still fading get a span. */
function rehypeFade(this: unknown, opts: { fade: Fade; index: number }) {
  const { fade, index } = opts;
  return (tree: HNode) => {
    const list = texts(tree);
    let all = "";
    for (const [t] of list) all += t.value;
    const total = countVisible(all);
    const key = seenKey(all);
    let b = fade.blocks.get(index);
    if (!b) {
      b = { key: null, shown: Math.min(seen.get(key) ?? 0, total), batches: [] };
      fade.blocks.set(index, b);
    }
    const now = performance.now();
    if (total > b.shown) b.batches.push({ from: b.shown, to: total, start: now });
    b.shown = total;
    remember(b.key, key, total);
    b.key = key;
    b.batches = b.batches.filter((x) => now - x.start < DURATION_MS && x.from < total);
    if (!b.batches.length) return;
    const first = b.batches[0].from;
    let pos = 0;
    for (const [node, parent] of list) {
      const text = node.value;
      const c = countVisible(text);
      const end = pos + c;
      if (c && end > first) {
        // Cut the text at the batches' edges: plain, span, plain…
        const parts: HNode[] = [];
        let at = 0;
        for (const x of b.batches) {
          if (x.to <= pos || x.from >= end) continue;
          // Never before `at`: batches overlap when a re-parse of half-written Markdown made the block shorter for one
          // render and it grew again, and the shared text was then drawn twice (and stayed so, once nothing re-rendered)
          const s = Math.max(at, visibleIndex(text, Math.max(0, x.from - pos)));
          const e = x.to >= end ? text.length : visibleIndex(text, x.to - pos);
          if (s > at) parts.push({ type: "text", value: text.slice(at, s) });
          if (e > s) parts.push(fadeSpan(text.slice(s, e), now - x.start));
          at = Math.max(at, e);
        }
        if (parts.length) {
          if (at < text.length) parts.push({ type: "text", value: text.slice(at) });
          const kids = parent.children!;
          kids.splice(kids.indexOf(node), 1, ...parts);
        }
      }
      pos = end;
    }
  };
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

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Props for a Streamdown whose text fades in while `streaming`. Used by the reply (Markdown.tsx) and the thinking
 * (ai/reasoning.tsx). The BlockComponent is made once per mount and kept: a new component type would remount every
 * block (a code block's scroll, a selection, all lost).
 */
export function useStreamFade(streaming: boolean): { BlockComponent: ComponentType<BlockProps> } {
  const active = useLinger(streaming, TAIL_MS);
  const fade = useRef<Fade>({ active, blocks: new Map() }).current;
  fade.active = active && !reducedMotion();
  const BlockComponent = useMemo(() => {
    function FadeBlock(props: BlockProps) {
      const { rehypePlugins, content, index } = props;
      const on = fade.active;
      // New only when the block's text changes, which redraws the block anyway; a block left as it was keeps its
      // plugin list and isn't parsed again
      const plugins = useMemo(
        () => (on ? [...(rehypePlugins ?? []), [rehypeFade, { fade, index }]] : rehypePlugins) as BlockProps["rehypePlugins"],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [rehypePlugins, content, index, on],
      );
      return createElement(Block, { ...props, rehypePlugins: plugins });
    }
    return FadeBlock;
  }, [fade]);
  return { BlockComponent };
}
