import type { Root } from "react-dom/client";
import { allLeaves } from "./layout";
import { mountInfo, mountName, type UIUpdate } from "./mounts";
import { get, useStore } from "./store";

/**
 * A panel's page shown outside its own screen (a pane, inside another page or a section: core usePanelPane) whose place was
 * unmounted, kept alive out of the document and put back when the place mounts again (WorkView MountRoot).
 *
 * Why: the page is a React root of its own, and everything the person did in it (a folder expanded, a filter, the
 * article open) lives only in that root. Gerdr unmounts a pane for its own reasons: App keeps only the last keepTabs
 * tabs mounted, a panel's own panes leave the screen with it (lib/hostView), moving a pane re-parents it, a composed
 * panel's blocks go when another panel is shown. A conversation comes back whole (its transcript and drafts are in the
 * store, useKept); a panel's page came back at its path with everything else reset (the person on a phone, 2026-12-09:
 * a folder opened in the 内容 pane was closed again after a look at a few tasks). The panel's own page never had this:
 * WorkView stays mounted once opened.
 *
 * Its scroll positions are recorded as they change (a detached element forgets them, and by the time a passive cleanup
 * runs it is already detached) and put back on return. A kept page goes for good when its pane is in no layout any more
 * (closed, on this device or another), when its module is replaced (a remount, another entry), and past MAX the one
 * kept longest.
 */
export type PageBoxes = {
  /** The root's container and the page's overlays' (PortalContext), moved into whichever place holds the page. */
  el: HTMLDivElement;
  portal: HTMLDivElement;
  scroll: Map<Element, [number, number]>;
  off: () => void;
};

export type KeptPage = PageBoxes & {
  root: Root;
  /** The panel key and the module entry the root runs: another entry is a fresh start. */
  project: string;
  entry: string;
  /** The place's pane id (place "pane"): the page goes when no layout has it. */
  pane?: string;
  /** What the root calls when its router moves: the place holding it now sets it. */
  nav: PageNav;
  parked?: HTMLDivElement;
};

/**
 * A page root's router, seen from outside: `current` is called when it moves (the place holding it now sets it),
 * `path` is where it is, `router` its memory router when the page's entry hands it over (createApp onRouter), so
 * the place can send it somewhere (WorkView MountRoot).
 */
export type PageNav = {
  current?: (path: string, replace?: boolean) => void;
  path?: string;
  router?: { navigate: (to: string) => unknown };
};

const MAX = 8;
// The version of lib.dom used by the UI predates the state-preserving move API.
const moveBefore = (Element.prototype as Element & { moveBefore?: (node: Node, before: Node | null) => void }).moveBefore;

// Page-wide, on window: a UI update reaching this module evaluates a new copy of it (and of WorkView) next to the old
// one. The place unmounting ran the old copy and kept its page in that copy's map; the new place looked in its own,
// found nothing and started a second root. Both lived on, and a panel's hidden screen root drew its regions twice
// (two right columns, two tiles under the list) until a reload. `by` is the copy whose listeners watch the kept pages:
// the newest one to keep or take a page, so its store is the one the page is on.
type Shared = { kept: Map<string, KeptPage>; unwatch: (() => void) | null; by: object | null };
const shared: Shared = ((window as any).__gerdrKeptPages ??= { kept: new Map(), unwatch: null, by: null });
const kept = shared.kept;
const COPY = {};

/** The two boxes a page root draws into, recording where they are scrolled. */
export function pageBoxes(): PageBoxes {
  const box = () => {
    const d = document.createElement("div");
    d.style.width = d.style.height = "100%";
    return d;
  };
  const el = box();
  const portal = document.createElement("div");
  portal.setAttribute("data-gerdr-portal", "");
  const scroll = new Map<Element, [number, number]>();
  const f = (e: Event) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    scroll.set(t, [t.scrollTop, t.scrollLeft]);
    if (scroll.size > 100) for (const k of scroll.keys()) if (!k.isConnected) scroll.delete(k);
  };
  for (const x of [el, portal]) x.addEventListener("scroll", f, { capture: true, passive: true });
  return { el, portal, scroll, off: () => [el, portal].forEach((x) => x.removeEventListener("scroll", f, true)) };
}

/** The page kept for place `key` running `entry`, taken out of the store (else undefined: start a new one). */
export function takePage(key: string, entry: string): KeptPage | undefined {
  const k = kept.get(key);
  if (!k) return;
  kept.delete(key);
  if (kept.size) watch();
  else stop();
  if (k.entry === entry) return k;
  drop(k);
}

