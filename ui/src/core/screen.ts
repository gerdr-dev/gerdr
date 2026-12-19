import { useContext, useEffect, useSyncExternalStore } from "react";
import { mountInfo } from "@/lib/mounts";
import { get as getApp, useStore } from "@/lib/store";
import { workSessionOf } from "@/lib/work";
import { PanelKeyContext, PanelPaneContext, isPanelShown, isPlaceShown, onShownChange } from "./visible";

/**
 * What the user has on screen in a panel, handed to that panel's conversations with the message they send, so "this
 * one" / "the file I have open" reaches the agent without anyone pasting a path (docs/dev/ARCHITECTURE.md,
 * "Screen context"). Only for a panel whose ui.json says "screen": true. Two sources, per panel:
 *  - the page's own words (useScreenContext): which content / task / item is open;
 *  - the artifacts folder view (Folder.tsx): the file open in its preview.
 * Not the selected text: a drag is usually a copy (with copy-on-select it is copied and cleared at once), and sending
 * it along surprised people; removed until there is an explicit "ask about this" gesture.
 * chatHost's send puts it in front of a message as a `<gerdr-screen>` block when it changed since the last one that
 * conversation got (the chat draws the block as a notice line); the composer shows a chip saying what will go along.
 */

export type ScreenContext = {
  /** When set, only this conversation receives the context (e.g. two sites side by side). */
  session?: string;
  /** Short, for the person: what the chip and the notice above the message show ("「Gerdr 正式发布…」"). */
  title: string;
  /** For the agent: what it is and where (ids, folders, which tab). Plain lines. */
  text?: string;
};

/** `place`: the pane or block the page is drawn in (core usePanelPane), unset on the panel's own screen. */
type PageEntry = ScreenContext & { place?: string };
type PanelScreen = { page: PageEntry[]; file?: string };

const screens = new Map<string, PanelScreen>();
const skipped = new Map<string, string>(); // session → the block the person dismissed (the chip's ×)
const lastSent = new Map<string, string>(); // session → the last block it got
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  for (const f of listeners) f();
};
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
// A pane coming to the front or going behind another changes which page is the one on screen
onShownChange(emit);
const of = (key: string) => {
  let s = screens.get(key);
  if (!s) screens.set(key, (s = { page: [] }));
  return s;
};

/**
 * The page says what's on screen (null: nothing in particular). The latest mounted caller wins, so a detail page
 * overrides the list behind it; it's dropped on unmount. Outside a panel it does nothing.
 */
export function useScreenContext(ctx: ScreenContext | null) {
  const key = useContext(PanelKeyContext);
  const place = useContext(PanelPaneContext)?.id;
  const json = ctx ? JSON.stringify(ctx) : "";
  useEffect(() => {
    if (!key || !json) return;
    const entry: PageEntry = { ...(JSON.parse(json) as ScreenContext), ...(place ? { place } : {}) };
    of(key).page.push(entry);
    emit();
    return () => {
      const s = of(key);
      s.page = s.page.filter((e) => e !== entry);
      emit();
    };
  }, [key, json, place]);
}

/** Folder.tsx: the file open in a panel's folder view (null: none / a folder). */
export function setScreenFile(key: string, path: string | null) {
  const s = of(key);
  if ((s.file ?? null) === path) return;
  s.file = path ?? undefined;
  emit();
}

// A hot update can change a ui.json, and with it the opt-in
let watching = false;
function watchConfig() {
  if (watching) return;
  watching = true;
  window.addEventListener("gerdr:ui", emit);
}

/**
 * Opted in with "screen": true in its ui.json. Off by default: a board's or a dashboard's page isn't something the user
 * talks about as "this".
 */
const optedIn = (key: string) => mountInfo(key)?.config?.screen === true;

/** Which shown, opted-in panel a conversation belongs to: one it started (tags.panel), or the one whose agent column shows it. */
function panelOf(session: string): string | undefined {
  const tag = getApp().sessions[session]?.tags?.panel;
  for (const key of screens.keys()) {
    if (!isPanelShown(key) || !optedIn(key)) continue;
    if (tag === key || workSessionOf(key) === session) return key;
  }
  return undefined;
}

const attr = (s: string) =>
  s
    .replace(/[\n\r]+/g, " ")
    .replace(/"/g, "'")
    .slice(0, 120);
const base = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);

/** The block for what `session`'s panel shows now ("" when nothing), and its one-line summary. */
function build(session: string): { block: string; summary: string } {
  const key = panelOf(session);
  const s = key && screens.get(key);
  if (!s) return { block: "", summary: "" };
  // The latest page that is on screen: a page in a pane behind another tab stays mounted, and an article left in a
  // background tab went along as "what I'm looking at" while the person looked at a conversation (2026-12-10)
  const page = [...s.page].reverse().find((e) => (!e.session || e.session === session) && (!e.place || isPlaceShown(key, e.place)));
  // The folder view's file is that page's: none on screen, none of its files either
  const file = page || !s.page.length ? s.file : undefined;
  if (!page && !file) return { block: "", summary: "" };
  const summary = [page?.title, file && base(file)].filter(Boolean).join(" · ");
  const lines = [
    `<gerdr-screen summary="${attr(summary)}">`,
    'What the user had on screen in this panel when sending the message below. It is what they mean by "this", "here", "this file":',
    ...(page ? [`- Page: ${page.title}`, ...(page.text ? page.text.split("\n").map((l) => `  ${l}`) : [])] : []),
    ...(file ? [`- File open in the folder view: ${file}`] : []),
    "</gerdr-screen>",
  ];
  return { block: lines.join("\n"), summary };
}

/** chatHost's send: the block to put in front of this message, if what's on screen changed since the last one. */
export function screenBlockFor(session: string): string {
  const { block } = build(session);
  if (!block || lastSent.get(session) === block || skipped.get(session) === block) return "";
  lastSent.set(session, block);
  emit(); // the chip goes: it's been sent
  return block;
}

/** The composer chip: what goes along with the next message to `session` ("" = nothing), and × to leave it out. */
export function useScreenChip(session: string): { summary: string; skip: () => void } {
  watchConfig();
  useSyncExternalStore(subscribe, () => version);
  // Which panel shows which conversation can change too
  useStore((st) => st.config.workSessions);
  useStore((st) => st.sessions[session]?.tags?.panel);
  const { block, summary } = build(session);
  const on = !!block && lastSent.get(session) !== block && skipped.get(session) !== block;
  return {
    summary: on ? summary : "",
    skip: () => {
      skipped.set(session, block);
      emit();
    },
  };
}
