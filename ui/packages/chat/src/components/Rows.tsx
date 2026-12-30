import { ChevronDown, Wrench } from "lucide-react";
import { memo, type ReactNode } from "react";
import { StatusLine } from "./StatusLine";
import type { GMessage, GPart, ToolPart } from "../transcript";
import { cn } from "../utils";
import { t, type MessageKey } from "../i18n";
import { childTools, MessageView, partVisible, renderPart } from "./MessageView";

// 对话是虚拟列表（ChatList.tsx），只渲染屏幕附近的行。长对话卡的是两样：DOM 太多、每次更新都要重排一长串 markdown。
//
// 「一行」不是一条消息，是消息里的一块：用户的一句话一行；助手一轮回复里的每段文字、每个工具调用、每张卡片各一行。
// 一轮回复常常就有几百个工具调用 —— 按消息切的话，最长的那一轮照样整个渲染，虚拟化等于没做。
// 子 agent 的工具调用挂在父调用里面（父调用那一行负责画它们），不单独成行。

export type Row =
  // prev / next：前后紧挨着也是用户消息（连发几句、中途插话）—— 气泡叠成一摞，相邻的角收小
  // near: right after a live call's line (see voice below): closer, the call reads as one exchange
  | { key: string; kind: "user"; msg: GMessage; first: true; prev?: boolean; next?: boolean; near?: boolean }
  // peek：收着的组底下露出来的最新那一块，值是组的 key（见 buildRows）
  | {
      key: string;
      kind: "part";
      part: GPart;
      i: number;
      msgId: string;
      kids?: ToolPart[];
      first: boolean;
      streaming: boolean;
      live: boolean;
      tight?: boolean;
      peek?: string;
      /** The latest finished turn's metadata line (data-turnStat): the host may mark it (prompt-cache age, ChatHost.turnStat) */
      latest?: boolean;
      /** On a turn's metadata line: what the turn said, as its stretches of text (ChatHost.messageActions); absent when it said nothing */
      turnBlocks?: () => string[];
      /** The MessageInfo id of the finished turn this part belongs to (its text is marked with it: data-message) */
      turnId?: string;
      /**
       * A live call's line (data-voice): the rows around it. prev / next: the same speaker's line right above / below
       * (bubbles stack, the touching corners smaller); after: any call line or message right above (a small gap
       * instead of a new turn's).
       */
      voice?: { prev: boolean; next: boolean; after: boolean };
      /** The turn was cut off here and nothing came after it: the line gets a "continue" button (resumable) */
      resume?: boolean;
    }
  /** idle: a blank stand-in of the same height, held under a user message nothing has answered yet (see buildRows) */
  | { key: string; kind: "working"; empty: boolean; first: boolean; idle?: boolean }
  | { key: string; kind: "group"; first: boolean; open: boolean; summary: string; failed: number; busy: boolean; tight?: boolean };

/**
 * A turn's text as the stretches between its tool calls and thinking, in order: what it said along the way, then (the
 * last one) its answer. Text parts with nothing but bookkeeping between them (a step boundary, a status line) are one
 * stretch.
 */
/**
 * A turn that stopped before it was done and can simply be picked up again: interrupted (Esc, a restart), cut off at
 * its token / request limit, or ended by an error. A refusal isn't: saying "continue" to it only asks again.
 */
function resumable(p: GPart): boolean {
  if (p.type === "data-turnEnd") return p.data.stopReason !== "refusal" && !p.data.continued;
  return p.type === "data-notice" && !!p.data.resumable && !p.data.continued;
}

function textBlocks(parts: GPart[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(cur.join("\n\n"));
    cur = [];
  };
  for (const p of parts) {
    if (p.type === "text") {
      if (p.text.trim()) cur.push(p.text.trim());
    } else if (p.type === "reasoning" || p.type === "dynamic-tool" || p.type.startsWith("tool-") || p.type === "data-shell") flush();
  }
  flush();
  return out;
}