/** Put page `k` back into place: its boxes into `el` / `portal`, then its scroll positions. */
export function restorePage(k: KeptPage, el: HTMLElement, portal: HTMLElement) {
  if (moveBefore && k.parked?.isConnected && el.isConnected && portal.isConnected) {
    moveBefore.call(el, k.el, null);
    moveBefore.call(portal, k.portal, null);
  } else {
    el.appendChild(k.el);
    portal.appendChild(k.portal);
  }
  k.parked?.remove();
  for (const [x, [top, left]] of k.scroll) {
    if (!k.el.contains(x) && !k.portal.contains(x)) k.scroll.delete(x);
    else if (x.scrollTop !== top || x.scrollLeft !== left) x.scrollTo(left, top);
  }
}

// Detached DOM nodes keep React state but lose iframe documents. Move an
// opted-in page into a hidden, inert container before its old parent goes away.
// Preserve its viewport so the background page doesn't refit to a zero-size box.
function park(k: KeptPage): HTMLDivElement | undefined {
  if (!k.pane || !k.el.isConnected || !k.portal.isConnected || !moveBefore) return;
  const paths = mountInfo(k.project)?.config?.keepAlivePaths;
  if (!Array.isArray(paths) || !paths.some((path) => typeof path === "string" && path.startsWith("/") && k.nav.path?.startsWith(path))) return;
  const host = document.createElement("div");
  host.inert = true;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;contain:strict;opacity:0";
  host.style.width = k.el.offsetWidth + "px";
  host.style.height = k.el.offsetHeight + "px";
  document.body.appendChild(host);
  moveBefore.call(host, k.el, null);
  moveBefore.call(host, k.portal, null);
  return host;
}

/** Keep page `k` of place `key`, its place unmounting. */
export function keepPage(key: string, k: KeptPage) {
  k.parked = park(k);
  if (!k.parked) {
    k.el.remove();
    k.portal.remove();
  }
  const had = kept.get(key);
  if (had && had !== k) drop(had);
  kept.delete(key);
  kept.set(key, k);
  watch();
  // A switch from B back to A can park B before A is taken. Decide what
  // to evict only once the commit has restored A and removed closed panes.
  setTimeout(trim);
}

function trim() {
  prune();
  const parked = new Set<string>();
  let ordinary = 0;
  for (const [key, page] of [...kept].reverse()) {
    if (page.parked ? parked.has(page.project) : ++ordinary > MAX) {
      kept.delete(key);
      drop(page);
    } else if (page.parked) parked.add(page.project);
  }
  if (!kept.size) stop();
}

/** Unmount a page for good. Not synchronously: this runs in React's commit, and unmounting a root there warns. */
export function dropPage(k: Pick<KeptPage, "root" | "off" | "el" | "portal" | "parked">) {
  k.off();
  setTimeout(() => {
    k.root.unmount();
    k.parked?.remove();
    k.el.remove();
    k.portal.remove();
  });
}
const drop = dropPage;

// While any page is kept: its pane closing, or its module being replaced, ends it
function watch() {
  if (shared.unwatch && shared.by === COPY) return;
  stop();
  const offStore = useStore.subscribe((s, prev) => {
    if (s.layout !== prev.layout || s.stashed !== prev.stashed) prune();
  });
  const onUI = (e: Event) => {
    const d = (e as CustomEvent<UIUpdate>).detail;
    for (const [key, k] of kept) {
      const name = mountName(k.project);
      if (!d.remount?.includes(name) && d.mounts?.[name]?.entry === k.entry) continue;
      kept.delete(key);
      drop(k);
    }
    if (!kept.size) stop();
  };
  window.addEventListener("gerdr:ui", onUI);
  shared.unwatch = () => (offStore(), window.removeEventListener("gerdr:ui", onUI));
  shared.by = COPY;
}
function stop() {
  shared.unwatch?.();
  shared.unwatch = null;
  shared.by = null;
}

function prune() {
  const s = get();
  let panes: Set<string> | null = null;
  for (const [key, k] of kept) {
    if (!k.pane) continue;
    panes ??= new Set([s.layout, ...Object.values(s.stashed)].flatMap((l) => allLeaves(l).map((x) => x.pane.id)));
    if (panes.has(k.pane)) continue;
    kept.delete(key);
    drop(k);
  }
  if (!kept.size) stop();
}
