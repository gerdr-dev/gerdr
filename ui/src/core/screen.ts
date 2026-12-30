import { useContext, useEffect, useSyncExternalStore } from "react";
import { mountInfo } from "@/lib/mounts";
import { activeTab, leaves } from "@/lib/layout";
import { get as getApp, useStore } from "@/lib/store";
import { workSessionOf } from "@/lib/work";
import { PanelKeyContext, PanelPaneContext, isPlaceShown, onShownChange } from "./visible";

/**
 * What the user is looking at, handed to a conversation with the message they send, so "this one" / "the file I have
 * open" reaches the agent without anyone pasting a path (docs/dev/ARCHITECTURE.md, "Screen context").
 *
 * The rule: the page on the same screen as the conversation (its split; a tab behind never counts), the last one
 * activated when there are several, with the file open in that page's own folder view. Page and file are recorded per
 * place (the pane or block they are drawn in) and picked together: one file per panel used to be kept, and a folder
 * left open in a tab behind went along as a file of the page in front (2026-12-24).
 *
 * Only for a panel whose ui.json says "screen": true. Two sources:
 *  - the page's own words (useScreenContext): which content / task / item is open;
 *  - the artifacts folder view (Folder.tsx, useScreenFile): the file open in its preview.
 * Not the selected text: a drag is usually a copy (with copy-on-select it is copied and cleared at once), and sending
 * it along surprised people; removed until there is an explicit "ask about this" gesture.
 * chatHost's send puts it in front of a message as a `<gerdr-screen>` block when it changed since the last one that
 * conversation got (the chat draws the block as a small line on that message's bubble); the composer shows a chip saying what will go along.
 */

export type ScreenContext = {
  /** When set, only this conversation receives the context (e.g. two sites side by side). */
  session?: string;
  /** Short, for the person: what the chip and the notice above the message show ("「Gerdr 正式发布…」"). */
  title: string;
  /** For the agent: what it is and where (ids, folders, which tab). Plain lines. */
  text?: string;
};

/** Where an entry is drawn: the panel, and the pane or block of it (core usePanelPane; "" = the panel's own screen). */
type Place = { key: string; place: string };
type Entry = Place & { seq: number; page?: ScreenContext; file?: string };

let entries: Entry[] = [];
let seq = 0;
const activated = new Map<string, number>(); // place → when it was last activated (seq)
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
const placeId = (p: Place) => `${p.key}\n${p.place}`;

/** Records what this place shows while mounted ("" = nothing). */
function useEntry(what: string) {
  const key = useContext(PanelKeyContext);
  const pane = useContext(PanelPaneContext);
  const place = pane?.id ?? "";
  // A block in the list's box is what the person picks from, not what they are looking at
  const off = !key || !what || !!pane?.inList;
  useEffect(() => {
    if (off) return;
    const entry: Entry = { key, place, seq: ++seq, ...(JSON.parse(what) as Pick<Entry, "page" | "file">) };
    entries.push(entry);
    emit();
    return () => {
      entries = entries.filter((e) => e !== entry);
      emit();
    };
  }, [off, key, place, what]);
}

/**
 * The page says what's on screen (null: nothing in particular). In one place the latest mounted caller wins, so a
 * detail page overrides the list behind it; it's dropped on unmount. Outside a panel it does nothing.
 */
export function useScreenContext(ctx: ScreenContext | null) {
  useEntry(ctx ? JSON.stringify({ page: ctx }) : "");
}

/** Folder.tsx: the file open in a panel's folder view (null: none / a folder). */
export function useScreenFile(path: string | null) {
  useEntry(path ? JSON.stringify({ file: path }) : "");
}

/** PanelPane.tsx: the pane got the keyboard. A conversation's pane says nothing: typing in it doesn't change what the person looks at. */
export function placeActivated(key: string, place: string) {
  activated.set(placeId({ key, place }), ++seq);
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

/** The conversation is the panel's own: one it started (tags.panel), or the one its agent column shows. */
const ownedBy = (session: string, key: string) => getApp().sessions[session]?.tags?.panel === key || workSessionOf(key) === session;

/** Whether pane `place` and the conversation are in the same split: the tab in front has both. */
function sameSplit(session: string, place: string): boolean {
  const panes = leaves(activeTab(getApp().layout).root);
  return panes.some((p) => p.id === place) && panes.some((p) => p.sessionId === session || p.panel?.chat === session || p.panel?.session === session);
}

/** The place `session`'s user is looking at: what its page says and the file open in it. */
function lookingAt(session: string): { key: string; page?: ScreenContext; file?: string } | undefined {
  const near = new Map<string, boolean>();
  const isNear = (e: Entry) => {
    const id = placeId(e);
    let on = near.get(id);
    if (on === undefined) {
      // Another panel's page counts when it is beside the conversation, any page of its own panel when it is in sight
      on = optedIn(e.key) && isPlaceShown(e.key, e.place) && (ownedBy(session, e.key) || (!!e.place && sameSplit(session, e.place)));
      near.set(id, on);
    }
    return on;
  };
  const here = entries.filter((e) => (!e.page?.session || e.page.session === session) && isNear(e));
  if (!here.length) return undefined;
  const at = (e: Entry) => activated.get(placeId(e)) ?? 0;
  // Never activated (just restored): the last one opened
  const top = here.reduce((a, b) => (at(b) > at(a) || (at(b) === at(a) && b.seq > a.seq) ? b : a));
  const same = here.filter((e) => placeId(e) === placeId(top)).sort((a, b) => b.seq - a.seq);
  const page = same.find((e) => e.page)?.page;
  // Its pages are all for another conversation: so are its files
  if (!page && entries.some((e) => e.page && placeId(e) === placeId(top))) return undefined;
  return { key: top.key, page, file: same.find((e) => e.file)?.file };
}

const attr = (s: string) =>
  s
    .replace(/[\n\r]+/g, " ")
    .replace(/"/g, "'")
    .slice(0, 120);
const base = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);

/** The block for what `session`'s user is looking at ("" when nothing), and its one-line summary. */
function build(session: string): { block: string; summary: string; file?: string } {
  const at = lookingAt(session);
  if (!at) return { block: "", summary: "" };
  const { key, page, file } = at;
  const summary = [page?.title, file && base(file)].filter(Boolean).join(" › ");
  const lines = [
    `<gerdr-screen summary="${attr(summary)}">`,
    'What the user had on screen beside this conversation when sending the message below. It is what they mean by "this", "here", "this file":',
    ...(ownedBy(session, key) ? [] : [`- Panel: ${key}`]),
    ...(page ? [`- Page: ${page.title}`, ...(page.text ? page.text.split("\n").map((l) => `  ${l}`) : [])] : []),
    ...(file ? [`- File open in the page's folder view: ${file}`] : []),
    "</gerdr-screen>",
  ];
  return { block: lines.join("\n"), summary, file };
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
export function useScreenChip(session: string): { summary: string; file?: string; skip: () => void } {
  watchConfig();
  useSyncExternalStore(subscribe, () => version);
  // Which panel shows which conversation can change too
  useStore((st) => st.config.workSessions);
  useStore((st) => st.sessions[session]?.tags?.panel);
  useStore((st) => st.layout);
  const { block, summary, file } = build(session);
  const on = !!block && lastSent.get(session) !== block && skipped.get(session) !== block;
  return {
    summary: on ? summary : "",
    file,
    skip: () => {
      skipped.set(session, block);
      emit();
    },
  };
}
