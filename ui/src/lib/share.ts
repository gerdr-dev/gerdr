// Files (or a link, a passage) another app gave the phone App: "Share → Gerdr", "Open with Gerdr". The shell says what
// came (SharedFiles.kt / .swift, message `share`) and keeps it until told it is done; this asks which conversation it is for
// (components/ShareSheet.tsx) and puts it in that one's composer, as if picked there. Never sent by itself: another
// app started this, and what to do with the file is the person's to write.
import { useEffect } from "react";
import { toast } from "sonner";
import type { ComposerContext } from "@gerdr/chat";
import { addTab, focusSession } from "./actions";
import { focusedLeaf } from "./actions/shared";
import { toggleOverview } from "./overview";
import { onAndroid, postAndroid } from "./android";
import { insertComposerText } from "./composerText";
import { t } from "./i18n";
import { get, set } from "./store";

export type SharedFile = { id: string; name: string; size: number; mime: string };
/** pieces: the shell hands the bytes over the bridge a piece at a time (iOS); unset = they are at `/_shared/<id>` (Android). */
export type Shared = { items: SharedFile[]; text: string; server: string; pieces?: boolean };
/** Where it goes: a conversation, a new one, or a composer on screen that has no conversation yet (its pane id). */
export type ShareTo = { session: string } | { pane: string } | "new";

const MAX = 1 << 30; // the server's cap (MaxUpload): said before reading the file, not after

// Every mounted composer, by pane. Several can show one conversation, and the phone's pager keeps neighbours mounted
type Box = { session: string; el: HTMLTextAreaElement; add(files: File[]): void };
const boxes = new Map<string, Box>();

/** Called by every composer (chatHost's useExtras). */
export function useFileBox(ctx: ComposerContext) {
  const { paneId, session, textarea, addFiles } = ctx;
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    const box: Box = { session: session.id, el, add: addFiles };
    boxes.set(paneId, box);
    return () => void (boxes.get(paneId) === box && boxes.delete(paneId));
  }, [paneId, session.id]);
}

/** Its middle is inside the window and it isn't hidden (a panel kept mounted behind another one is). */
function onScreen(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  return r.width > 0 && x > 0 && x < innerWidth && y > 0 && y < innerHeight && el.checkVisibility({ visibilityProperty: true });
}

/** The composer in front of the person, if it belongs to no conversation yet (a new one, a panel's own box). */
export const draftOnScreen = () => [...boxes].find(([, b]) => !b.session && onScreen(b.el))?.[0];

export function offerShare(share: Shared) {
  if (!share.items?.length && !share.text) return;
  // The App opens with the caret in a box: its keyboard would cover half the list
  (document.activeElement as HTMLElement | null)?.blur?.();
  set({ dialog: { kind: "share", share }, drawer: false });
}

/** Tell the shell it can let go of them. */
export const shareDone = (share: Shared) => postAndroid({ t: "share", done: share.items.map((x) => x.id) });

async function boxFor(match: (pane: string, b: Box) => boolean): Promise<[string, Box] | undefined> {
  for (let i = 0; i < 100; i++) {
    const hit = [...boxes].find(([pane, b]) => match(pane, b) && onScreen(b.el));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The next piece of a file from the iOS shell; undefined = it can't read it (or says nothing for 20 s). */
function piece(id: string, at: number): Promise<string | undefined> {
  return new Promise((done) => {
    const end = (data?: string) => (clearTimeout(timer), off(), done(data));
    const timer = setTimeout(end, 20000);
    const off = onAndroid("shareData", (m) => m.id === id && m.at === at && end(m.data as string | undefined), false);
    postAndroid({ t: "share", read: id, at });
  });
}

async function readPieces(id: string): Promise<Blob | null> {
  const parts: Blob[] = []; // each its own Blob, so the bytes leave this page's memory as they come
  for (let at = 0; ;) {
    const data = await piece(id, at);
    if (data === undefined) return null;
    if (!data) return new Blob(parts);
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    parts.push(new Blob([bytes]));
    at += bytes.length;
  }
}

async function read(f: SharedFile, pieces?: boolean): Promise<File> {
  if (f.size > MAX) throw new Error(t("share.tooBig", { name: f.name }));
  const load = async () => {
    const r = await fetch(`/_shared/${f.id}`);
    return r.ok ? r.blob() : null;
  };
  const blob = await (pieces ? readPieces(f.id) : load()).catch(() => null);
  if (!blob) throw new Error(t("share.failed", { name: f.name, error: t("share.gone") }));
  return new File([blob], f.name, { type: f.mime });
}

export async function putShare(share: Shared, to: ShareTo) {
  if (to === "new") {
    toggleOverview(false);
    addTab();
    const pane = focusedLeaf(get().layout)?.id;
    if (pane) to = { pane };
  } else if ("session" in to) focusSession(to.session);
  const want = to;
  const hit = await boxFor((pane, b) => (want === "new" ? !b.session : "pane" in want ? pane === want.pane : b.session === want.session));
  if (!hit) {
    toast.error(t("share.noBox"));
    return offerShare(share); // the shell still has them
  }
  if (share.text) insertComposerText(hit[0], share.text);
  for (const f of share.items) {
    // Copying a big one takes seconds, before the composer has anything to show
    const note = f.size < 0 || f.size > 8 << 20 ? toast.loading(t("share.reading", { name: f.name })) : undefined;
    try {
      const file = await read(f, share.pieces);
      // The composer may have been mounted anew meanwhile
      (boxes.get(hit[0]) ?? hit[1]).add([file]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      if (note !== undefined) toast.dismiss(note);
    }
  }
  shareDone(share);
}
