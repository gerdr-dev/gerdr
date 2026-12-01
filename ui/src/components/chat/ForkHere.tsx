import { GitFork } from "lucide-react";
import type { MessageInfo } from "@gerdr/chat";
import { t } from "@/lib/i18n";
import { set } from "@/lib/store";
import { transcript } from "@/lib/store/transcripts";

/**
 * Where a fork from this reply ends: right before the user message after it (hub CreateOptions.ForkBefore), so what
 * was talked over since (another direction tried in the same conversation) stays behind. A reply's id is
 * "<message id>:<part>" (MessageInfo); an interjection sits inside a turn and can't be the cut, so the first message
 * that started a turn counts. undefined: nothing was said after it, and the fork is the whole conversation. null: not
 * a reply of this session's own log (a subagent's view), no button.
 */
export function forkBeforeOf(sessionId: string, replyId: string): string | undefined | null {
  const msgs = transcript(sessionId).messages;
  const mi = msgs.findIndex((m) => m.id === replyId.slice(0, replyId.lastIndexOf(":")));
  if (mi < 0) return null;
  for (const m of msgs.slice(mi + 1)) {
    if (m.role === "user" && m.metadata?.messageId && !m.metadata.steer) return m.metadata.messageId;
  }
  return undefined;
}

/** "Fork from here" on a finished reply's line: the Fork dialog (ForkSessionDialog), cut at this reply. */
export function ForkHere({ info }: { info: MessageInfo }) {
  if (info.role !== "assistant" || forkBeforeOf(info.sessionId, info.id) === null) return null;
  return (
    <button
      type="button"
      title={t("forkSession.here")}
      aria-label={t("forkSession.here")}
      className="flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
      // Worked out on the click, not at render: the user message after it may come in later
      onClick={() => set({ dialog: { kind: "forkSession", sessionId: info.sessionId, before: forkBeforeOf(info.sessionId, info.id) ?? undefined } })}
    >
      <GitFork />
    </button>
  );
}
