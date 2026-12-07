import { useSyncExternalStore, type ComponentType } from "react";
import type { Card } from "@/components/chat/ToolCard";
import { canonPanel, onPanelAliases } from "@/lib/panelRename";

/**
 * Card types a UI adds (core registerCard): a tool result `{ gerdrCard: { type: "task-step", … } }` is drawn by the
 * component registered for its type, in any conversation, in Code as well as in the page. A project's Work UI registers
 * its cards in src/cards.tsx, which gerdr loads at start (lib/mounts.ts), so a worker's chat opened in Code draws them
 * before the Work page was ever shown. Without a component for its type (not loaded, or it throws) the card falls back
 * to the built-in one, drawn from its title / body / choose: write those too.
 */
export type CardProps = {
  card: Card & Record<string, unknown>;
  /** The conversation the card is in. */
  session: string;
};

// Registered per panel: every project's panels load their cards into this one page, and two of them may name a type
// alike (the same panel installed in two projects, or two panels that both say "task-step"). A card says which
// panel made it (`panel`, stamped by Gerdr on the tool result: work.stampCard), and only that panel's component draws
// it. A registration outside any panel's files (a page registering at runtime) is global, the fallback.
//
// One registry for the whole page, kept on window, not in this module. This module sits in an import cycle with
// sync.ts and mounts.ts, so most UI updates evaluate a new copy of it: a copy of its own started empty, while the
// panels' cards files, already loaded, registered into whichever copy their @gerdr/core reached. Stamped cards then
// missed their panel's type and fell back to another panel's (the lb project's old taskboard "task-step", which asked
// its own board about a Superagent question and drew it open, without its ✕, even answered), until a reload
// (2026-12-07, reproduced by a sync-ui touching this cycle).
type Registry = {
  scoped: Map<string, ComponentType<CardProps>>; // "<panel>\n<type>"
  global: Map<string, ComponentType<CardProps>>;
  /** For cards from before they were stamped: the latest panel registration of each type. */
  latest: Map<string, ComponentType<CardProps>>;
  subs: Set<() => void>;
  version: number;
  /** The panel whose cards file is being imported now (mounts.ts loads them one at a time, inside loadingPanel). */
  loading?: string;
};
const reg: Registry = ((window as any).__gerdrCardRegistry ??= { scoped: new Map(), global: new Map(), latest: new Map(), subs: new Set(), version: 0 });
const bump = () => {
  reg.version++;
  for (const f of reg.subs) f();
};

/** Runs `load` (importing a panel's src/cards.tsx) with what it registers attributed to `panel` (its project key). */
export async function loadingPanel<T>(panel: string, load: () => Promise<T>): Promise<T> {
  reg.loading = panel;
  try {
    return await load();
  } finally {
    reg.loading = undefined;
  }
}

/**
 * The panel whose file is calling, from the call stack: a mounted UI's modules are served under /_ui/m/@m/<mount>/
 * (a panel "default/superagent" as "default~superagent"). It names the right panel however the call came about,
 * where `loading` only covers a cards file imported by loadingPanel: an update re-importing a panel's cards from
 * elsewhere registered them as nobody's.
 */
function callerPanel(): string | undefined {
  const m = /\/@m\/([^/?#:\s]+)\//.exec(new Error().stack ?? "");
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]).replace("~", "/");
  } catch {
    return m[1].replace("~", "/");
  }
}

export function registerCard(type: string, component: ComponentType<CardProps>): () => void {
  const panel = callerPanel() ?? reg.loading;
  const key = panel ? `${panel}\n${type}` : type;
  const map = panel ? reg.scoped : reg.global;
  map.set(key, component);
  if (panel) reg.latest.set(type, component);
  bump();
  return () => {
    if (map.get(key) !== component) return;
    map.delete(key);
    if (reg.latest.get(type) === component) reg.latest.delete(type);
    bump();
  };
}

const subscribe = (f: () => void) => (reg.subs.add(f), () => void reg.subs.delete(f));
// A card stamped with a renamed panel's old key is drawn by the panel under its new key
onPanelAliases(bump);

/**
 * The component for a card, re-rendering when one is registered later (a panel's cards load after the chat): its own
 * panel's when the card says which (never another panel's of the same name), else a global one; an unstamped card
 * (older) takes the latest registration of its type.
 */
export function useCardType(type: string | undefined, panel?: string): ComponentType<CardProps> | undefined {
  useSyncExternalStore(subscribe, () => reg.version);
  if (!type) return undefined;
  if (panel) return reg.scoped.get(`${canonPanel(panel)}\n${type}`) ?? reg.global.get(type);
  return reg.global.get(type) ?? reg.latest.get(type);
}
