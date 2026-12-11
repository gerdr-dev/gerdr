import { Bot, ChevronRight, Loader2, Plus, Settings, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, type BotIntake } from "@/lib/api";
import { t } from "@/lib/i18n";
import { locateSession } from "@/lib/layout";
import { hostedClose } from "@/lib/actions/hosted";
import { openPanelView } from "@/lib/actions/panelViews";
import { focusedSession, get, set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CodeRow, type CodeRowProps, codeSessionMenu, showInCodeView } from "./CodeView";
import { AgentIcon } from "@/components/AgentIcon";
import { setGerdrCodeMenu, setGerdrPaneTag, type CodeMenuItem, type CodePaneTag } from "@/lib/codeMenu";
import { useSession, useSessions } from "./sessions";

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
      setGerdrPaneTag(botPaneTag); // the names are in: draw the tags again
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

/** One bot by key, from the same fetch (undefined until it's in). */
function useBot(key: string) {
  const [list, setList] = useState(cache);
  useEffect(() => {
    listeners.add(setList);
    if (!cache) load();
    return () => void listeners.delete(setList);
  }, []);
  return useMemo(() => (list ?? []).find((b) => b.key === key), [list, key]);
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
      .filter((s) => !s.tags?.botClosed && !s.tags?.botMain && (s.lastSeq || s.title || onScreen(s.id)))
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
    <div className={className}>
      {bots.map((b) => (
        <BotGroup key={b.key} bot={b.key} />
      ))}
    </div>
  );
}

function foldKey(key: string) {
  return "gerdr.botGroup." + key;
}

/** What a panel that draws a bot's row itself (the Superagent's secretary) puts on it; see BotGroup. */
export type BotGroupProps = {
  /** The bot's key (<panel key>:<intake id>). */
  bot: string;
  /** Its name on the row; default the bot's. */
  name?: ReactNode;
  /** Before the name, instead of the bot icon (a ⌘ number while ⌘ is held). */
  lead?: ReactNode;
  /** After the name, where the main conversation's status dot is otherwise (the secretary's 等你 N). */
  badge?: ReactNode;
  /** The row's tooltip; default the bot's description. */
  title?: string;
  /** How the panel brings a conversation up; default Code's. */
  show?: (session: string) => void;
  /** How this panel opens its own settings, for a bot whose gear goes there (intake `settings: "panel"`); default the
   * panel's page. Whether there is a gear and where it goes is the bot's (Intake.settings), not the panel's. */
  onSettings?: () => void;
  /** What each conversation row adds (BotChats `row`). */
  row?: (session: string) => Partial<CodeRowProps>;
  /** Folded or not, remembered by the panel; default remembered here per bot. */
  open?: boolean;
  onFold?: () => void;
};

/**
 * One bot's row and its conversations under it, the same for every bot (the person, 2026-12-11: the secretary is a
 * bot, 「一样的代码，一样的结果」). The row: the bot's name, the arrow folding its conversations, a gear to its settings,
 * a + for a new conversation (BotChats, openBotChat). A bot with a main conversation (Intake.main: the secretary's,
 * where outside messages come in) opens it from a click on the row, which shows its status; one without folds.
 */
