// Files (or a link, a passage) another app gave the phone App: "Share → Gerdr", "Open with Gerdr". The shell says what
// came (SharedFiles.kt, message `share`) and keeps it until told it is done; this asks which conversation it is for
// (components/ShareSheet.tsx) and puts it in that one's composer, as if picked there. Never sent by itself: another
// app started this, and what to do with the file is the person's to write.
import { useEffect } from "react";
import { toast } from "sonner";
import type { ComposerContext } from "@gerdr/chat";
import { addTab, focusSession } from "./actions";
import { focusedLeaf } from "./actions/shared";
import { toggleOverview } from "./overview";
import { postAndroid } from "./android";
import { insertComposerText } from "./composerText";
import { t } from "./i18n";
import { get, set } from "./store";

export type SharedFile = { id: string; name: string; size: number; mime: string };
export type Shared = { items: SharedFile[]; text: string; server: string };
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

async function read(f: SharedFile): Promise<File> {
  if (f.size > MAX) throw new Error(t("share.tooBig", { name: f.name }));
  const r = await fetch(`/_shared/${f.id}`).catch(() => null);
  if (!r?.ok) throw new Error(t("share.failed", { name: f.name, error: t("share.gone") }));
  return new File([await r.blob()], f.name, { type: f.mime });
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
      const file = await read(f);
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
