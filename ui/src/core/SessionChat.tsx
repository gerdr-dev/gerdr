import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bot } from "lucide-react";
import type { GPart } from "@gerdr/chat";
import { ChatView } from "@/components/chat/ChatView";
import { cardOf } from "@/components/chat/ToolCard";
import { PixelLoader } from "@/components/chat/PixelLoader";
import { TabActive } from "@/components/Panes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { markRead, set, useStore } from "@/lib/store";
import { useWindowInFront } from "@/lib/front";
import { noticeSeen } from "@/lib/android";
import type { SessionSummary } from "@/lib/types";
import { syncWatch } from "@/lib/sync";
import { holdSendNow } from "@/lib/chatHost";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { takeSubagents } from "@/lib/subagents";
import { addShownChat } from "@/lib/shownChats";
import { inSight, useChatInHand } from "@/lib/chatInHand";
import { StatusDot } from "@/components/AgentIcon";

/** Streams a conversation while a mounted page shows it (store mountWatch), like a pane on screen. */
function useWatched(id: string) {
  useEffect(() => {
    set((s) => ({ mountWatch: { ...s.mountWatch, [id]: (s.mountWatch[id] ?? 0) + 1 } }));
    syncWatch();
    return () => {
      set((s) => {
        const n = (s.mountWatch[id] ?? 1) - 1;
        const next = { ...s.mountWatch };
        if (n > 0) next[id] = n;
        else delete next[id];
        return { mountWatch: next };
      });
      syncWatch();
    };
  }, [id]);
}

/**
 * One conversation, the whole chat with its input box (images, files, permissions, questions, cards), for a page to
 * put wherever it wants: the same component as a pane in Code, fed by the same connection. It fills its parent's
 * height. jump: scroll to the card with that ref (a tool result's gerdrCard.ref) and flash it; bump seq to jump again.
 * sendNow: every message sent from here goes in right away while the agent runs (the composer's "send now"), instead
 * of waiting for its current step to end.
 * sub: show one of its subagents' conversation instead (the toolCallId of the call that started it, as in
 * ctx.sessions' tasks), read-only, with a way back to the main one. "查看对话" on a subagent's card opens it here too.
 * onSub: the page decides what shows (a board switches through its own list of conversations): "查看对话" and the way
 * back call it (null = the main conversation) instead of switching here; `sub` then is what shows.
 */
export function SessionChat({
  id,
  focused = false,
  jump,
  className,
  sendNow = false,
  sub,
  onSub,
}: {
  id: string;
  focused?: boolean;
  jump?: { ref: string; seq: number };
  className?: string;
  sendNow?: boolean;
  sub?: string;
  onSub?: (toolCallId: string | null, title?: string) => void;
}) {
  // For the inbox: a question from this conversation while it's on screen here goes in quietly (lib/shownChats).
  // Before useWatched: its mountWatch change is what has the inbox look again, and by then this must be registered.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (box.current ? addShownChat(box.current, id) : undefined), [id]);
  useWatched(id);
  // The subagent shown instead of the main conversation: the page's choice (sub), or "查看对话" on a card here
  const [shownSub, setShownSub] = useState<{ id: string; title?: string } | null>(sub ? { id: sub } : null);
  useEffect(() => setShownSub(sub ? { id: sub } : null), [sub]);
  const pick = useRef(onSub);
  pick.current = onSub;
  useEffect(() => takeSubagents(id, (tc, title) => (pick.current ? pick.current(tc, title) : setShownSub({ id: tc, title }))), [id]);
  useEffect(() => (sendNow ? holdSendNow(id) : undefined), [id, sendNow]);
  const session = useStore((s) => s.sessions[id]);
  const ready = useStore((s) => s.ready);
  // Shown and focused in a panel (a board's drawer), or touched last, is seen, as a focused pane in Code is (Panes.tsx): its unread mark
  // clears, also when a turn ends while it is open. Only with the window in front: unread is shared by every device
  const unread = useStore((s) => !!s.unread[id]);
  const front = useWindowInFront();
  const inHand = useChatInHand(box);
  useEffect(() => {
    if ((focused || (inHand && inSight(box.current))) && front && unread && !shownSub) markRead(id);
  }, [focused, inHand, front, unread, id, shownSub]);
  useEffect(() => {
    if (focused && front && !shownSub) noticeSeen(id);
  }, [focused, front, id, shownSub]);
  // A jump is done once: the main chat remounts when coming back from a subagent's conversation, and ChatView keeps
  // which jump it handled per mount, so the same one scrolled to its card again and the chat lost its place
  const jumped = useRef<number | undefined>(undefined);
  if (shownSub) jumped.current = jump?.seq;
  const focus = useMemo(
    () => (jump && jump.seq !== jumped.current ? { match: (p: GPart) => cardOf(p)?.ref === jump.ref, seq: jump.seq } : undefined),
    [jump?.ref, jump?.seq, !!shownSub], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // A mounted page is a React root of its own: the contexts the chat reads in Code (tooltips, "is this tab showing")
  // aren't above it, so they're given here. Its text size is gerdr's setting (--gerdr-font, App.tsx), not whatever the
  // page's own stylesheet gives its area (a panel's `body { font-size: 14px }` lands on it): it's gerdr's chat.
  return (
    <TooltipProvider delayDuration={400}>
      <TabActive.Provider value>
        {/* data-composer-scope: copy-on-select puts the cursor back in this chat's composer (lib/copysel.ts) */}
        <div ref={box} className={cn("h-full min-h-0", className)} style={{ fontSize: "var(--gerdr-font, 14px)" }} data-composer-scope>
          {session && shownSub ? (
            <SubagentChat session={session} sub={shownSub} onBack={() => (onSub ? onSub(null) : setShownSub(null))} />
          ) : session ? (
            <ChatView key={id} session={session} paneId={`mount:${id}`} focused={focused} focus={focus} />
          ) : (
            <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">
              {ready ? t("workView.peekGone") : <PixelLoader className="size-4" />}
            </div>
          )}
        </div>
      </TabActive.Provider>
    </TooltipProvider>
  );
}

/** A subagent's conversation in a mounted chat: read-only (as in Code's sub pane), a line on top to go back. */
function SubagentChat({ session, sub, onBack }: { session: SessionSummary; sub: { id: string; title?: string }; onBack: () => void }) {
  const task = session.tasks?.find((x) => x.toolCallId === sub.id);
  const title = task?.description || sub.title || t("panes.subAgent");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[12px]">
        <button
          className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={onBack}
        >
          <ArrowLeft className="size-3.5" />
          {t("sessionChat.back")}
        </button>
        <Bot className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {task?.status === "running" && <StatusDot status="running" />}
      </div>
      <div className="min-h-0 flex-1">
        <ChatView key={`sub:${sub.id}`} session={session} paneId={`mount:${session.id}:${sub.id}`} focused={false} sub={sub.id} />
      </div>
    </div>
  );
}
