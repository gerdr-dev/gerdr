import { useState } from "react";
import { Blocks, Bot, ChevronDown, Copy, GitFork, MoreHorizontal, Pencil, RefreshCw, Server, SquareTerminal } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import type { SessionSummary } from "@/lib/types";
import { copyText } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import { set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { AgentIcon } from "./AgentIcon";
import { DirMenuSub } from "./DirMenu";
import { ActionKeys } from "./KeyCaps";

/**
 * What a conversation's ⋯ menu offers about the conversation itself, wherever it is shown: a pane's title bar
 * (Panes.tsx) and a panel's floating window (LayoutEdit.tsx). One list, so the window has the same everyday actions
 * as a pane (the person, 2026-12-14: the floating window should have the normal agent menu, switching agents and so on).
 * `paneId`: the pane it is in; moving to another computer needs one (MoveSessionDialog puts the result there).
 */
export function SessionMenuItems({ session, paneId }: { session: SessionSummary; paneId?: string }) {
  const hasHosts = useStore((s) => s.hosts.length > 0);
  const [more, setMore] = useState(false);
  const pluginCount = new Set(session.tags?.agentPlugins?.split(",").filter(Boolean)).size;
  const base = session.base ?? session.agent;
  const resumable = ["claude", "codex"].includes(base);
  const movable = hasHosts && !!paneId;
  const dir = session.workdir ?? session.cwd;
  return (
    <>
      {dir && <DirMenuSub dir={dir} host={session.host?.id} paneId={paneId} />}
      <DropdownMenuItem onSelect={() => set({ dialog: { kind: "sessionPlugins", sessionId: session.id } })}>
        <Blocks />
        {t("agentPlugins.title")}
        {pluginCount > 0 && (
          <span
            className="ml-auto min-w-4 rounded-full bg-brand/15 px-1 text-center text-[10px] leading-4 font-medium text-brand tabular-nums"
            aria-label={t("agentPlugins.picked", { count: pluginCount })}
          >
            {pluginCount}
          </span>
        )}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => set({ dialog: { kind: "rename", target: "session", id: session.id, value: session.title ?? "" } })}>
        <Pencil /> {t("panes.renameSession")}
        {paneId && <ActionKeys action="renamePane" />}
      </DropdownMenuItem>
      {/* A new conversation carrying this one so far, the same agent or another; this one stays (ForkSessionDialog) */}
      <DropdownMenuItem onClick={() => set({ dialog: { kind: "forkSession", sessionId: session.id } })}>
        <GitFork /> {t("panes.forkSession")}
      </DropdownMenuItem>
      {/* Gerdr's own id is the one name for a session, for people and for `gerdr session`. The agent's own session id
          changes on /clear and is only good for carrying on in a terminal, so it is only handed out inside that command. */}
      <DropdownMenuItem
        onClick={() =>
          copyText(session.id).then(
            () => toast(t("panes.idCopied")),
            () => toast.error(t("common.copyFailed")),
          )
        }
      >
        <Copy /> {t("panes.copyId")}
      </DropdownMenuItem>
      {/* Rarely needed: folded under 更多 so the menu stays short (asked for), not dropped — this is their only way in.
          Unfolded in place rather than a submenu: on a phone a submenu has no room on either side and was cut off */}
      {(resumable || movable) && (
        <>
          <DropdownMenuItem onSelect={(e) => (e.preventDefault(), setMore((v) => !v))}>
            <MoreHorizontal /> {t("common.more")}
            <ChevronDown className={cn("ml-auto transition-transform", more && "rotate-180")} />
          </DropdownMenuItem>
          {more && (
            <div className="ml-3 border-l pl-1">
              {resumable && session.agentSessionId && (
                <DropdownMenuItem
                  onClick={() =>
                    copyText(resumeCommand(base, session.cwd, session.agentSessionId!)).then(
                      () => toast(t("panes.resumeCopied")),
                      () => toast.error(t("common.copyFailed")),
                    )
                  }
                >
                  <SquareTerminal /> {t("panes.copyResume")}
                </DropdownMenuItem>
              )}
              {resumable && (
                // A conversation carried on elsewhere (herdr / a terminal) catches up when opened; this is the manual one
                <DropdownMenuItem
                  onClick={() =>
                    api
                      .reload(session.id)
                      .then(() => toast.success(t("panes.reloaded")))
                      .catch((e) => toast.error(e.message))
                  }
                >
                  <RefreshCw /> {t("panes.reload")}
                </DropdownMenuItem>
              )}
              {movable && (
                // Another computer this one drives (docs/dev/MULTIHOST.md): the conversation carries on over there
                <DropdownMenuItem onClick={() => set({ dialog: { kind: "moveSession", sessionId: session.id, paneId } })}>
                  <Server /> {t("panes.moveSession")}
                </DropdownMenuItem>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}

/**
 * "Switch agent" for a conversation on this computer, unfolded in place (see SessionMenuItems' 更多 for why): each other
 * agent carries the conversation on (`onPick`), the original stays.
 */
export function AgentSwitchItems({ session, switching, onPick }: { session: SessionSummary; switching: boolean; onPick: (agent: string) => void }) {
  const agents = useStore((s) => s.agents);
  const [open, setOpen] = useState(false);
  const others = agents.filter((a) => a.id !== session.agent);
  return (
    <>
      <DropdownMenuItem disabled={switching} onSelect={(e) => (e.preventDefault(), setOpen((v) => !v))}>
        <Bot /> {t("panes.changeAgent")}
        <ChevronDown className={cn("ml-auto transition-transform", open && "rotate-180")} />
      </DropdownMenuItem>
      {open && (
        <div className="ml-3 border-l pl-1">
          {others.length ? (
            others.map((a) => (
              <DropdownMenuItem key={a.id} disabled={!a.available} onClick={() => onPick(a.id)}>
                <AgentIcon agent={a.id} className="size-4 shrink-0" /> {t("panes.switchToAgent", { agent: a.name })}
              </DropdownMenuItem>
            ))
          ) : (
            <DropdownMenuItem disabled>{t("panes.noOtherAgents")}</DropdownMenuItem>
          )}
        </div>
      )}
    </>
  );
}

/** The shell command that carries this conversation on in a terminal, in its own directory (Gerdr catches up on it
 * when the session is opened again). */
function resumeCommand(agent: string, cwd: string, agentSessionId: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const resume = agent === "codex" ? `codex resume ${agentSessionId}` : `claude --resume ${agentSessionId}`;
  return cwd ? `cd ${q(cwd)} && ${resume}` : resume;
}
