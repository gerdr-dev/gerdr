import { Bot, ChevronRight, Loader2, MoreHorizontal, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type BotIntake } from "@/lib/api";
import { t } from "@/lib/i18n";
import { locateSession } from "@/lib/layout";
import { hostedClose } from "@/lib/actions/hosted";
import { get, set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CodeRow, type CodeRowProps, codeSessionMenu, showInCodeView } from "./CodeView";
import { AgentIcon } from "@/components/AgentIcon";
import { setGerdrCodeMenu, type CodeMenuItem } from "@/lib/codeMenu";
import { useSessions } from "./sessions";

// A panel's bots in its list, each a group as the Superagent's secretary is (the person, 2026-12-11: 「bot 应该显式出来
// 吧」「应该参考 superagent 给秘书对话一样」): the bot's row heads its conversations (tag bot=<key>), folds them, and has
// a + — a prompt bot, or a function bot with an `open`, opens an empty conversation the person talks into, a chat
// like any other (POST /api/bots/open); a function bot without one takes a line or a link (POST /api/bots/send) — and
// a ⋯ to edit it in Settings → Bots or switch it off.
// A bot is a panel's intake (docs/dev/INTAKES.md); which bots a panel has is Gerdr's (GET /api/bots), not the panel's.

type Sess = {
  id: string;
  title?: string;
  lastSeq?: number;
  turn?: { startedAt: number };
  updatedAt?: number;
  createdAt?: number;
  status?: string;
  tags?: Record<string, string>;
};

const WEEK = 7 * 86400_000;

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

/**
 * A bot's conversations as its group lists them, the secretary's chats' rules for every bot (the person, 2026-12-11:
 * bots and the secretary are one thing, 「一样的代码，一样的结果」): every conversation not closed — its ×, ⌘W or
 * 关闭这条对话 (tag botClosed) takes it out —, one nothing was said in yet only while it has a pane (+ uses it first,
 * it isn't a conversation yet); running first, then the most recently active (when its turn started, not its last
 * output); quiet for a week and not on screen: `older`, folded under 更早 (still there). `key`: the bot's key.
 */
export function useBotChats(key: string) {
  const mine = useSessions((s) => s.tags?.bot === key) as Sess[];
  const panes = useStore((st) => {
    const ids: string[] = [];
    for (const s of mine) if (locateSession(st.layout, s.id)) ids.push(s.id);
    return ids.sort().join(" ");
  });
  return useMemo(() => {
    const onScreen = (id: string) => panes.split(" ").includes(id);
    const at = (s: Sess) => s.turn?.startedAt ?? s.updatedAt ?? s.createdAt ?? 0;
    const listed = mine
      .filter((s) => !s.tags?.botClosed && (s.lastSeq || s.title || onScreen(s.id)))
      .sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || at(b) - at(a));
    const recent = listed.filter((s) => Date.now() - at(s) < WEEK || onScreen(s.id) || s.status === "running" || s.status === "waiting");
    const older = listed.filter((s) => !recent.includes(s));
    return { listed, recent, older, working: listed.some((s) => s.status === "running") };
  }, [mine, panes]);
}

/**
 * + on a bot: an empty conversation with it — one already open and nothing said in comes back — shown (`show`, a
 * panel's own way to bring a conversation up; default Code's) with the cursor in its message box, and its id. The
 * person pressed + to say something: an empty one already on screen came back with the box not active, so + seemed to
 * do nothing (2026-12-11). A function bot without an `open` function has none: the caller asks for a line instead.
 */
export async function openBotChat(key: string, show: (id: string) => void = (id) => showInCodeView(id)): Promise<string | undefined> {
  const r = await api.openBot(key);
  const id = r.result?.session;
  if (id) {
    show(id);
    focusComposerOf(id);
  }
  return id;
}

// The message box of a conversation's pane, once it is drawn (a pane shown just now mounts a frame or a few later)
function focusComposerOf(session: string, tries = 30) {
  const pane = locateSession(get().layout, session)?.pane.id;
  const box = pane ? document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(pane)}"]`) : null;
  if (box) {
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  } else if (tries > 0) requestAnimationFrame(() => focusComposerOf(session, tries - 1));
}

/**
 * A bot's conversations as rows (useBotChats): Code's rows, with the bot's 更换 agent / 关闭这条对话 in their menus,
 * the quiet ones folded under 更早. The rows of a bot's group, and the secretary's chats under its row in the
 * Superagent panel. `row`: what a panel adds to a row (its `where` badge, `untitled`, `current`).
 */