// Consecutive tool calls / thinking fold into one group (like Claude Desktop): a turn often has dozens of commands
// and reads hiding the actual reply. File edits stay out when expandEdits is on (so their diffs show expanded) and
// fold in when expandEdits is off; subagents stay out (they carry "View conversation"); thinking stays out when shown.
function foldable(p: GPart, kids: ToolPart[] | undefined, showThinking: boolean, expandEdits: boolean, own?: (p: ToolPart) => boolean): boolean {
  if (p.type === "reasoning") return !showThinking;
  // 已经答完的审批（拒绝 / 作废；批准的根本不成行）也收进组里；还在等人点的不折，要让人看见
  if (p.type === "data-permission") return !!(p.data.answer || p.data.cancelled);
  // 后台任务跑完的那一行：和工具调用一个样子，也收进组里
  // 子 agent 的那一行有「查看对话」按钮，不折；唤醒了 agent 的那一行说的是下面这段话怎么来的，也不折
  if (p.type === "data-task") return !(p.data.task.type === "local_agent" || p.data.task.subagent || p.data.woke);
  if (p.type !== "dynamic-tool" || kids?.length) return false;
  const tp = p as ToolPart;
  if (tp.toolMetadata?.hasSub) return false; // a subagent's card: it has 查看对话
  // One the host draws itself (ChatHost.renderTool: a card for the user) stays out of groups: folded, nobody sees it
  if (own?.(tp)) return false;
  // 有操作按钮的不折，折起来就点不到了：被 auto 分类器拦下的有「允许并重试」，子 agent（Task / Agent，kind=think）有「查看对话」。
  // （「转到后台」只在正在跑时出现，那时它是组里最底下那一块，收着也露在外面）
  if (tp.state === "output-error" && tp.toolMetadata?.autoDenied?.length) return false;
  if (tp.toolMetadata?.kind === "think") return false;
  if (!expandEdits) return true;
  const c = tp.toolMetadata?.content ?? [];
  return !c.some((x: any) => x.type === "diff" || x._meta?.gerdr?.unifiedDiff || x.content?._meta?.gerdr?.unifiedDiff);
}

// A background command's "finished" row right under the tool call that started it says nothing new: that row already shows the
// task's elapsed time (ToolCall looks the task up by toolCallId), and side by side they read as the same line twice (user report).
// Keep it when something sits in between (it marks when the command finished), when it failed (the tool row doesn't turn red for
// that), when it woke the agent (it explains the text below), and for subagents (it carries "查看对话").
function redundantTaskDone(p: GPart, prev: GPart | undefined): boolean {
  if (p.type !== "data-task" || prev?.type !== "dynamic-tool") return false;
  const { task: t, woke } = p.data;
  if (woke || t.status !== "completed" || t.type === "local_agent" || t.subagent) return false;
  return !!t.toolCallId && (prev as ToolPart).toolCallId === t.toolCallId;
}

// 要人看见的几种（照截图里用户报的）：还在跑的（包括转到后台、这一轮已经答完还没跑完的）、答过的审批（批准的不成行，剩下的就是拒了）。
// They still count in the group (its key and summary don't change with them); folded, they show under the header,
// back in place when it opens. Of the tool calls only the latest such one shows (see buildRows): one line at most.
// 被 auto 分类器拦下的权限错误本来就不折（见 foldable），这里不用管
function pinned(p: GPart, busy: boolean, liveTasks: Set<string>, young: (p: GPart) => boolean): boolean {
  if (p.type === "data-permission") return !p.data.cancelled;
  if (p.type !== "dynamic-tool") return false;
  const tp = p as ToolPart;
  return (busy && (tp.state === "input-streaming" || tp.state === "input-available") && !young(p)) || liveTasks.has(tp.toolCallId);
}

// 收着的组底下露出来的工具调用，跑满这么久才露。一秒内就跑完的命令一露一收，组底下那一行一闪一闪（用户报的：
// 一条后台命令一直在跑、旁边一条普通命令 1 秒内跑完，那一行就冒出来又没了，下面的内容跟着上下跳）
const PEEK_DELAY = 1000;
// 第一次见到这个工具调用的时间（本机时钟）。不用 startedAt：那是服务端日志的时间，手机 / 远程连过来时两边钟对不上
const seenAt = new Map<string, number>();

