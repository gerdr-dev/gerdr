import { useEffect, useState } from "react";
import { loadingPanel } from "@/lib/cards";

/**
 * The UIs compiled into this page (internal/uisite/mounts.go): each project's Work UI, under its project id. The
 * runtime puts them in window.__GERDR_UI__.mounts and fires "gerdr:ui" on every hot update (remount: the ones whose
 * change couldn't be hot-replaced). WorkView draws one as a second React root (MountRoot); its cards (src/cards.tsx)
 * are loaded at start, here, so a conversation in Code draws them too.
 */
export type MountInfo = {
  /** Its entry module: createApp({ path, onNavigate }). Missing while it has an error. */
  entry?: string;
  cards?: string;
  /** Its panel's user/ui/ code files (the person's own) → module URL (core useUserFiles / UserView). */
  user?: Record<string, string>;
  error?: string;
  /** Its ui.json. */
  config?: Record<string, unknown>;
};

export type UIUpdate = { mounts: Record<string, MountInfo>; remount: string[] };

/** Fired on window (detail: the mount's key) once a remounted page has drawn its new module in the old one's place. */
export const MOUNT_DRAWN = "gerdr:mount-drawn";

const page = () => (window as any).__GERDR_UI__ as { mounts?: Record<string, MountInfo> } | undefined;

/**
 * A Work's mount in the page: its key, with a panel's "/" as "~" (a mount name is one path segment; server mountName).
 * Every mount function here takes the key.
 */
export const mountName = (key: string) => key.replace("/", "~");

export function mountInfo(key: string): MountInfo | undefined {
  return page()?.mounts?.[mountName(key)];
}

/** A Work's mount info, and a number that goes up whenever its root has to be rendered again. */
export function useMount(key: string): { info: MountInfo | undefined; seq: number } {
  const name = mountName(key);
  const [state, setState] = useState(() => ({ info: mountInfo(key), seq: 0 }));
  useEffect(() => {
    setState((s) => ({ ...s, info: mountInfo(key) }));
    const f = (e: Event) => {
      const d = (e as CustomEvent<UIUpdate>).detail;
      const info = d.mounts?.[name];
      setState((s) => {
        const again = d.remount?.includes(name) || !!s.info?.entry !== !!info?.entry;
        return again ||
          s.info?.error !== info?.error ||
          s.info?.entry !== info?.entry ||
          s.info?.cards !== info?.cards ||
          JSON.stringify(s.info?.user) !== JSON.stringify(info?.user)
          ? { info, seq: s.seq + (again ? 1 : 0) }
          : s;
      });
    };
    window.addEventListener("gerdr:ui", f);
    return () => window.removeEventListener("gerdr:ui", f);
  }, [key]);
  return state;
}

/** Its components registered with React Refresh, so editing them keeps the page's state (the runtime does the host's). */
export async function registerMount(key: string) {
  const name = mountName(key);
  const rt = (window as any).__gerdrUIRuntime as { register(p: string, url: string): Promise<unknown>; modules(): Record<string, { url: string }> } | undefined;
  if (!rt) return;
  const prefix = `@m/${name}/`;
  await Promise.all(
    Object.entries(rt.modules())
      .filter(([p]) => p.startsWith(prefix) && !p.endsWith("@entry.js"))
      .map(([p, m]) => rt.register(p, m.url).catch(() => {})),
  );
}

// Page-wide, on window: this module sits in an import cycle with sync.ts and cards.ts, so a UI update evaluates a new
// copy of it next to the old one, whose "gerdr:ui" listener lives on. Each copy with its own set and queue imported
// the same cards files twice, two at once, and their registrations went to the wrong panel (cards.ts).
type CardLoads = {
  /** Cards file URLs taken care of (loaded, or being loaded / retried). */
  loaded: Set<string>;
  /** One at a time: what a cards file registers while it's evaluated is that panel's (cards.ts loadingPanel). */
  queue: Promise<unknown>;
  /** The newest copy's loader: the one listener added below calls it. */
  load?: (mounts: Record<string, MountInfo> | undefined) => void;
  watching?: boolean;
};
const loads: CardLoads = ((window as any).__gerdrCardLoads ??= { loaded: new Set(), queue: Promise.resolve() });

function loadCards(mounts: Record<string, MountInfo> | undefined) {
  for (const [name, m] of Object.entries(mounts ?? {})) {
    if (!m.cards || loads.loaded.has(m.cards)) continue;
    loads.loaded.add(m.cards);
    loadCardsOf(name, m.cards, 0);
  }
}

/**
 * Imports one panel's cards file, trying again on failure for as long as it is that panel's file. A failed load used
 * to be final until the page was reloaded: the file counted as loaded, so its card types were never registered and
 * every card of that panel drew as the built-in one, which looks the same but lacks what the type adds (the Superagent
 * questions' ✕: "no close button until I reload", 2026-12-03; gerdr.log then showed them failing through the remote
 * link for seconds at a time). The browser keeps a failed module URL failed, so a retry asks under a new one. The first
 * failures go to gerdr.log through the page's error report. Once an update replaced the file, its failure is nobody's
 * problem: no retry and no report (an update that came during the wait before a retry used to be missed, and the old
 * file's retry then showed as an error of the new build in the rescue panel, 2026-12-30).
 */
function loadCardsOf(name: string, cards: string, attempt: number) {
  const url = attempt ? `${cards}${cards.includes("?") ? "&" : "?"}retry=${attempt}` : cards;
  const replaced = () => mountInfo(name.replace("~", "/"))?.cards !== cards;
  loads.queue = loads.queue.then(() => {
    if (replaced()) return void loads.loaded.delete(cards);
    return loadingPanel(name.replace("~", "/"), () => import(/* @vite-ignore */ url)).catch((e) => {
      if (replaced()) return void loads.loaded.delete(cards);
      console.error(`[gerdr] ${name}'s cards failed to load`, e);
      if (attempt < 3) (window as any).__GERDR_REPORT__?.("cards", `${name}'s cards failed to load (attempt ${attempt + 1})`, e?.stack ?? String(e));
      setTimeout(() => loadCardsOf(name, cards, attempt + 1), Math.min(60_000, 2000 * 2 ** attempt));
    });
  });
}

/** Loads every mounted UI's cards now and as they appear / change. Called at start (sync.ts), again by each new copy. */
export function watchMountCards() {
  loads.load = loadCards;
  loadCards(page()?.mounts);
  if (loads.watching) return;
  loads.watching = true;
  window.addEventListener("gerdr:ui", (e) => loads.load?.((e as CustomEvent<UIUpdate>).detail.mounts));
}
