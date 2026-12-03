import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type UsageInfo } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";

/*
 * The quota panel for /usage in the composer. Data is structured (backend /api/usage → the adapter's _gerdr/usage:
 * claude's get_usage, codex's account/rateLimits/read, and agy usage --json). The sidebar's always-on meter is an
 * add-on now (gerdr-dev/gerdr-addon: usage-meter), drawn through g.slot("panel").
 */

/** Which /api/usage account id a session belongs to (claude / codex / agy, including custom roles running `agy acp`). */
export function usageAgentId(agent: string, base?: string, defs?: { id: string; command?: string[] }[]): string {
  const id = base || agent;
  if (id === "claude" || id === "codex" || id === "agy") return id;
  const cmd = defs?.find((d) => d.id === id)?.command?.[0];
  if (cmd) {
    const bin = cmd.split(/[/\\]/).pop()?.toLowerCase();
    if (bin === "agy" || bin === "agy.exe") return "agy";
  }
  return id;
}

const POLL = 3 * 60_000;

function useUsage(enabled = true) {
  const [list, setList] = useState<UsageInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async (force?: boolean) => {
    setLoading(true);
    try {
      setList(await api.usage(force));
    } catch {
      /* 拿不到就留着上一次的 */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), POLL);
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load, enabled]);
  return { list, loading, refresh: () => load(true) };
}

function tone(pct: number) {
  return pct >= 90 ? "bg-bad" : pct >= 70 ? "bg-warn" : "bg-brand";
}

function Bar({ pct, className }: { pct: number; className?: string }) {
  return (
    <div className={cn("h-1 overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full", tone(pct))} style={{ width: `${Math.min(100, Math.max(pct > 0 ? 3 : 0, pct))}%` }} />
    </div>
  );
}

function fmtReset(ms: number, now: number) {
  const d = new Date(ms);
  const when = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const left = ms - now;
  if (left <= 0) return t("usageMeter.resets", { when });
  const mins = Math.round(left / 60_000);
  const rest = mins < 60 ? `${Math.max(1, mins)}m` : mins < 48 * 60 ? `${Math.round(mins / 60)}h` : t("usageMeter.days", { n: Math.round(mins / 1440) });
  return t("usageMeter.resetsLeft", { when, left: rest });
}

/*
 * 输入框里的 /usage：gerdr 自己接，不发给 agent —— claude 的 /usage 会起一轮、进对话记录，codex 的 app-server 根本没有这个命令。
 * 画成输入框上面的一小块浮层（和斜杠命令列表同一个位置），不用弹窗：看一眼额度不该挡住整个界面。点外面 / Esc 收起。
 * 数据和侧栏那份一样（/api/usage），只画这个会话的 agent 那一家；一打开就强刷一次（hub 里仍有最小间隔，不会真连着问）。
 */
export function UsagePanel({ agent, onClose }: { agent: string; onClose: () => void }) {
  // 不轮询：开着才要，打开时强刷一次就够
  const { list, loading, refresh } = useUsage(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    refresh();
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    // Esc 只收浮层：截在 document 的捕获阶段，不让它再去打断 agent（输入框里 Esc 是打断）
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, []);
  const u = list?.find((x) => x.agent === agent);
  const limits = u?.data?.limits ?? [];
  const name = u?.name || (agent === "claude" ? "Claude Code" : agent === "codex" ? "Codex" : agent === "agy" ? "Antigravity" : agent);
  const now = Date.now();
  return (
    <div
      ref={ref}
      className="absolute bottom-full left-3 z-20 mb-1 w-72 max-w-[calc(100%-1.5rem)] rounded-lg border bg-popover px-3 py-2 text-[12px] shadow-lg"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <span className="font-medium">{name}</span>
        {u?.data?.plan && <span className="text-muted-foreground">{u.data.plan}</span>}
        <span className="flex-1" />
        <button
          type="button"
          className="flex items-center gap-1 rounded-sm px-1 text-[11px] text-muted-foreground hover:text-foreground"
          onClick={refresh}
          disabled={loading}
          title={
            u?.at ? t("usageMeter.updatedAt", { time: new Date(u.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }) : t("common.refresh")
          }
        >
          <RefreshCw className={cn("size-3", loading && "animate-spin")} />
        </button>
      </div>
      {!list ? (
        <div className="py-1 text-muted-foreground">{t("usageMeter.reading")}</div>
      ) : !u || (!limits.length && !u.error) ? (
        // API key / Bedrock 之类没有套餐额度；没装这个 agent 的 CLI 时 /api/usage 里也没有它
        <div className="py-1 text-muted-foreground">{t("usageMeter.noPlan")}</div>
      ) : (
        <div className="space-y-2">
          {u.error && <div className="text-warn">{u.data ? t("usageMeter.stale") : t("usageMeter.error", { error: u.error })}</div>}
          {limits.map((l) => (
            <div key={l.kind + l.label}>
              <div className="mb-1 flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate">{l.label}</span>
                <span className="tabular-nums">{Math.round(l.percent)}%</span>
              </div>
              <Bar pct={l.percent} />
              {!!l.resetsAt && <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">{fmtReset(l.resetsAt, now)}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// The last /api/usage reading, so the context details show the quota at once when they open again (then refresh it)
let lastUsage: UsageInfo[] | null = null;

function leftShort(ms: number, now: number) {
  const mins = Math.round((ms - now) / 60_000);
  if (mins <= 0) return "";
  if (mins < 60) return `${mins}m`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ""}`;
  return t("usageMeter.days", { n: Math.round(mins / 1440) });
}

/*
 * The plan quota in the context details (ChatHost.contextDetails): the session's agent's limits (5-hour, weekly…),
 * one line each with a bar and the time to its reset. Only while the popup is open: one read on open (the hub keeps
 * a minimum interval, so it rarely asks the agent). Agents without a plan (an API key, Gerdr Agent) show nothing.
 */
export function ContextQuota({ sessionId, agent }: { sessionId: string; agent: string }) {
  // A role (an agent with its own prompt) answers with its base agent's account: the quota is the base's
  const base = useStore((s) => usageAgentId(agent, s.sessions[sessionId]?.base, s.config.agents));
  const [list, setList] = useState(lastUsage);
  useEffect(() => {
    let live = true;
    api.usage().then(
      (l) => {
        lastUsage = l;
        if (live) setList(l);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const u = list?.find((x) => x.agent === base);
  const limits = u?.data?.limits ?? [];
  if (!limits.length) return null;
  const now = Date.now();
  return (
    <div className="space-y-1.5 border-t border-border/60 pt-2 text-[12px] leading-4">
      <div className="flex items-baseline gap-1.5 text-[11px] leading-none text-muted-foreground">
        <span>{t("usageMeter.quota")}</span>
        {u?.data?.plan && <span className="truncate">{u.data.plan}</span>}
        {u?.error && <span className="ml-auto text-warn">{t("usageMeter.staleShort")}</span>}
      </div>
      {limits.map((l) => {
        const left = l.resetsAt ? leftShort(l.resetsAt, now) : "";
        return (
          <div key={l.kind + l.label} title={l.resetsAt ? fmtReset(l.resetsAt, now) : undefined}>
            <div className="mb-1 flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{l.label}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">
                <span className={cn("font-medium", l.percent >= 90 ? "text-bad" : l.percent >= 70 ? "text-warn" : "text-popover-foreground")}>
                  {Math.round(l.percent)}%
                </span>
                {left && <span className="text-muted-foreground"> · {left}</span>}
              </span>
            </div>
            <Bar pct={l.percent} className="bg-border/70" />
          </div>
        );
      })}
    </div>
  );
}