/** 跑得快、还不该露的工具调用：跑完了看用了多久，还在跑看见到它多久了。wake 记下最早什么时候有一个要「长大」，到点重排 */
function youngTest(now: number, out: { wake?: number }) {
  return (p: GPart): boolean => {
    if (p.type !== "dynamic-tool") return false;
    const tp = p as ToolPart;
    const m = tp.toolMetadata;
    if (m?.startedAt && m.endedAt) return m.endedAt - m.startedAt < PEEK_DELAY;
    let t = seenAt.get(tp.toolCallId);
    if (t === undefined) seenAt.set(tp.toolCallId, (t = now));
    if (now - t >= PEEK_DELAY) return false;
    out.wake = Math.min(out.wake ?? Infinity, t + PEEK_DELAY);
    return true;
  };
}

/** The working row's key: it is always the last row, and at most one exists */
const WORKING_KEY = "working";

const KIND_TEXT: Record<string, MessageKey> = {
  execute: "group.ran",
  read: "group.read",
  edit: "group.edited",
  search: "group.searched",
  fetch: "group.fetched",
};

/** 「跑了 5 条命令、读了 2 个文件，思考 3 次」 */
function summarize(parts: GPart[]): { summary: string; failed: number } {
  const n: Record<string, number> = {};
  let think = 0,
    failed = 0,
    denied = 0,
    tasks = 0;
  for (const p of parts) {
    if (p.type === "reasoning") {
      think++;
      continue;
    }
    if (p.type === "data-permission") {
      denied++;
      continue;
    }
    if (p.type === "data-task") {
      tasks++;
      continue;
    }
    const tp = p as ToolPart;
    const k = KIND_TEXT[tp.toolMetadata?.kind ?? ""] ? tp.toolMetadata!.kind : "other";
    n[k] = (n[k] ?? 0) + 1;
    if (tp.state === "output-error") failed++;
  }
  const bits = Object.keys(KIND_TEXT)
    .filter((k) => n[k])
    .map((k) => t(KIND_TEXT[k], { n: n[k] }));
  if (n.other) bits.push(t("group.tools", { n: n.other }));
  let summary = bits.join(t("list.sep"));
  const more = (s: string) => (summary += (summary ? t("group.sep") : "") + s);
  if (think) more(t("group.thought", { n: think }));
  if (tasks) more(t("task.count", { n: tasks }));
  if (denied) more(t("group.denied", { n: denied }));
  return { summary, failed };
}

/**
 * 把整份对话拍平成行。live：最后一条（不算排在底下的插话）助手消息（还在跑的那一轮里的东西：流式、「工作中…」、快捷回复可点）。
 * openGroups：展开了的工具组（key 是组头那一行的 key）。展开时组里每一块还是单独一行 —— 一组几百个调用也照样虚拟化。
 * liveTasks：还在跑的后台任务对应的 toolCallId（这一轮答完了它还在跑，工具调用本身早就有结果了，光看 part 看不出来）。
 * now / out：跑得快的工具调用先不露（见 PEEK_DELAY）；out.wake 是下次该重排的时间，到点拿新的 now 再排一遍。
 */
