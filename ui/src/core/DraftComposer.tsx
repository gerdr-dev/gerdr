import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Composer, type ChatSession, type ComposerHandle, type ContentBlock } from "@gerdr/chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setComposerText } from "@/lib/composerText";
import { get, useStore } from "@/lib/store";

/**
 * The chat's composer for a page with no conversation behind it yet (core DraftComposer): what is typed there starts
 * one, as a to-do is assigned with the person's words (the Superagent's to-do page). It is the same box a conversation
 * has, not a look-alike: images, files, paste and drop, the add-ons' buttons and overlays (voice input), the draft kept
 * per `id` across devices, ⌘S, copy-on-select putting the caret back. A page drew its own textarea before and lacked
 * all of these (the person, 2026-12-14: 「这个输入框应该只是使用 ai 对话的输入框，否则好多能力都跟不上」).
 *
 * `id` is the draft's key and the composer's pane id (textarea[data-composer]): the pane's id when the page is in a
 * pane, so Gerdr's pane-wide behaviours find it. `submit` gets what would be sent; throwing puts it back in the box.
 */
export function DraftComposer({
  id,
  submit,
  agent = "",
  cwd = "",
  placeholder,
  bar,
  actions,
  top,
  sendLabel,
  emptyOk,
  initialText,
  handle,
}: {
  id: string;
  submit: (content: ContentBlock[]) => Promise<void>;
  agent?: string;
  cwd?: string;
  placeholder?: string;
  bar?: ReactNode;
  actions?: ReactNode;
  top?: ReactNode;
  sendLabel?: string;
  /** The send button works with the box empty too (`submit` gets []): the page has what to send without it. */
  emptyOk?: boolean;
  /** Put in the box when its draft is empty as it first shows (words saved elsewhere, e.g. a to-do's notes). */
  initialText?: string;
  handle?: (h: ComposerHandle | null) => void;
}) {
  // A stand-in: the composer reads a few things off its session (the agent's name for its add-ons' context, the folder)
  const session = useMemo<ChatSession>(() => ({ id: "", agent, cwd, status: "idle" }), [agent, cwd]);
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (initialText && !get().drafts[id]) setComposerText(id, initialText);
  }, [id]);
  // Stable, as the Composer is memo'd: a new object each render would redraw it on every keystroke of the page
  const sub = useRef(submit);
  sub.current = submit;
  const draft = useMemo(
    () => ({ submit: (c: ContentBlock[]) => sub.current(c), placeholder, bar, actions, top, sendLabel, emptyOk }),
    [placeholder, bar, actions, top, sendLabel, emptyOk],
  );
  const history = useMemo(() => () => [], []);
  return (
    <TooltipProvider delayDuration={400}>
      <Composer ref={handle} session={session} paneId={id} running={false} history={history} draft={draft} />
    </TooltipProvider>
  );
}

/** What is typed in a DraftComposer (or any composer) with this id, kept up to date. */
export function useDraftText(id: string): string {
  return useStore((s) => s.drafts[id] ?? "");
}

/** Replace what a DraftComposer (or any composer) with this id holds. */
export function setDraftText(id: string, text: string) {
  setComposerText(id, text);
}
