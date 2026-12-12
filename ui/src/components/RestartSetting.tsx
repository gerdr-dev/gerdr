import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError, type Busy } from "@/lib/api";
import { AgentIcon } from "@/components/AgentIcon";
import { useStore } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";

// Settings → Versions → "Restart Gerdr" (POST /api/restart). Before it there was no way to restart the backend from
// the UI: the App only swaps in a new one by itself once nothing is running, and quitting the App leaves the
// background service up. Shown remotely too: away from the computer it is the only way to restart it, and only a
// process something brings back (can) is restarted, whose remote access reconnects as it starts.

/** What a restart would cut off, as one sentence; "" = nothing. */
export function busyText(b: Busy): string {
  const parts: string[] = [];
  if (b.turns) parts.push(t("restartSetting.turns", { n: b.turns }));
  if (b.waiting) parts.push(t("restartSetting.waiting", { n: b.waiting }));
  if (b.tasks) parts.push(t("restartSetting.tasks", { n: b.tasks }));
  if (b.terms) parts.push(t("restartSetting.terms", { n: b.terms }));
  return parts.join(t("restartSetting.sep"));
}

export function RestartSetting() {
  const [can, setCan] = useState<boolean | null>(null);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    api
      .restartInfo()
      .then((r) => setCan(r.can))
      .catch(() => setCan(null));
  }, []);

  if (can === null) return null;

  const restart = async () => {
    // Asked again at the click: what was running when Settings opened is long out of date
    let what = "";
    try {
      what = busyText((await api.restartInfo()).busy);
    } catch {}
    if (what) {
      const ok = await askConfirm({
        title: t("restartSetting.confirmTitle"),
        description: t("restartSetting.confirmBody", { what }),
        action: t("restartSetting.anyway"),
        destructive: true,
      });
      if (!ok) return;
    }
    setRestarting(true);
    try {
      await api.restart();
    } catch (e) {
      toast.error((e as Error).message);
      setRestarting(false);
      return;
    }
    // The old process answers for another ~0.3s, and launchd may hold the new one back up to 10s (ThrottleInterval):
    // wait until the backend has been unreachable once, then until it answers again. The page's WebSocket
    // reconnects by itself.
    const deadline = Date.now() + 30_000;
    let down = false;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      const up = await api.restartInfo().then(
        () => true,
        () => false,
      );
      if (!up) down = true;
      else if (down) {
        setRestarting(false);
        toast.success(t("restartSetting.done"));
        return;
      }
    }
    setRestarting(false);
    toast.error(t("restartSetting.timeout"));
  };

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px]">{t("restartSetting.title")}</div>
        <div className="text-[12px] text-muted-foreground">{can ? t("restartSetting.hint") : t("restartSetting.terminal")}</div>
      </div>
      <Button size="sm" variant="outline" disabled={!can || restarting} onClick={restart}>
        {restarting && <Loader2 className="size-3.5 animate-spin" />}
        {restarting ? t("restartSetting.restarting") : t("restartSetting.button")}
      </Button>
    </div>
  );
}

// Settings → Versions → "Restart an agent's process" (POST /api/agents/restart, `gerdr agent restart`): one row per
// agent whose process is up. A codex app-server lives as long as Gerdr and keeps offering the models of the CLI
// version it started as; this picks up an upgraded CLI without restarting Gerdr (codex also swaps by itself once idle).
export function AgentRestartSetting() {
  const [running, setRunning] = useState<{ id: string; busy: Busy }[] | null>(null);
  const [busyId, setBusyId] = useState("");
  const agents = useStore((s) => s.agents);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const load = () =>
    api
      .runningAgents()
      .then(setRunning)
      .catch(() => setRunning(null));
  useEffect(() => {
    load();
  }, []);

  if (running === null) return null;

  const restart = async (id: string) => {
    setBusyId(id);
    try {
      await api.restartAgent(id).catch(async (e) => {
        if (!(e instanceof ApiError && e.code === "busy")) throw e;
        // Asked with what runs now, not what ran when Settings opened
        const now = (await api.runningAgents()).find((x) => x.id === id);
        const ok = await askConfirm({
          title: t("agentRestart.confirmTitle", { agent: name(id) }),
          description: t("restartSetting.confirmBody", { what: now ? busyText(now.busy) : "" }),
          action: t("restartSetting.anyway"),
          destructive: true,
        });
        if (ok) await api.restartAgent(id, true);
        else throw null;
      });
      toast.success(t("agentRestart.done", { agent: name(id) }));
    } catch (e) {
      if (e) toast.error((e as Error).message);
    } finally {
      setBusyId("");
      load();
    }
  };

  return (
    <div className="space-y-2">
      <div className="min-w-0">
        <div className="text-[13px]">{t("agentRestart.title")}</div>
        <div className="text-[12px] text-muted-foreground">{t("agentRestart.hint")}</div>
      </div>
      {running.length === 0 && <div className="text-[12px] text-muted-foreground">{t("agentRestart.none")}</div>}
      {running.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-2 text-[13px]">
            <AgentIcon agent={r.id} className="size-4 shrink-0" />
            <span className="truncate">{name(r.id)}</span>
            {busyText(r.busy) && <span className="truncate text-[12px] text-muted-foreground">{busyText(r.busy)}</span>}
          </div>
          <Button size="sm" variant="outline" disabled={!!busyId} onClick={() => restart(r.id)}>
            {busyId === r.id && <Loader2 className="size-3.5 animate-spin" />}
            {t("restartSetting.button")}
          </Button>
        </div>
      ))}
    </div>
  );
}