export function buildRows(
  msgs: GMessage[],
  running: boolean,
  openGroups: Record<string, boolean> = {},
  liveTasks: Set<string> = new Set(),
  now = Date.now(),
  out: { wake?: number } = {},
  showThinking = true,
  ownTool?: (p: ToolPart) => boolean,
  expandEdits = true,
  // The turn is running or ended a moment ago (ChatView): the latest text still counts as arriving, so text that
  // came in the same batch as the turn's end fades in too
  justStopped = false,
): Row[] {
  const rows: Row[] = [];
  const young = youngTest(now, out);
  const lastIdx = msgs.length - 1;
  // 排着队的插话、发送中的、运行中跑的 `!` 命令、等这段文字写完的通话挂在最底下（见 Transcript.queued / sending / parked / held），
  // 还在跑的那条是它们前面那条
  let liveIdx = lastIdx;
  while (
    liveIdx >= 0 &&
    (msgs[liveIdx].metadata?.queued || msgs[liveIdx].metadata?.sending || msgs[liveIdx].metadata?.parked || msgs[liveIdx].metadata?.heldUnder)
  )
    liveIdx--;
  // The latest turn's metadata line: the last data-turnStat of the last message that has one, unless a message the
  // person sent comes after it: the next turn has started from it then (add-ons decorating "the turn the next message
  // continues from", like a prompt cache running out, must let go as soon as it's sent, not when that turn ends).
  // Queued / parked ones haven't gone to the agent yet, so they don't count.
  let latestStat = "";
  for (let mi = msgs.length - 1; mi >= 0 && !latestStat; mi--) {
    const m = msgs[mi];
    if (m.role === "user" && !m.metadata?.queued && !m.metadata?.parked) break;
    for (let i = m.parts.length - 1; i >= 0; i--) {
      if (m.parts[i].type === "data-turnStat") {
        latestStat = `${m.id}:${i}`;
        break;
      }
    }
  }
  msgs.forEach((m, mi) => {
    if (m.role === "user") {
      // Nothing said, only `!` output went along (an empty send after a command, see Composer.shellReady): the command
      // block above already shows what was sent, so the message gets no row (an empty one still takes the row's spacing)
      if (!m.parts.some((p) => (p.type === "text" && p.text) || p.type === "file")) return;
      const last = rows[rows.length - 1];
      // Its line about what was on screen sits between the two bubbles: they don't stack
      const prev = last?.kind === "user" && !m.metadata?.screen;
      if (prev) rows[rows.length - 1] = { ...last, next: true };
      rows.push({ key: m.id, kind: "user", msg: m, first: true, prev });
      return;
    }
    const live = mi === liveIdx;
    const children = childTools(m);
    const lastPart = m.parts.length - 1;
    const parts: Extract<Row, { kind: "part" }>[] = [];
    // Where the current turn's text starts: one assistant message can hold several turns, each ending in a data-turnStat
    let turnFrom = 0;
    // Each part's turn, by the index of the data-turnStat that ends it (a turn still running has none yet)
    const turnOf: (string | undefined)[] = [];
    let end: string | undefined;
    for (let i = m.parts.length - 1; i >= 0; i--) {
      if (m.parts[i].type === "data-turnStat") end = `${m.id}:${i}`;
      turnOf[i] = end;
    }
    m.parts.forEach((p, i) => {
      let turnBlocks: (() => string[]) | undefined;
      if (p.type === "data-turnStat") {
        // Worked out only when asked (a button press): rows are rebuilt on every streamed chunk
        const turn = m.parts.slice(turnFrom, i);
        if (turn.some((x) => x.type === "text" && x.text.trim())) turnBlocks = () => textBlocks(turn);
        turnFrom = i + 1;
      }
      if (!partVisible(p, children)) return;
      if (redundantTaskDone(p, parts[parts.length - 1]?.part)) return;
      const tp = p.type === "dynamic-tool" ? (p as ToolPart) : undefined;
      parts.push({
        // A `!` card keys on its command: run mid-turn it moves from the bottom into the turn when the turn ends, and
        // must not remount there (it would lose its open / closed state)
        // A call line keys on its turn (it updates in place as it is said)
        key: p.type === "data-shell" ? `shell:${p.data.id}` : p.type === "data-voice" ? `voice:${p.data.turn}` : `${m.id}:${tp ? tp.toolCallId : i}`,
        kind: "part",
        part: p,
        i,
        msgId: m.id,
        kids: tp ? children.get(tp.toolCallId) : undefined,
        first: false,
        streaming: live && (running || justStopped) && i === lastPart,
        live,
        latest: p.type === "data-turnStat" && `${m.id}:${i}` === latestStat,
        turnBlocks,
        turnId: turnOf[i],
      });
    });
    // Only the very last thing of the latest reply: an interrupt with anything after it (a background task's turn,
    // the user's next message) is history, and a stale button there would send "continue" to a turn long moved on
    const tail = parts[parts.length - 1];
    if (live && tail && resumable(tail.part)) parts[parts.length - 1] = { ...tail, resume: true };
    let first = true;
    const push = (r: Extract<Row, { kind: "part" }>) => {
      rows.push({ ...r, first });
      first = false;
    };
    for (let a = 0; a < parts.length;) {
      let b = a;
      while (b < parts.length && foldable(parts[b].part, parts[b].kids, showThinking, expandEdits, ownTool)) b++;
      if (b - a < 2) {
        push(parts[a]);
        a = Math.max(b, a + 1);
        continue;
      }
      const run = parts.slice(a, b);
      const key = `${run[0].key}:group`;
      const open = !!openGroups[key];
      // 还在跑、而且这组就在最底下：收着也把最新那一块露出来，看得到它正在干什么
      const busy = live && running && b === parts.length;
      rows.push({ key, kind: "group", first, open, busy, ...summarize(run.map((r) => r.part)) });
      first = false;
      if (open) run.forEach(push);
      else {
        // 露哪一块：最新的那块，跳过跑得快的（见 PEEK_DELAY）—— 跳过时接着露上一块，这一行一直在、高度不变，
        // 快命令一条接一条跑时也不换来换去。上一块是收不起来的（比如那条一直在跑的后台命令）就由它当这一块，不画两遍
        let peek = -1;
        if (busy) for (peek = run.length - 1; peek >= 0 && young(run[peek].part);) peek--;
        // At most one tool call shows under a folded group (user report: every call still running showed, a long
        // background command plus the latest one, two or three lines under one header). A running one wins over a
        // finished latest one: it is what is going on now. Answered permissions stay pinned, they aren't calls.
        const pinnedAt = run.map((r) => pinned(r.part, live && running, liveTasks, young));
        for (let j = run.length - 1; j >= 0; j--)
          if (pinnedAt[j] && run[j].part.type === "dynamic-tool") {
            peek = j;
            break;
          }
        run.forEach((r, j) => {
          // 露出来的最新这一块展开没展开跟着组记、不跟这条命令记：人展开它是想看「最新在干什么」，换了下一条命令也该展开着；
          // 也不写进那条命令自己的状态 —— 点开组看详情时各行照旧（用户要的）。key 加 :peek，和详情里同一条分开挂载
          if (j === peek) push({ ...r, key: `${r.key}:peek`, peek: key });
          // 收不起来的那几块（见 pinned）：展开状态和原位那一行共用，key 加 :pin 分开挂载
          else if (pinnedAt[j] && r.part.type !== "dynamic-tool") push({ ...r, key: `${r.key}:pin` });
        });
      }
      a = b;
    }
    // 在跑的这一轮：最底下一行状态（照 Claude Code：转圈 + 动词 + 用时 + token 数）
    if (live && running && liveIdx === lastIdx) rows.push({ key: WORKING_KEY, kind: "working", empty: first, first });
  });
  // The chat ends on a user message (a queued steer, or one just sent with no reply yet) while the turn runs: the status
  // line still goes at the very bottom. It used to hang only off the last assistant message, so a queued steer sorted
  // below it and the spinner / elapsed line vanished (user report).
  // Not running yet (just sent, waiting for the server to start the turn): hold the line's place with a blank row of the
  // same height. Otherwise the message lands at the bottom, then the status line shows up under it and pushes it up
  // again a moment later (user report: the chat jolts on every send).
  // One key for the working row wherever it hangs, so it never remounts: blank -> status line, a steer queueing up or
  // landing, the reply's first message arriving.
  const tail = msgs[lastIdx];
  if (tail?.role === "user" || (running && liveIdx !== lastIdx)) rows.push({ key: WORKING_KEY, kind: "working", empty: true, first: true, idle: !running });
  // 行距（照 Codex）：工具调用 / 思考这类一行小字，连着的几条挨紧（tight）；它和正文之间留开，像分段一样 ——
  // 原来一律挨着，正文和一串命令挤成一团
  const toolish = (r: Row) =>
    r.kind === "group" || (r.kind === "part" && ["dynamic-tool", "reasoning", "data-permission", "data-task", "data-wake", "data-shell"].includes(r.part.type));
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if ((r.kind === "part" || r.kind === "group") && !r.first) rows[i] = { ...r, tight: toolish(r) && toolish(rows[i - 1]) };
  }
  // A live call's lines read like a phone assistant's voice mode: the bubbles close together, a speaker's run stacked,
  // the request the call passes on (a folded message) in among them without a new turn's gap
  const said = (r?: Row) => (r?.kind === "part" && r.part.type === "data-voice" ? r.part.data.role : undefined);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const who = said(r);
    if (who) {
      const up = rows[i - 1];
      rows[i] = {
        ...(r as Extract<Row, { kind: "part" }>),
        voice: { prev: said(up) === who, next: said(rows[i + 1]) === who, after: !!said(up) || up?.kind === "user" },
      };
    } else if (r.kind === "user" && said(rows[i - 1])) rows[i] = { ...r, near: true };
  }
  return rows;
}

