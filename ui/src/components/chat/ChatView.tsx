import { useContext, useMemo } from "react";
import { ChatView as Chat, type GPart } from "@gerdr/chat";
import { useCommandSet } from "@/lib/commandSets";
import { useSessionOptions } from "@/lib/optionSets";
import type { SessionSummary } from "@/lib/types";
import { mountInfo } from "@/lib/mounts";
import { startWordsOf } from "@/lib/startPages";
import { startPageOn, useStore } from "@/lib/store";
import { isEmptyChat, workProjectOf } from "@/lib/work";
import { StartHead } from "../StartParts";
import { TabActive } from "../Panes";

/**
 * The chat package's ChatView, told whether this gerdr tab is showing (scroll positions are only recorded then), with
 * the session's slash commands and mode / option lists filled in: the server sends them as keys, fetched only for sessions on screen, and its
 * cwd set to where the agent works now.
 */
export function ChatView(props: {
  session: SessionSummary;
  paneId: string;
  focused: boolean;
  sub?: string;
  /** Scroll to a part and flash it (the package's ChatView focus): the Work drawer jumping to a card. */
  focus?: { match: (part: GPart) => boolean; seq: number };
}) {
  const commands = useCommandSet(props.session.commandsKey);
  // The mode / option dropdowns: the server sends the lists as a key too (lib/optionSets.ts)
  const { modes, configOptions } = useSessionOptions(props.session);
  // The chat's cwd is where the agent works: relative paths it prints, `!` commands, the @ file search. That is the
  // workdir once the agent has moved itself (Claude's EnterWorktree), not the directory the session was started in.
  const session = useMemo(() => {
    const s = props.session;
    return { ...s, ...(commands ? { commands } : {}), modes, configOptions, cwd: s.workdir ?? s.cwd };
  }, [props.session, commands, modes, configOptions]);
  const startPage = useStore(startPageOn);
  return (
    <Chat {...props} session={session} active={useContext(TabActive)}>
      {startPage && isEmptyChat(session) && !props.sub && <EmptyStart session={session} />}
    </Chat>
  );
}

/**
 * A panel's assistant with nothing said to it yet: what it can be asked, in place of the agent's name and folder (with
 * the start page, Labs). Only the assistant's column: a conversation begun from the new-conversation page has shown its
 * page already, and seeing it again there read as "nothing started" (user report). And not where a page of the panel is
 * its assistant (ui.json "assistant", the Superagent's secretary): the words are its conversations', not that one's.
 */
function EmptyStart({ session }: { session: SessionSummary }) {
  const key = workProjectOf(session.id);
  const words = key && !mountInfo(key)?.config?.assistant ? startWordsOf(key) : undefined;
  if (!words) return null;
  return (
    // Over the package's own empty text, as far as the box
    <div className="absolute inset-x-0 top-0 z-10 bg-background px-4 pt-16 pb-8">
      <StartHead words={words} small />
    </div>
  );
}
