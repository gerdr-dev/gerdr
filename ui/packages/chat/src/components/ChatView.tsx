import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLinger } from "./streamFade";
import { flushSync } from "react-dom";
import { ArrowDown, CornerDownRight } from "lucide-react";
import { Button } from "../ui/button";
import { cn } from "../utils";
import { buildRows, type Row, type RowEnv } from "./Rows";
import { toast } from "sonner";
import { hostFor, SessionHost, thinkingMode, useChatHost } from "../host";
import { t as tr } from "../i18n";
import { useKept } from "../kept";
import { Loader2 } from "lucide-react";
import { backgroundableTools, type GMessage, type GPart, type ToolPart } from "../transcript";
import type { ChatSession } from "../types";
import { Composer, type ComposerHandle } from "./Composer";
import { SessionContext } from "./sessionContext";
import { askKey } from "../askkeys";
import { dialogOver, isCoarse, onScreen } from "../device";
import { ChatList, type ListHandle } from "./ChatList";
import { FindBar } from "./FindBar";

/** sub：子 agent 的只读面板（值 = 它在主会话里那张卡片的 toolCallId）。没有输入框、不能回退。 */
// 顶上钉着的那句用户消息：一行，太长截掉；图片 / 文件写成 [图片] 这种占位
function PinnedPrompt({ msg, onClick }: { msg: GMessage; onClick: () => void }) {
  const text = msg.parts
    .map((p) => (p.type === "text" ? p.text : p.type === "file" ? (p.mediaType?.startsWith("image/") ? tr("chat.image") : tr("chat.file")) : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return (
    <div data-chat-pin className="pointer-events-none absolute inset-x-0 top-0 z-10 px-4">
      <button
        className="pointer-events-auto mx-auto flex w-full max-w-[800px] items-center gap-2 rounded-b-md border border-t-0 bg-background/95 px-3 py-1 text-left text-[13px] text-muted-foreground shadow-sm backdrop-blur hover:text-foreground"
        onClick={onClick}
        title={tr("chat.jumpTo")}
      >
        <CornerDownRight className="size-3.5 shrink-0" />
        <span className="truncate">{text || tr("chat.emptyMessage")}</span>
      </button>
    </div>
  );
}

// How far below the top a row jumped to (a host's card, a prompt, a find match) is put: the pinned prompt above is
// always up once the chat is scrolled off the top and covered the row's first line (a task's question card, user
// report 2026-11-16). About one line of the bar (36 left too big a gap, 2026-11-16).
const PIN_ROOM = 28;

// 每个 pane 的滚动位置（在不在底部、滚到哪）：列表被卸载再挂回来（tab 被挤出保留数、虚拟列表重建）时照它恢复。
const scrollMem = new Map<string, { top: number; bottom: boolean }>();

/**
 * One session's conversation: the message list and the composer. paneId tells composers apart (their drafts, scroll
 * positions); focused: this one takes the keyboard; active: false while hidden (a background tab), so scroll
 * positions aren't recorded then. sub: a sub-agent's read-only view (the toolCallId of its card): no composer, no rewind.
 * children: drawn over the conversation (e.g. a host's own empty state), inside the area that takes dropped files.
 */
export function ChatView({
  session,
  paneId,
  focused,
  sub,
  active = true,
  children,
  focus,
}: {
  session: ChatSession;
  paneId: string;
  focused: boolean;
  sub?: string;
  active?: boolean;
  children?: ReactNode;
  /**
   * Scroll to the first row whose part matches, and flash it: the host pointing the user at something in the
   * conversation (a card it drew). A new seq scrolls again.
   */
  focus?: { match: (part: GPart) => boolean; seq: number };
}) {
  const host = hostFor(session.id, useChatHost());
  // Read settings from the per-session host (forSession may override them per session / agent)
  const settings = host.settings ?? {};
  const t = host.useTranscript(session.id, sub);
  const subTask = sub ? session.tasks?.find((x) => x.toolCallId === sub) : undefined;
  const running = sub ? subTask?.status === "running" : t.running;
  // A sub view's status line times the subagent, not the main session's turn: that one is often over (the subagent
  // runs in the background), and with no turn the line fell back to "now" each second, stuck at 0s with a new verb
  // every tick. Its token count is the main turn's too, so it is left out.
  const subStarted = subTask?.startedAt;
  const ctxSession = useMemo(
    () => (sub ? { ...session, turn: subStarted ? { startedAt: subStarted, outputTokens: 0 } : undefined } : session),
    [session, sub, subStarted],
  );
  // The last stretch of a reply often reaches the page in the same batch as the end of the turn (seen on a phone: a
  // whole closing paragraph appeared at once, the turn already over), so the latest text still counts as arriving
  // for a moment after the turn ends, and fades in too
  const justStopped = useLinger(!!running, 1500);
  const loaded = t.loaded;
  const agentName = host.agentName?.(session.agent) ?? session.agent;
  const composer = useRef<ComposerHandle>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0); // dragenter / dragleave 进出子元素也会触发：数层数，出到最外面才算离开

  // 焦点切到这个 pane（或者前缀动作做完）时，把光标放回输入框。
  // 触屏上不做：聚焦输入框就弹软键盘，切个面板键盘就盖住半屏。手机上只有点了输入框本身才弹（和 Terminal 一样）。
  useEffect(() => {
    if (!focused || sub || isCoarse()) return;
    const f = () => {
      if (!dialogOver(scrollerEl.current)) composer.current?.focus();
    };
    f();
    window.addEventListener("gerdr:refocus", f);
    return () => window.removeEventListener("gerdr:refocus", f);
  }, [focused]);

  // Keys with the focus outside any text box: Ctrl+C, and answering a waiting question card. Typing is not taken to the
  // composer from there (the person had it removed, 2026-12-25): it stole Space from the page, buttons and players. The
  // caret goes back by clicking the box or the conversation's empty space (clickToType).
  useEffect(() => {
    if (!focused || sub) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
      if (dialogOver(scrollerEl.current)) return;
      // Ctrl+C 不管焦点在哪都算数（在对话区选着字、点过别处）：和输入框里按一样，清空 / 打断 / 连按两次退出。
      // mac 上复制是 ⌘C，不冲突；Windows / Linux 上 Ctrl+C 就是复制，选着字时让给复制
      const copying = !/Mac/.test(navigator.platform) && window.getSelection()?.isCollapsed === false;
      if (e.key === "c" && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !copying) {
        e.preventDefault();
        composer.current?.ctrlC();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // 有问题在等回答：↑↓ / 数字 / 回车先给提问卡（和输入框里一样，见 lib/askkeys）
      if (askKey(session.id, e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, sub, session.id]);

  // ⌘F (Ctrl+F off the mac) in the focused pane: find in this conversation (FindBar). Not Ctrl+F on the mac: that is
  // the cursor moving forward in the composer. A host that binds the key itself prevents the default first.
  const [find, setFind] = useState(0); // 0 closed, else goes up on every ⌘F (refocuses the open bar)
  useEffect(() => {
    if (!focused) return;
    const mac = /Mac/.test(navigator.platform);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.code !== "KeyF" || e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return;
      // A dialog over the chat takes the key, but not one the chat is in (a panel's drawer holding it, SessionChat):
      // that check used to skip every ⌘F there, and the browser's own find, blind to the virtual list, came up.
      // A chat hidden under another view of its drawer doesn't answer.
      const me = scrollerEl.current;
      if (me && !onScreen(me)) return;
      if (dialogOver(me)) return;
      e.preventDefault();
      setFind((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused]);
  const closeFind = () => {
    setFind(0);
    if (!sub && !isCoarse()) composer.current?.focus();
  };

  // 点对话区任何地方（不是在选字、也不是点按钮 / 链接这些）：光标回到输入框，直接打字（用户点名的）
  // 触屏不做：手指点对话区多半是想滚动 / 看内容，一点就弹键盘很烦。
  const clickToType = (e: React.MouseEvent) => {
    if (sub || e.button !== 0 || isCoarse()) return;
    const t = e.target as HTMLElement;
    if (
      t.closest(
        "button,a,input,textarea,select,summary,label,video,audio,[role=button],[role=menuitem],[role=checkbox],[role=radio],[contenteditable=true],[data-keep-focus]",
      )
    )
      return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // 在选字（拖选、双击选词）—— 抢走焦点会让人复制不了
    composer.current?.focus();
  };

  // 回退：确认在消息旁边的小气泡里做（RewindButton），这里只管真的去回退。
  // 原话总是放回输入框：想原样重发直接点发送，想改就改，不要了清掉 —— 所以不再单独留一个「改这句重发」
  const doRewind = async (msg: GMessage) => {
    try {
      const r = await host.rewind!(session.id, msg.metadata!.messageId!);
      composer.current?.setContent(r.content ?? []);
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    }
  };

  const msgs = t.all;
  // The chat ends on a finished `!` command (nothing said since): the Composer may send its output on its own
  const shellDone = useMemo(() => {
    const last = msgs[msgs.length - 1];
    const p = last?.role === "assistant" ? last.parts[last.parts.length - 1] : undefined;
    return p?.type === "data-shell" && !(p as any).data.running && !(p as any).data.replayed;
  }, [msgs]);
  const virtualList = !!settings.virtualList;
  const showThinking = thinkingMode(settings.showThinking) !== "collapsed";
  const expandEdits = settings.expandEdits !== false;
  const [openGroups, setOpenGroups] = useKept<Record<string, boolean>>(`groups:${session.id}:${sub ?? ""}`, {});
  // 还在跑的后台任务：拼成串当依赖，任务进度一直在推，不能每推一次就重排整份对话
  const liveTaskIds = (session.tasks ?? [])
    .filter((t) => t.status === "running" && t.toolCallId)
    .map((t) => t.toolCallId)
    .join(" ");
  // 跑得快的工具调用先不露（Rows 的 PEEK_DELAY）：buildRows 告诉我们什么时候有一条跑满了，到点 tick 一下重排
  const [tick, setTick] = useState(0);
  const [rows, wake] = useMemo(() => {
    const out: { wake?: number } = {};
    // Tools the host renders its own way don't fold into "ran N commands" groups (they're cards meant to be seen)
    const own = host.renderTool ? (p: ToolPart) => host.renderTool!(p, { sessionId: session.id, running: false }) !== undefined : undefined;
    return [
      buildRows(msgs, running, openGroups, new Set(liveTaskIds.split(" ").filter(Boolean)), Date.now(), out, showThinking, own, expandEdits, justStopped),
      out.wake,
    ] as const;
  }, [msgs, running, openGroups, liveTaskIds, tick, showThinking, expandEdits, host, justStopped]);
  // The host's focus: scroll there once the rows have it, then flash the row (data-chat-key) for a moment.
  // A long chat opens with only its latest part loaded (older parts come in on scrolling up), so the card asked for may
  // not be in the rows yet: a panel's "waiting to send" line pointing at a reply card from an hour ago did nothing until
  // the user scrolled up far enough to load it (user report). Then load older parts until it shows up, heading for the
  // top meanwhile so the tap moves something at once (and the "loading" line there shows), and jump once it's in.
  const focusDone = useRef(0); // the focus seq handled (found, or not in the whole history)
  const focusSeeking = useRef(0); // the focus seq already heading for the top
  const focusFlash = useRef(0);
  useEffect(() => {
    if (!focus || focusDone.current === focus.seq || !t.loaded) return;
    const i = rows.findIndex((r) => r.kind === "part" && focus.match(r.part));
    if (i < 0) {
      if (t.older === "loading") return; // runs again when that part is in
      if (t.older !== "more" || !t.loadOlder) return void (focusDone.current = focus.seq);
      if (focusSeeking.current !== focus.seq && rows.length) {
        focusSeeking.current = focus.seq;
        list.current?.scrollToIndex({ index: 0, align: "start", behavior: "smooth" });
      }
      t.loadOlder();
      return;
    }
    focusDone.current = focus.seq;
    list.current?.scrollToIndex({ index: i, align: "start", behavior: "smooth", offset: PIN_ROOM });
    const key = rows[i].key;
    // Not cleared when this runs again: that is only more rows of a reply streaming in, and the flash is still due
    clearTimeout(focusFlash.current);
    focusFlash.current = window.setTimeout(() => {
      const row = scrollerEl.current?.querySelector<HTMLElement>(`[data-chat-key="${CSS.escape(key)}"]`);
      if (!row) return;
      // A tint over the card itself that breathes twice. Not a ring around the row: the row is as wide as the chat, so
      // its ring drew a stray line beside a narrower card (half of it under the pinned header). Not a shake: the card
      // couldn't be read while it moved, just when the person looks for it. Not the card's coloured bar: only some
      // cards have one. And box-shadow, never transform: the list places each row by its transform (translateY)
      const on = "inset 0 0 0 100vmax color-mix(in oklab, var(--color-brand) 16%, transparent)";
      const off = "inset 0 0 0 100vmax transparent";
      flashTarget(row).animate([{ boxShadow: off }, { boxShadow: on }, { boxShadow: off }, { boxShadow: on }, { boxShadow: off }], {
        duration: 1400,
        easing: "ease-in-out",
      });
    }, 350);
  }, [focus?.seq, rows, t.loaded, t.older]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(focusFlash.current), []);
  useEffect(() => {
    if (wake === undefined) return;
    const t = setTimeout(() => setTick((x) => x + 1), Math.max(0, wake - Date.now()));
    return () => clearTimeout(t);
  }, [wake]);
  // Older messages put in front (loadOlder): firstIdx goes down by as many rows, so a row keeps its data-item-index.
  const older = t.older;
  const olderRef = useRef(t);
  olderRef.current = t;
  // 前面多了几行：拿原来的前几行去新的里找，位置差就是。不只认第一行 —— 接缝那儿的行可能变了（折叠组并进了新来的工具调用）
  const firstIdx = useRef(1_000_000);
  const prevRows = useRef<Row[]>([]);
  if (rows !== prevRows.current) {
    const prev = prevRows.current;
    if (prev.length && rows.length > prev.length && prev[0].key !== rows[0].key) {
      const at = new Map(rows.map((r, i) => [r.key, i]));
      for (let j = 0; j < Math.min(prev.length, 50); j++) {
        const i = at.get(prev[j].key);
        if (i === undefined) continue;
        if (i > j) {
          firstIdx.current -= i - j;
        }
        break;
      }
    }
    prevRows.current = rows;
  }
  // 离顶不到一屏 / 内容还不满一屏：接着拉更早的
  const nearTop = (el: HTMLElement) => {
    if (olderRef.current.older === "more" && el.scrollTop < Math.max(400, el.clientHeight)) olderRef.current.loadOlder?.();
  };
  const list = useRef<ListHandle>(null);
  const scrollKey = `${paneId}:${session.id}:${sub ?? ""}`;
  const saved = scrollMem.get(scrollKey);
  const [atBottom, setAtBottom] = useState(saved ? saved.bottom : true);
  const bottomRef = useRef(saved ? saved.bottom : true);
  // Last row seen while at the bottom: once the list has grown past it while scrolled up, the jump-to-bottom button turns
  // brand-colored so new output isn't missed. Keyed by row (not count) so loading older history on top doesn't light it.
  // The working row has one key throughout (Rows.WORKING_KEY): look at the row above it.
  const lastRow = rows[rows.length - 1];
  const lastKey = (lastRow?.kind === "working" ? rows[rows.length - 2] : lastRow)?.key;
  const seenKey = useRef(lastKey);
  if (atBottom) seenKey.current = lastKey;
  const unread = !atBottom && lastKey !== seenKey.current;
  // tab 藏起来再显示：滚动位置自己恢复。WebKit（mac App 的 WKWebView）里 visibility:hidden 的滚动容器会被清零
  // （Chrome 不会）——实测切走一下再回来就在最顶上。所以只在显示着的时候记位置（藏着期间那次清零不记），显示时照记的恢复。
  const tabActive = active;
  const activeRef = useRef(tabActive);
  activeRef.current = tabActive;
  useEffect(() => {
    if (!tabActive) return;
    const restore = () => {
      const m = scrollMem.get(scrollKey);
      const el = scrollerEl.current;
      if (!m || m.bottom) list.current?.scrollToIndex({ index: "LAST", align: "end" });
      else if (el && Math.abs(el.scrollTop - m.top) > 2) el.scrollTop = m.top;
    };
    restore();
    const t1 = requestAnimationFrame(restore);
    const t2 = setTimeout(restore, 120);
    return () => {
      cancelAnimationFrame(t1);
      clearTimeout(t2);
    };
  }, [tabActive]);
  const scrollerEl = useRef<HTMLElement | null>(null);
  // Pin "which prompt this reply answers" at the top (as Claude Code does): the nearest user message above the top row
  // of the screen, click to jump back to it. If the top row is a prompt, the one before it is pinned, so the bar is
  // always there. Also pinned at the bottom: a long reply scrolls the prompt away while the user sits at the bottom
  // reading output (user report). The list is virtual, so the top row is found from the DOM's data-index.
  const [pinned, setPinned] = useState<number | null>(null);
  const pinRaf = useRef(0);
  const pinnedRef = useRef<number | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Commit with flushSync: a plain setState from a rAF / ResizeObserver callback renders after the frame is painted,
  // so on opening a chat the list showed up one or two frames before the pinned prompt (measured: 40-80ms, user report).
  const pinNow = () => {
    const el = scrollerEl.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    let topIdx = -1;
    for (const it of el.querySelectorAll<HTMLElement>("[data-index]")) {
      if (it.getBoundingClientRect().bottom > top + 1) {
        topIdx = Number(it.dataset.index);
        break;
      }
    }
    const rs = rowsRef.current;
    // The nearest user message strictly above the top row. When the top row is a user message itself (it is on
    // screen), pin the one before it instead: the bar stays up as a way back to the previous prompt rather than
    // vanishing whenever a prompt scrolls into view.
    let u = -1;
    for (let i = Math.min(topIdx - 1, rs.length - 1); i >= 0; i--)
      if (rs[i].kind === "user") {
        u = i;
        break;
      }
    // The list is hidden for its first frames, until it has placed the initial scroll position; pinning then would
    // show the prompt over an empty pane ahead of the rows.
    const lst = el.querySelector<HTMLElement>("[data-chat-list]");
    const hidden = !!lst && getComputedStyle(lst).visibility === "hidden";
    const p = !hidden && u >= 0 ? u : null;
    if (p === pinnedRef.current) return;
    pinnedRef.current = p;
    flushSync(() => setPinned(p));
  };
  const updatePinned = () => {
    cancelAnimationFrame(pinRaf.current);
    pinRaf.current = requestAnimationFrame(pinNow);
  };
  useEffect(() => () => cancelAnimationFrame(pinRaf.current), []);
  // 人刚点了展开（工具调用、折叠组、思考）：这一小会儿内容变高不追到底，点的那一行留在原地，展开的东西往下长。
  // 不然贴着底时一展开就被推到最底下，刚点的那行顶出屏幕（用户报的）。收起变矮不受影响，照样贴底。
  const holdUntil = useRef(0);
  const hold = () => (holdUntil.current = performance.now() + 500);
  const holding = () => performance.now() < holdUntil.current;
  // Send now (a queued row's button, Ctrl/⌘+↵ in an empty composer): get the queued interjections read now by moving
  // the running command / subagent to the background, as Claude Code's own "now" does. They wait for the next gap and
  // that makes one: all of them go in, in the order sent (Claude Code checked by hand; native drains its whole queue).
  // The person asked for "now", so the edge cases are ours, not a toast. Nothing to move aside (it is writing or
  // thinking): keep watching, the next command it starts is moved. A command Claude Code won't move yet (measured:
  // refused for its first ~9s): tried again. Until the queue is read, the turn ends or 2 minutes pass; meanwhile the
  // queued rows say "cutting in" (every click shows at once). One loop per session, however often it's clicked.
  // False: nothing queued that this helps (held slash commands wait for the turn's end whatever happens).
  const nowLoop = useRef(false);
  const [cuttingIn, setCuttingIn] = useState(false);
  const sendQueuedNow = async (): Promise<boolean> => {
    const pending = () => latest.current.msgs.some((m) => m.metadata?.queued && !m.metadata.held);
    if (!pending()) return false;
    if (nowLoop.current) return true;
    nowLoop.current = true;
    setCuttingIn(true);
    try {
      const deadline = Date.now() + 120_000;
      let moved = false;
      while (latest.current.running && pending() && Date.now() < deadline) {
        const s = latest.current.session;
        const base = s.base ?? s.agent;
        const tools: ToolPart[] =
          !moved && host.backgroundTool && ["claude", "native"].includes(base) ? backgroundableTools(latest.current.msgs, s.tasks ?? []) : [];
        if (tools.length) moved = (await Promise.all(tools.map((p) => host.backgroundTool!(s.id, p.toolCallId).catch(() => false)))).some(Boolean);
        // Moved: only waiting for the gap it makes to read the queue, so the rows stay "cutting in" until it does
        await new Promise((r) => setTimeout(r, moved ? 300 : 1500));
      }
    } finally {
      nowLoop.current = false;
      setCuttingIn(false);
    }
    return true;
  };
  const scrollToEnd = () => list.current?.scrollToIndex({ index: "LAST", align: "end", behavior: "smooth" });
  // 行是 memo 的，回调要稳定（不然每次都重渲染），但又要拿到最新的 —— 放在 ref 里转一手
  const latest = useRef({ doRewind, sessionId: session.id, session, running, openGroups, setOpenGroups, msgs, sendQueuedNow });
  latest.current = { doRewind, sessionId: session.id, session, running, openGroups, setOpenGroups, msgs, sendQueuedNow };
  // The Composer is memo'd and these are its callbacks: stable, reading the latest through refs. Fresh closures on
  // every render made it (and its option menus) re-render on each streamed chunk, a third of a phone's JS meanwhile.
  const composerHistory = useCallback(() => olderRef.current.all, []);
  const onEmptyEnter = useCallback((mod: boolean) => {
    if (!mod || !latest.current.running) return scrollToEnd();
    void latest.current.sendQueuedNow().then((done) => done || scrollToEnd());
  }, []);
  const queuedAhead = useCallback(
    () => (latest.current.msgs.some((m) => m.metadata?.queued && !m.metadata.held) ? () => void latest.current.sendQueuedNow() : undefined),
    [],
  );
  // Agents that rewind to a steer on its own (they advertise steering.rewind); codex can't, its revert cuts whole turns.
  const steerRewind = ["claude", "native"].includes(session.base ?? session.agent);
  const env = useMemo<RowEnv>(
    () => ({
      sessionId: session.id,
      running,
      onRewind: sub || !host.rewind ? undefined : (m) => latest.current.doRewind(m),
      steerRewind,
      onWithdraw:
        sub || !host.withdraw
          ? undefined
          : async (id, now) => {
              const c = await host.withdraw!(session.id, id, now);
              if (c?.length) composer.current?.putBack(c);
            },
      onSendQueuedNow: sub
        ? undefined
        : // Not awaited: it may keep retrying in the background, and the row's buttons (withdraw) stay usable meanwhile
          () => void latest.current.sendQueuedNow(),
      cuttingIn,
      onQuickReply: (s) => {
        // The clicked button goes away with the reply (Continue, a quick reply), leaving focus on the page: the composer
        // wasn't active and Esc, which only the composer handles, did nothing on the turn just started (user report)
        if (!sub && !isCoarse()) composer.current?.focus();
        host.send(latest.current.sessionId, [{ type: "text", text: s }]).catch((e) => toast.error(e.message));
      },
      onToggleGroup: (key) => {
        const { openGroups: g, setOpenGroups: set } = latest.current;
        hold();
        set({ ...g, [key]: !g[key] });
      },
    }),
    [session.id, running, sub, steerRewind, host, cuttingIn],
  );
  return (
    <SessionHost sessionId={session.id}>
      <SessionContext.Provider value={ctxSession}>
        <div
          data-gerdr-chat=""
          className="relative flex h-full min-h-0 flex-col"
          onMouseUp={clickToType}
          onClickCapture={(e) => (e.target as HTMLElement).closest("[aria-expanded]") && hold()}
          // 文件拖到对话里任何地方都收（不只输入框）：附到输入框里。不接的话浏览器会把文件当页面打开
          onDragEnter={(e) => {
            if (sub || !e.dataTransfer.types.includes("Files")) return;
            dragDepth.current++;
            setDragging(true);
          }}
          onDragOver={(e) => {
            if (!sub && e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDragLeave={() => {
            if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false);
          }}
          onDrop={(e) => {
            dragDepth.current = 0;
            setDragging(false);
            if (sub || !e.dataTransfer.files.length) return;
            e.preventDefault();
            // A dropped folder arrives as an empty File whose bytes can't be read: it only works by its local path
            // (host.localPath). Without one, say so here instead of letting an upload fail with "Failed to fetch".
            // Entries can only be read during the drop event, so this can't wait for addFiles.
            const files: File[] = [];
            for (const it of Array.from(e.dataTransfer.items)) {
              if (it.kind !== "file") continue;
              const f = it.getAsFile();
              if (!f) continue;
              if (it.webkitGetAsEntry?.()?.isDirectory && !host.localPath?.(f)) toast.error(tr("composer.noFolder", { name: f.name }));
              else files.push(f);
            }
            if (!files.length) return;
            composer.current?.addFiles(files);
            composer.current?.focus();
          }}
        >
          {children}
          {dragging && (
            <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-brand/60 bg-background/80 text-sm text-foreground">
              {tr("composer.dropFiles")}
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            {!loaded && <div className="py-10 text-center text-[13px] text-muted-foreground">{tr("chat.loading")}</div>}
            {loaded && msgs.length === 0 && sub && <div className="py-16 text-center text-[13px] text-muted-foreground">{tr("chat.subagentEmpty")}</div>}
            {loaded && msgs.length === 0 && !sub && (
              <div className="py-16 text-center text-[13px] text-muted-foreground">
                <div className="mb-1 text-foreground">{agentName}</div>
                <div className="px-4 font-mono text-[12px] [overflow-wrap:anywhere]">{session.cwd}</div>
              </div>
            )}
            {loaded && msgs.length > 0 && (
              <ChatList
                ref={list}
                rows={rows}
                env={env}
                older={older}
                firstIdx={firstIdx.current}
                memKey={scrollKey}
                all={!virtualList}
                readFromTop={!!settings.readFromTop}
                coverTop={() => {
                  // The bar's bottom edge below the scroller's top; it is up whenever a reply is being followed
                  const s = scrollerEl.current;
                  const pin = s?.parentElement?.querySelector<HTMLElement>("[data-chat-pin] > button");
                  if (!s || !pin) return PIN_ROOM;
                  return Math.max(0, pin.getBoundingClientRect().bottom - s.getBoundingClientRect().top);
                }}
                startTop={saved && !saved.bottom ? saved.top : undefined}
                holding={holding}
                scrollerRef={(el) => (scrollerEl.current = el)}
                onScroll={(el) => {
                  if (!activeRef.current) return; // 藏着期间的滚动（WebKit 清零）不算
                  scrollMem.set(scrollKey, { top: el.scrollTop, bottom: bottomRef.current });
                  updatePinned();
                  nearTop(el);
                }}
                onAtBottom={(b) =>
                  // Can come from a layout pass while React renders: set state after
                  queueMicrotask(() => {
                    if (b === bottomRef.current) return;
                    bottomRef.current = b;
                    setAtBottom(b);
                  })
                }
                onLayout={() => {
                  updatePinned();
                  const el = scrollerEl.current;
                  // Not a screenful yet (nothing to scroll, so no onScroll): keep loading older
                  if (el && activeRef.current && el.scrollHeight <= el.clientHeight + 50) nearTop(el);
                }}
              />
            )}
            {/* The conversation fades out towards the composer instead of being cut off at a line, so the composer
                reads as floating over it. Drawn over the list, not a mask on it: a mask makes the scroller a
                compositing layer of its own. Only as tall as the list's own room under its last row */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-background to-transparent" />
            {pinned !== null && rows[pinned]?.kind === "user" && (
              <PinnedPrompt
                msg={(rows[pinned] as Extract<Row, { kind: "user" }>).msg}
                onClick={() => {
                  list.current?.scrollToIndex({ index: pinned, align: "start", behavior: "smooth", offset: PIN_ROOM });
                }}
              />
            )}
            {find > 0 && <FindBar rows={rows} list={list} scroller={scrollerEl} seq={find} older={older} loadOlder={t.loadOlder} onClose={closeFind} />}
            {!atBottom && msgs.length > 0 && (
              <Button
                size="icon"
                variant="outline"
                className={cn(
                  "absolute bottom-4 left-1/2 size-8 -translate-x-1/2 rounded-full shadow-md",
                  // dark: variants too, or the outline variant's dark:border-input wins in the dark theme.
                  unread && "border-brand text-brand hover:text-brand dark:border-brand",
                )}
                onClick={() => list.current?.scrollToIndex({ index: "LAST", align: "end", behavior: "smooth" })}
                title={unread ? tr("chat.toBottomNew") : tr("chat.toBottom")}
              >
                <ArrowDown className="size-4" />
              </Button>
            )}
          </div>
          {sub ? (
            <div className="flex items-center justify-center gap-2 border-t px-3 py-2 text-[12px] text-muted-foreground">
              {running && <Loader2 className="size-3.5 animate-spin" />}
              {tr("chat.subagentReadOnly")}
              {subTask && !running ? ` · ${subTask.status === "completed" ? tr("chat.subagentDone") : tr("chat.subagentEnded")}` : ""}
            </div>
          ) : (
            <div className="mx-auto w-full max-w-[800px]">
              <Composer
                ref={composer}
                session={session}
                paneId={paneId}
                active={active}
                running={t.running}
                history={composerHistory}
                shellDone={shellDone}
                onEmptyEnter={onEmptyEnter}
                queuedAhead={queuedAhead}
              />
            </div>
          )}
        </div>
      </SessionContext.Provider>
    </SessionHost>
  );
}

/** The card in a row to flash: the first box inside it drawn with rounded corners or a border that is most of the
 *  row's height (not a chip or inline code in it); the row's content when there's none (plain text). */
function flashTarget(row: HTMLElement) {
  const h = row.getBoundingClientRect().height;
  for (const el of row.querySelectorAll<HTMLElement>("*")) {
    const cs = getComputedStyle(el);
    if (!(parseFloat(cs.borderTopLeftRadius) > 0 || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0)) continue;
    if (el.getBoundingClientRect().height >= h * 0.6) return el;
  }
  return (row.firstElementChild as HTMLElement | null) ?? row;
}