export function BotGroup(props: BotGroupProps) {
  const { bot: key } = props;
  const bot = useBot(key);
  const show = props.show ?? ((id: string) => showInCodeView(id));
  const [ownOpen, setOwnOpen] = useState(() => localStorage.getItem(foldKey(key)) !== "0");
  const open = props.open ?? ownOpen;
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { listed, working } = useBotChats(key);
  const mainId = useSessions((s) => s.tags?.bot === key && !!s.tags?.botMain)[0]?.id;
  const main = useSession(mainId);
  const current = useStore((st) => !!mainId && focusedSession(st.layout) === mainId);

  const fold = () => {
    if (props.onFold) return props.onFold();
    localStorage.setItem(foldKey(key), open ? "0" : "1");
    setOwnOpen(!open);
  };
  const plus = async () => {
    if (bot && !bot.prompt && !bot.open) return setAsking((a) => !a);
    setBusy(true);
    try {
      await openBotChat(key, show);
      if (!open) fold();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const talk = async () => {
    if (!bot?.main) return fold();
    try {
      show(mainId ?? (await api.mainBotChat(key)).session);
    } catch (e: any) {
      toast.error(e.message);
    }
  };
  const hand = async () => {
    const s = text.trim();
    if (!s) return;
    setBusy(true);
    try {
      const r = await api.sendBot(key, s);
      setText("");
      setAsking(false);
      if (r.result?.summary) toast.success(r.result.summary);
      if (r.result?.session) show(r.result.session);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  // The gear is the bot's choice (Intake.settings, the person, 2026-12-11): its panel's settings, its own in Settings →
  // Bots, or none
  const settings =
    bot?.settings === "panel"
      ? (props.onSettings ?? (() => openPanelView({ key: bot.panel })))
      : bot?.settings === "bot"
        ? () => set({ dialog: { kind: "settings", tab: "bots", bot: key } })
        : null;
  const status = main?.status;

  return (
    <>
      <div
        role="button"
        title={props.title ?? (bot?.main ? t("bots.group.openMain") : bot?.description)}
        onClick={() => void talk()}
        // The same size and look as a panel's group titles (Superagent's 待办 / 进行中): a bot is a group of
        // conversations, and a taller, brighter row stood out between them (the person, 2026-12-12)
        className={cn(
          "group relative flex h-7 cursor-default items-center gap-2 rounded-md pr-1 pl-1.5 text-[11px] font-medium text-muted-foreground select-none hover:bg-accent/60 hover:text-foreground max-md:h-9",
          current && "bg-accent text-foreground",
        )}
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center max-md:size-4">{props.lead ?? <Bot className="size-3.5 max-md:size-4" />}</span>
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate">{props.name ?? bot?.name ?? key}</span>
          <button
            className="flex shrink-0 items-center justify-center rounded-sm hover:text-foreground"
            title={open ? t("bots.group.fold") : t("bots.group.unfold", { n: listed.length })}
            onClick={(e) => (e.stopPropagation(), fold())}
          >
            <ChevronRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
          </button>
        </span>
        <span className="flex-1" />
        {!open && working && <span className="size-2 shrink-0 animate-pulse rounded-full bg-ok" />}
        {props.badge ||
          (status && status !== "idle" && (
            <span className={cn("size-2 shrink-0 rounded-full", status === "running" ? "bg-ok" : status === "error" ? "bg-bad" : "bg-warn")} />
          ))}
        {settings && (
          <button
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("bots.group.settings")}
            onClick={(e) => (e.stopPropagation(), settings())}
          >
            <Settings className="size-3.5" />
          </button>
        )}
        <button
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          title={!bot || bot.prompt || bot.open ? t("bots.group.new") : t("bots.group.hand")}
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
        // Not indented: a group's rows sit flush under its title, as a panel's task groups do
        <div>
          <BotChats bot={key} row={props.row} />
          {!listed.length && !bot?.main && <p className="py-1 pl-[26px] text-[12px] text-muted-foreground">{t("bots.group.none")}</p>}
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
  // Not its main conversation: that one is the bot's row, never closed (its panel says which agent runs it)
  if (!s?.tags?.bot || s.tags.botClosed || s.tags.botMain) return [];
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

/**
 * After the title of a bot's conversation: the bot's name. The secretary's chats had a 聊天 tag drawn by the
 * Superagent panel and other bots' had nothing (the person, 2026-12-12: "既然都是 bot，为什么两处不一样"), so it is
 * Gerdr's, for every bot. Not on a main conversation: its title is the bot's name already.
 */
function botPaneTag({ session }: { session?: string }): CodePaneTag | null {
  const tags = session ? get().sessions[session]?.tags : undefined;
  if (!tags?.bot || tags.botMain) return null;
  if (!cache) {
    load();
    return null;
  }
  const bot = cache.find((b) => b.key === tags.bot);
  if (!bot) return null;
  return { label: bot.name, icon: <Bot />, title: t("bots.tag.title", { name: bot.name }) };
}
setGerdrPaneTag(botPaneTag);