export type RowEnv = {
  sessionId: string;
  running: boolean;
  onRewind?: (m: GMessage) => void;
  /** Steers can be rewound on their own (claude: forks before the steer, like its own /rewind; native: cuts its log right before it). Codex can't: a steer joins the running turn and revert cuts whole turns. */
  steerRewind?: boolean;
  onWithdraw?: (messageId: string, now: boolean) => Promise<void> | void;
  onSendQueuedNow?: () => Promise<void> | void;
  /** Send now was asked for and is still working on it: every queued row shows "cutting in" instead of "queued" */
  cuttingIn?: boolean;
  onQuickReply: (s: string) => void;
  onToggleGroup?: (key: string) => void;
};

/** 一组折起来的工具调用 / 思考：一行汇总，点开逐行列出来（照 Astryx ChatToolCalls 的组头：扳手 + 数量 + 箭头）。 */
function GroupHeader({ row, onToggle }: { row: Extract<Row, { kind: "group" }>; onToggle?: (key: string) => void }) {
  return (
    <button
      className="-ml-1.5 flex w-[calc(100%+0.375rem)] min-w-0 items-center gap-2 rounded-md px-1.5 py-[3px] text-left text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      onClick={() => onToggle?.(row.key)}
    >
      {/* 在跑时底下露着最新那一块，它自己会转圈；组头再转就是一屏好几个 loading */}
      <Wrench className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{row.summary}</span>
      {row.failed > 0 && <span className="shrink-0 text-[11px]">{t("group.failed", { n: row.failed })}</span>}
      <ChevronDown className={cn("size-3.5 shrink-0 opacity-60 transition-transform", row.open && "rotate-180")} />
    </button>
  );
}

