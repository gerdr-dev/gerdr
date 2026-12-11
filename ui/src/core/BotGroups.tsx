import { Bot, ChevronRight, Loader2, MoreHorizontal, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type BotIntake } from "@/lib/api";
import { t } from "@/lib/i18n";
import { locateSession } from "@/lib/layout";
import { set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CodeRow, showInCodeView } from "./CodeView";
import { useSessions } from "./sessions";

// A panel's bots in its list, each a group as the Superagent's secretary is (the person, 2026-12-11: 「bot 应该显式出来
// 吧」「应该参考 superagent 给秘书对话一样」): the bot's row heads its conversations (tag bot=<key>), folds them, and has
// a + — a prompt bot opens an empty conversation the person talks into (POST /api/bots/open), a panel's own intake
// (a function) takes a line or a link (POST /api/bots/send) — and a ⋯ to edit it in Settings → Bots or switch it off.
// A bot is a panel's intake (docs/dev/INTAKES.md); which bots a panel has is Gerdr's (GET /api/bots), not the panel's.

type Sess = { id: string; updatedAt?: number; createdAt?: number; status?: string; tags?: Record<string, string> };

// One fetch for every group on screen; refreshed when the window comes back (a bot made or changed in Settings)
let cache: BotIntake[] | null = null;
const listeners = new Set<(l: BotIntake[]) => void>();
let loading = false;
function load() {
  if (loading) return;
  loading = true;
  api
    .bots()
    .then((r) => {
      cache = r.list;
      listeners.forEach((f) => f(r.list));
    })
    .catch(() => {})
    .finally(() => (loading = false));
}
function useBots(panel: string) {
  const [list, setList] = useState(cache);
  useEffect(() => {
    listeners.add(setList);
    if (!cache) load();
    const again = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      listeners.delete(setList);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, []);
  return useMemo(() => (list ?? []).filter((b) => b.panel === panel && !b.off).sort((a, b) => a.name.localeCompare(b.name)), [list, panel]);
}

/** A panel's bots, each a group of its conversations (see above). `panel`: the panel's key (default/content). */
export function BotGroups({ panel, className }: { panel: string; className?: string }) {
  const bots = useBots(panel);
  if (!bots.length) return null;
  return (
    <div className={cn("pt-1 pb-1", className)}>
      {bots.map((b) => (
        <BotGroup key={b.key} bot={b} />
      ))}
    </div>
  );
}

function foldKey(key: string) {
  return "gerdr.botGroup." + key;
}

function BotGroup({ bot }: { bot: BotIntake }) {
  const mine = useSessions((s) => s.tags?.bot === bot.key) as Sess[];
  const [open, setOpen] = useState(() => localStorage.getItem(foldKey(bot.key)) !== "0");
  const [olderOpen, setOlderOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const at = (s: Sess) => s.updatedAt ?? s.createdAt ?? 0;
  const sorted = useMemo(() => mine.slice().sort((a, b) => at(b) - at(a)), [mine]);
  // Shown: what is open (has a pane), running, waiting or unread; the rest is closed and folds away, so a row's ×
  // takes it out of the group as it does from Code's list (it used to stay, listed by age: 「点击关闭之后，关不掉」)
  const shown = useStore((st) => {
    const ids = new Set<string>();
    for (const s of mine) if (st.unread[s.id] || s.status === "running" || s.status === "waiting" || locateSession(st.layout, s.id)) ids.add(s.id);
    return [...ids].sort().join(" ");
  });
  const recent = sorted.filter((s) => shown.split(" ").includes(s.id));
  const older = sorted.filter((s) => !recent.includes(s));
  const working = mine.some((s) => s.status === "running");

  const fold = () => {
    localStorage.setItem(foldKey(bot.key), open ? "0" : "1");
    setOpen(!open);
  };
  const plus = async () => {
    if (!bot.prompt) return setAsking((a) => !a);
    setBusy(true);
    try {
      const r = await api.openBot(bot.key);
      if (r.result?.session) showInCodeView(r.result.session);
      if (!open) fold();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const hand = async () => {
    const s = text.trim();
    if (!s) return;
    setBusy(true);
    try {
      const r = await api.sendBot(bot.key, s);
      setText("");
      setAsking(false);
      if (r.result?.summary) toast.success(r.result.summary);
      if (r.result?.session) showInCodeView(r.result.session);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const edit = () => set({ dialog: { kind: "settings", tab: "bots", bot: bot.key } });
  const off = async () => {
    try {
      await api.setBotOff(bot.key, true);
      toast.success(t("bots.group.off", { name: bot.name }));
      load();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <>
      <div
        role="button"
        title={bot.description}
        onClick={fold}
        className="group relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-0.5 pr-1 pl-1.5 text-[12px] text-foreground/90 select-none hover:bg-accent/60 max-md:min-h-11 max-md:py-1.5"
      >
        <Bot className="size-3.5 shrink-0 text-muted-foreground max-md:size-4" />
        <span className="min-w-0 truncate font-medium">{bot.name}</span>
        <span
          className="-ml-1 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground"
          title={open ? t("bots.group.fold") : t("bots.group.unfold", { n: mine.length })}
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        </span>
        <span className="flex-1" />
        {!open && working && <span className="size-2 shrink-0 animate-pulse rounded-full bg-ok" />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground data-[state=open]:opacity-100 max-md:opacity-100"
              title={t("bots.group.more")}
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onClick={edit}>{t("bots.group.edit")}</DropdownMenuItem>
            <DropdownMenuItem onClick={off}>{t("bots.group.switchOff")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          title={bot.prompt ? t("bots.group.new") : t("bots.group.hand")}
          disabled={busy}
          onClick={(e) => (e.stopPropagation(), plus())}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
        </button>
      </div>
      {asking && (
        <div className="flex items-center gap-1 py-1 pr-1 pl-6">
          <input
            autoFocus
            value={text}
            disabled={busy}
            placeholder={t("bots.group.hand")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void hand();
              if (e.key === "Escape") setAsking(false);
            }}
            className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-[12px] outline-none focus:border-brand"
          />
        </div>
      )}
      {open && (
        <div className="pl-3">
          {recent.map((s) => (
            <CodeRow key={s.id} session={s.id} />
          ))}
          {older.length > 0 && (
            <>
              <div
                role="button"
                onClick={() => setOlderOpen(!olderOpen)}
                className="flex h-6 cursor-default items-center gap-1 pl-1.5 text-[11px] text-muted-foreground select-none hover:text-foreground"
              >
                <ChevronRight className={cn("size-3 transition-transform", olderOpen && "rotate-90")} />
                {t("bots.group.older", { n: older.length })}
              </div>
              {olderOpen && older.map((s) => <CodeRow key={s.id} session={s.id} />)}
            </>
          )}
          {!mine.length && <p className="py-1 pl-1.5 text-[11px] text-muted-foreground">{t("bots.group.none")}</p>}
        </div>
      )}
    </>
  );
}