export function BotChats({ bot, row }: { bot: string; row?: (session: string) => Partial<CodeRowProps> }) {
  const { recent, older } = useBotChats(bot);
  const [olderOpen, setOlderOpen] = useState(() => localStorage.getItem(foldKey(bot) + ".older") === "1");
  const fold = () => {
    localStorage.setItem(foldKey(bot) + ".older", olderOpen ? "0" : "1");
    setOlderOpen(!olderOpen);
  };
  const one = (id: string) => <CodeRow key={id} session={id} menu={() => [...botChatMenu(id), ...codeSessionMenu(id)]} {...row?.(id)} />;
  return (
    <>
      {recent.map((s) => one(s.id))}
      {older.length > 0 && (
        <>
          <div
            role="button"
            onClick={fold}
            className="flex h-6 cursor-default items-center gap-1 pl-1.5 text-[11px] text-muted-foreground select-none hover:text-foreground"
          >
            <ChevronRight className={cn("size-3 transition-transform", olderOpen && "rotate-90")} />
            {t("bots.group.older", { n: older.length })}
          </div>
          {olderOpen && older.map((s) => one(s.id))}
        </>
      )}
    </>
  );
}

/**
 * A panel's bots, each a group of its conversations (see above). `panel`: the panel's key (default/content).
 * `exclude`: bots the panel draws itself (the Superagent's secretary heads its list with its own row).
 */
export function BotGroups({ panel, exclude, className }: { panel: string; exclude?: string[]; className?: string }) {
  const bots = useBots(panel).filter((b) => !exclude?.includes(b.key));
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
  const [open, setOpen] = useState(() => localStorage.getItem(foldKey(bot.key)) !== "0");
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { listed, working } = useBotChats(bot.key);

  const fold = () => {
    localStorage.setItem(foldKey(bot.key), open ? "0" : "1");
    setOpen(!open);
  };
  const plus = async () => {
    if (!bot.prompt && !bot.open) return setAsking((a) => !a);
    setBusy(true);
    try {
      await openBotChat(bot.key);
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
          title={open ? t("bots.group.fold") : t("bots.group.unfold", { n: listed.length })}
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
          title={bot.prompt || bot.open ? t("bots.group.new") : t("bots.group.hand")}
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
          <BotChats bot={bot.key} />
          {!listed.length && <p className="py-1 pl-1.5 text-[11px] text-muted-foreground">{t("bots.group.none")}</p>}
        </div>
      )}
    </>
  );
}

// A bot's conversation's own items, in its row's menu and its pane's ⋯ (Gerdr's, before the panel's): which agent
// carries it on, and closing it. The secretary's chats have the same two (更换 agent..., 关闭这条聊天).
const switching = new Set<string>();
function botChatMenu(session: string): CodeMenuItem[] {
  const st = get();
  const s = st.sessions[session];
  if (!s?.tags?.bot || s.tags.botClosed) return [];
  const agents = st.agents.filter((a) => a.available && a.id !== s.agent);
  const out: CodeMenuItem[] = [];
  if (agents.length)
    out.push({
      id: "bot-agent",
      label: t("bots.chat.switch"),
      icon: <Bot />,
      disabled: switching.has(session),
      children: agents.map((a) => ({
        id: `bot-agent-${a.id}`,
        label: t("bots.chat.switchTo", { name: a.name }),
        icon: <AgentIcon agent={a.id} />,
        onSelect: () => {
          if (switching.has(session)) return;
          switching.add(session);
          api
            .switchBotChat(session, a.id)
            .then((r) => showInCodeView(r.session, session))
            .catch((e) => toast.error(e.message))
            .finally(() => switching.delete(session));
        },
      })),
    });
  out.push({
    id: "bot-close",
    label: t("bots.chat.close"),
    icon: <X />,
    // On screen: closed as its × would (the pane goes, hosted.ts closes it for the bot); else just for the bot
    onSelect: () => {
      const at = locateSession(get().layout, session);
      if (at) hostedClose(at.pane.id, true);
      else void api.closeBotChat(session).catch((e) => toast.error(e.message));
    },
  });
  return out;
}
setGerdrCodeMenu(({ session }) => (session ? botChatMenu(session) : []));
