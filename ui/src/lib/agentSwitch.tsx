import { createContext, useContext, useEffect, useState } from "react";
import type { ChatSession } from "@gerdr/chat";
import type { OptGroup } from "@gerdr/chat/components/OptionMenu";
import { AgentIcon } from "@/components/AgentIcon";
import { api } from "./api";
import { codeMenuItems, type CodeMenuItem } from "./codeMenu";
import { t } from "./i18n";
import { useStore } from "./store";
import type { AgentInfo, SessionSummary } from "./types";
import { workProjectOf } from "./work";

// Which agent carries a conversation on: the ⋯ menu's 更换 agent and the first line of the composer's model panel are
// the same switch. Whoever shows the conversation (a pane, a panel's page, a floating window) does it, since the new
// conversation takes the old one's place there; the composer finds it by context.

export type AgentSwitch = {
  /** The agent it is going over to, while it does */
  to?: string;
  pick(agent: string): void;
};

export const AgentSwitchContext = createContext<AgentSwitch | undefined>(undefined);

/** `run` switches and shows the new conversation; it says itself what went wrong (continueSession). */
export function useAgentSwitch(run: (agent: string) => Promise<unknown>): AgentSwitch {
  const [to, setTo] = useState<string>();
  return {
    to,
    pick: (agent) => {
      if (to) return;
      setTo(agent);
      run(agent)
        .catch(() => {})
        .finally(() => setTo(undefined));
    },
  };
}

/**
 * A panel's conversation switches too: the new one keeps its tags and instructions, so it stays in the panel (hub
 * handoff.go). Not a bot's conversation: a chat has its own switch (core BotGroups' botChatMenu), and its main one runs
 * the agent its panel says, so a switch here would make a second main. Nor a panel's own agent column (workProjectOf).
 */
export const canSwitchAgent = (s: SessionSummary) => !s.tags?.bot && !workProjectOf(s.id);

/** The agents of the computer a conversation is on (`host`; none: this one). undefined: not known yet. */
export function useAgentsOn(host?: string): { agents?: AgentInfo[]; error?: string } {
  const here = useStore((s) => s.agents);
  const [there, setThere] = useState<{ agents?: AgentInfo[]; error?: string }>({});
  useEffect(() => {
    if (!host) return;
    let active = true;
    api.agents(host).then(
      ({ agents }) => active && setThere({ agents }),
      (e) => active && setThere({ error: String(e.message ?? e) }),
    );
    return () => {
      active = false;
    };
  }, [host]);
  return host ? there : { agents: here };
}

/** The switch of whoever keeps this conversation its own way: a panel (the Superagent's tasks and secretary), a bot. */
const ownSwitch = (items: CodeMenuItem[]) => items.find((it) => (it.id === "agent" || it.id === "bot-agent") && it.children?.length);

/**
 * The composer's line of agents (ChatHost composer.useAgents), called while its panel is open: a hosting panel is asked
 * then, as for the ⋯ menu. Where the conversation can't go over to another, the line has only its own agent.
 */
export function useAgentGroup(chat: ChatSession, paneId: string): OptGroup | undefined {
  const session = useStore((s) => s.sessions[chat.id]);
  const here = useContext(AgentSwitchContext);
  const host = session?.host?.id;
  const { agents = [] } = useAgentsOn(host);
  // A panel's own switch says it is under way only when asked again
  const [own, setOwn] = useState<string>();
  const [, ask] = useState(0);
  useEffect(() => {
    if (!own) return;
    const timer = setInterval(() => {
      if (ownSwitch(codeMenuItems(paneId, chat.id))?.disabled) ask((n) => n + 1);
      else setOwn(undefined);
    }, 300);
    return () => clearInterval(timer);
  }, [own, paneId, chat.id]);
  if (!session) return undefined;

  const item = ownSwitch(codeMenuItems(paneId, session.id));
  const choice = (agent: string) => item?.children?.find((c) => c.id === `${item.id}-${agent}`);
  const can = item ? true : !!here && canSwitchAgent(session);
  const to = own ?? here?.to;
  const busy = !!to || !!item?.disabled;
  const running = session.status === "running" || session.status === "waiting";
  const listed = agents.filter((a) => a.id === session.agent || (can && (!item || choice(a.id))));
  return {
    id: "agent",
    label: "Agent",
    value: to ?? session.agent,
    busy,
    locked: busy || running,
    note: !can ? undefined : t(busy ? "agentSwitch.busy" : running ? "agentSwitch.running" : "agentSwitch.note"),
    options: (listed.length ? listed : [{ id: session.agent, name: session.agent, available: true } as AgentInfo]).map((a) => ({
      value: a.id,
      name: a.name,
      icon: <AgentIcon agent={a.id} info={host ? a : undefined} className="size-3.5 shrink-0" />,
      disabled: !a.available && a.id !== session.agent,
      description: a.available || a.id === session.agent ? undefined : (a.addon && a.error) || t("newSession.notInstalled"),
    })),
    onChange: (agent) => {
      if (!item) return here?.pick(agent);
      setOwn(agent);
      choice(agent)?.onSelect?.();
    },
  };
}