function Frame({ first, tight, stack, gap, children }: { first: boolean; tight?: boolean; stack?: boolean; gap?: string; children: ReactNode }) {
  // 消息之间的间距在一条消息的第一行上（first），同一条消息里各块之间 pt-4；
  // 工具调用 / 思考接着工具调用 / 思考时挨紧（tight，见 buildRows 最后那段）。
  // 宽 800 去掉两边 px-4 = 正文 768（照 Codex：一行字少一点读着不累）。轮与轮之间（first）留 32、轮里面各块挨着：层次靠间距拉开
  return <div className={cn("mx-auto w-full max-w-[800px] px-4", gap ?? (stack ? "pt-1" : first ? "pt-8" : tight ? "pt-0.5" : "pt-4"))}>{children}</div>;
}

const sameKids = (a?: ToolPart[], b?: ToolPart[]) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));

/**
 * 一行。行对象每次都重新生成，比较时只看里面的东西：没变的块（同一个 part 对象）不重渲染 ——
 * 流式输出时只有最后那一行在动。
 */
export const RowView = memo(
  function RowView({ row, env }: { row: Row; env: RowEnv }) {
    if (row.kind === "user") {
      return (
        <Frame first stack={row.prev} gap={row.near && !row.prev ? "pt-3" : undefined}>
          <MessageView
            msg={row.msg}
            sessionId={env.sessionId}
            live={false}
            running={env.running}
            onRewind={env.onRewind}
            steerRewind={env.steerRewind}
            onWithdraw={env.onWithdraw}
            onSendQueuedNow={env.onSendQueuedNow}
            cuttingIn={env.cuttingIn}
            onQuickReply={env.onQuickReply}
            stackPrev={row.prev}
            stackNext={row.next}
          />
        </Frame>
      );
    }
    if (row.kind === "group") {
      return (
        <Frame first={row.first} tight={row.tight}>
          <GroupHeader row={row} onToggle={env.onToggleGroup} />
        </Frame>
      );
    }
    if (row.kind === "working") {
      return <Frame first={row.first}>{row.idle ? <div aria-hidden className="h-5" /> : <StatusLine />}</Frame>;
    }
    const children = new Map<string, ToolPart[]>();
    if (row.kids && row.part.type === "dynamic-tool") children.set((row.part as ToolPart).toolCallId, row.kids);
    const v = row.voice;
    return (
      <Frame first={row.first} tight={row.tight} gap={v?.after ? (v.prev ? "pt-1" : "pt-3") : undefined}>
        <div className="flex w-full min-w-0 max-w-full flex-col text-[1em] text-foreground">
          {renderPart(row.part, row.i, {
            sessionId: env.sessionId,
            msgId: row.msgId,
            streaming: row.streaming,
            running: row.live && env.running,
            children,
            onQuickReply: env.onQuickReply,
            quickEnabled: row.live,
            keep: row.peek && `${env.sessionId}:peek:${row.peek}`,
            latest: row.latest,
            turnBlocks: row.turnBlocks,
            turnId: row.turnId,
            stackPrev: v?.prev,
            stackNext: v?.next,
            resume: row.resume,
          })}
        </div>
      </Frame>
    );
  },
  (a, b) => {
    if (a.env !== b.env) {
      // Only running and cuttingIn change in env. running affects user messages (can rewind) and the live turn;
      // cuttingIn turns queued rows into "cutting in" — left out, Send now's click showed nothing (user report).
      if (a.env.running !== b.env.running && (a.row.kind === "user" || (a.row.kind === "part" && a.row.live))) return false;
      if (a.env.cuttingIn !== b.env.cuttingIn && a.row.kind === "user") return false;
      if (a.env.sessionId !== b.env.sessionId) return false;
    }
    const x = a.row,
      y = b.row;
    if (x.kind !== y.kind || x.first !== y.first) return false;
    if (x.kind === "user" && y.kind === "user") return x.msg === y.msg && x.prev === y.prev && x.next === y.next && x.near === y.near;
    if (x.kind === "working" && y.kind === "working") return x.empty === y.empty && x.idle === y.idle;
    if (x.kind === "group" && y.kind === "group")
      return (
        x.open === y.open &&
        x.summary === y.summary &&
        x.failed === y.failed &&
        x.busy === y.busy &&
        x.tight === y.tight &&
        a.env.onToggleGroup === b.env.onToggleGroup
      );
    if (x.kind === "part" && y.kind === "part")
      return (
        x.part === y.part &&
        x.streaming === y.streaming &&
        x.live === y.live &&
        x.tight === y.tight &&
        x.peek === y.peek &&
        x.latest === y.latest &&
        x.resume === y.resume &&
        x.voice?.prev === y.voice?.prev &&
        x.voice?.next === y.voice?.next &&
        x.voice?.after === y.voice?.after &&
        sameKids(x.kids, y.kids)
      );
    return false;
  },
);
