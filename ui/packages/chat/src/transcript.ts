// 把服务端的会话日志（HubEvent[]）归并成 AI SDK 的 UIMessage[]，界面拿它用 AI Elements 画。
//
// 增量的：apply() 一条条吃事件，只换掉被改到的那条消息（新对象），没动的消息保持同一个引用
// —— 流式输出时只有最后一条消息在重渲染。reset 时整份重来。
import type { DynamicToolUIPart, UIMessage } from "ai";
import { hostFor } from "./host";
import { t } from "./i18n";
import type { AgentTask, AskRequest, ContentBlock, HubEvent, PermissionRequest, Wake } from "./types";

export type PlanEntry = { content: string; status: "pending" | "in_progress" | "completed"; priority?: string };

export type GMeta = {
  messageId?: string;
  steer?: boolean;
  /** 插话还在 agent 的队列里排着、没被读进这一轮（claude 要等手上这个工具调用结束才读） */
  queued?: boolean;
  /** The steer was sent to cut in right away: while queued it shows "Cutting in…" and no "Send now" (see MessageView) */
  now?: boolean;
  /** A slash command the hub holds until the turn ends (backend hub/deferred.go): no "Send now" either */
  held?: boolean;
  /** 刚点了发送、服务端还没记进日志（见 Transcript.sending）：气泡下面写「发送中…」 */
  sending?: boolean;
  /** A `!` command card run while the turn was going, parked at the bottom until the turn ends (see Transcript.parked) */
  parked?: boolean;
  from?: string; // 别的会话发来的：发送方会话 id
  /**
   * The sender's one-line summary (the user event's fold): the message is drawn as that line and opens to
   * the whole of it. Code that sends an agent its inputs (a panel's routing, a check) says what can fold; the chat
   * doesn't guess from length or sender: a long message from code can be the very thing to read.
   */
  fold?: string;
  /** A steer drawn where it was sent, not queued at the bottom (the user event's inPlace) */
  inPlace?: boolean;
  /** Waiting under the stretch of text the agent is writing, to land when it ends (see Transcript.held) */
  heldUnder?: boolean;
  /** What the user had on screen, sent along with it (the gerdr-screen block's summary): a small line on the bubble */
  screen?: string;
  ts: number;
  content?: ContentBlock[];
};

export type GData = {
  plan: { entries: PlanEntry[] };
  permission: { reqId: string; request: PermissionRequest; answer?: string; cancelled?: boolean };
  ask: {
    reqId: string;
    request: AskRequest;
    answers?: Record<string, string[]>;
    cancelled?: boolean;
    reason?: "skipped" | "replied";
    /** Withdrawn because the turn was interrupted, and the user hasn't said anything since: still answerable, the answer
     * goes out as a new message (lateAnswerText). Cleared by the next user message. */
    late?: boolean;
  };
  /** level：info / warn / error / clear / auto / retry（「N 秒后重试」，done = 重试成功后收起了） */
  /** resumable: the turn was cut off here (an interrupt), so the latest one gets a "continue" button */
  notice: { level: string; text: string; done?: boolean; until?: number; resumable?: boolean; continued?: boolean; continues?: boolean };
  /** woke: the agent started a turn by itself right after this task ended (turn_start auto); keeps the row out of tool-call groups */
  /** command: the command of the tool call that started it, so the card can tell whether its description is that command (monospace) or prose */
  task: { task: AgentTask; woke?: boolean; command?: string };
  /** An auto turn woken by a task that has no "finished" row right above it: a Monitor's new output, or a task that ended earlier */
  wake: { wake: Wake };
  turnStat: { ms: number; tokens: number; ts?: number };
  /** continued: the Continue button was used on it (the line says so, instead of a second notice under it) */
  turnEnd: { stopReason: string; error?: string; continued?: boolean };
  quickReplies: { questions: { question: string; options: string[] }[] };
  /** 输入框里的 `!命令`（gerdr 自己跑的，hub/shell.go）。end：stopped = 人点了停止，lost = gerdr 重启时还在跑；replayed = 从 agent 记录重放出来的 */
  /** path：完整输出的文件（日志只记开头 256KB，太长时 agent 拿到的也是它，见 hub/shell.go） */
  /** startedAt / endedAt: the shell / shell_done events' times (unix ms), for the elapsed time on the card; none when replayed */
  shell: {
    id: string;
    command: string;
    output: string;
    running: boolean;
    exit?: number;
    end?: string;
    error?: string;
    replayed?: boolean;
    path?: string;
    startedAt?: number;
    endedAt?: number;
  };
  /**
   * One line of a live voice call (hub/voice.go): a bubble, the person's on the right, the voice assistant's on the left.
   * turn: the line's id (a later event with it replaces the text); replayed = parsed back from the agent's transcript;
   * partial = still being said, the text so far.
   */
  voice: { turn: string; role: "user" | "assistant"; text: string; call?: string; replayed?: boolean; partial?: boolean };
};

export type GMessage = UIMessage<GMeta, GData>;
export type GPart = GMessage["parts"][number];

export type ToolContent =
  | { type: "content"; content: { type: string; text?: string; data?: string; mimeType?: string }; _meta?: any }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export type ToolMeta = {
  kind: string;
  locations?: { path: string; line?: number }[];
  content?: ToolContent[];
  rawOutput?: unknown;
  parent?: string;
  status: string;
  /** 开始 / 结束的时间（unix ms，日志事件的 ts）：工具行尾巴上的耗时 */
  startedAt?: number;
  endedAt?: number;
  /** 被 auto 模式的分类器拦了：加上这些权限规则就能放行（claude 适配器给的，界面画「允许并重试」） */
  autoDenied?: string[];
  /** A context compaction's sizes (acpx.CompactKey): how full the context was before it, what it shrank to. */
  compact?: { preTokens?: number; postTokens?: number; contextWindow?: number };
  /** It's a subagent's card: it made tool calls of its own (kept out of the main conversation, transcript subTool). */
  hasSub?: boolean;
};

export type ToolPart = DynamicToolUIPart & { toolMetadata?: ToolMeta & Record<string, any> };

type Loc = { msg: number; part: number };

/*
 * agent 注入的那几种「块」：以 user 角色记着，但不是人说的话，原样显示就是一大坨标签占一个气泡
 * （最常见的是后台任务跑完的 `<task-notification><task-id>…</task-id>…`，人要看的只有「哪个任务跑完了」）。
 * 规则照 herdr-web 的 internal/transcript/claude.go（machineBlock）：那边扫过全机的转录，这类就这几种。
 * 判据是标签名白名单，不能写成「以 < 开头就算」—— 人话里真的有 `<https://…>` 这种写法。
 */
const NOTE_WRAP = /^\s*<task-notification>([\s\S]*?)<\/task-notification>/;
const CMD_OUT = /^\s*<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/;
const BASH_IN = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/;
const BASH_OUT = /^\s*<bash-(?:stdout|stderr)>/;
const ANY_TAG = /<\/?[a-zA-Z][\w-]*(?:\s+[^>]*)?>/g;
// 点「允许并重试」时 gerdr 替人发的那句（allowRetryText）：画成系统小字，不当人话 —— 写死一句中文在气泡里，换个界面语言就不对了
const ALLOWED = /^\s*<gerdr-allowed>([\s\S]*?)<\/gerdr-allowed>/;
// 以前发的是这句中文，旧对话里留着的也一样画
const ALLOWED_OLD = /^\s*我已经允许了刚才被拦下的操作，请重试。\s*$/;
// claude 写进去的打断记号（`[Request interrupted by user]` / `…for tool use]`），也不是人打的
const INTERRUPT = /^\s*\[Request interrupted by user[^\]]*\]\s*$/;
// What the Continue button sends after an interrupt (continueText): drawn as a notice line, not as the user's bubble
const CONTINUE = /^\s*<gerdr-continue>[\s\S]*?<\/gerdr-continue>\s*$/;
// A late answer to a question withdrawn by an interrupt (lateAnswerText): drawn on that question's card, not as a bubble
const LATE_ANSWER = /^\s*<gerdr-answer req="([^"]*)">([\s\S]*?)<\/gerdr-answer>\s*$/;
// Skill files changed since the last message (hub/skillnote.go): rides in front of a message, "- <name>: <path>" lines
const SKILLS_CHANGED = /^<gerdr-skills-changed>\n[^\n]*\n([\s\S]*?)<\/gerdr-skills-changed>\s*$/;
export const isSkillsChanged = (text: string) => SKILLS_CHANGED.test(text);
// What the user had on screen in a panel (gerdr's core/screen.ts): rides in front of a message, its summary drawn as a
// small line right on top of that message's bubble (GMeta.screen); the rest is for the agent
const SCREEN = /^<gerdr-screen summary="([^"]*)">/;
export const isScreenContext = (text: string) => SCREEN.test(text);
/** The summary of the screen block among a message's blocks. */
const screenOf = (content?: ContentBlock[]) => {
  for (const c of content ?? []) {
    const m = c.type === "text" ? SCREEN.exec(c.text) : null;
    if (m) return m[1] || undefined;
  }
};
// A note code left for the next message (hub/note.go, ctx.sessions.note): rides in front of it, drawn as a notice line
// with its fold; the rest is for the agent
const NOTE = /^<gerdr-note fold="([^"]*)">/;
export const isNote = (text: string) => NOTE.test(text);
/** Blocks Gerdr puts in front of a message that the chat draws as a line above it, not as something said. */
const isRidingNotice = (text: string) => isSkillsChanged(text) || isScreenContext(text) || isNote(text);
const unescape = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39|#34);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#34": '"' })[e as string]!);

/** 多行压成一行、剥掉 ANSI（这些都只占一行小字，长了也读不了）；太长截断。 */
function squash(s: string, max = 300) {
  const t = s
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
  return t.length > max ? t.slice(0, max) + "…" : t;
}

/**
 * 认出注入的块：notice = 画成一行系统小字（level 决定颜色），text = 还是人的气泡、只换个写法。
 * 不是这几种就返回 undefined，照常当人话。
 */
export function machineBlock(text: string): { notice?: { level: string; text: string; resumable?: boolean; continues?: boolean }; text?: string } | undefined {
  let m = NOTE_WRAP.exec(text);
  if (m) {
    const body = m[1];
    // 形状变了也别退回显示标签：没有 summary 就把标签抹掉当散文读
    const gist = /<summary>([\s\S]*?)<\/summary>/.exec(body)?.[1].trim() || body.replace(ANY_TAG, " ");
    const status = /<status>([^<]*)<\/status>/.exec(body)?.[1].trim();
    const ok = !status || status === "completed";
    return {
      notice: {
        level: ok ? "info" : "warn",
        text: ok ? t("notice.taskDone", { gist: squash(gist) }) : t("notice.taskEnded", { status: status!, gist: squash(gist) }),
      },
    };
  }
  if ((m = CMD_OUT.exec(text))) return { notice: { level: "info", text: squash(m[1]) } };
  // 人在 claude 里敲的 `!命令`：这是人的动作，照旧是气泡，写成 `! 命令`（和 TUI 里一样）
  if ((m = BASH_IN.exec(text))) return { text: "! " + squash(m[1]) };
  if (BASH_OUT.test(text)) return { notice: { level: "info", text: squash(text.replace(ANY_TAG, " ")) } };
  if (CONTINUE.test(text)) return { notice: { level: "info", text: t("notice.continued"), continues: true } };
  if (INTERRUPT.test(text)) return { notice: { level: "info", text: t("notice.interrupted"), resumable: true } };
  if ((m = SKILLS_CHANGED.exec(text))) {
    const names = m[1].split("\n").flatMap((l) => {
      if (!l.startsWith("- ")) return [];
      const i = l.indexOf(": ");
      return [i > 2 ? l.slice(2, i) : l.slice(2)];
    });
    return { notice: { level: "info", text: t("notice.skillsChanged", { files: names.join(t("list.sep")) }) } };
  }
  if ((m = SCREEN.exec(text))) return { notice: { level: "info", text: t("notice.screen", { summary: m[1] }) } };
  if ((m = NOTE.exec(text))) return { notice: { level: "info", text: unescape(m[1]) } };
  if (ALLOWED_OLD.test(text)) return { notice: { level: "info", text: t("notice.allowedRetry") } };
  if ((m = ALLOWED.exec(text))) {
    const rules = m[1].split("\n").flatMap((l) => (l.startsWith("- ") ? [l.slice(2).trim()] : []));
    return { notice: { level: "info", text: rules.length ? t("notice.allowedRetryRules", { rules: rules.join(t("list.sep")) }) : t("notice.allowedRetry") } };
  }
  return undefined;
}

/**
 * What answering a question after its turn was interrupted sends (the agent got "withdrawn" back then, so this is a
 * new message). English for the agent; the tag lets the chat put the answers back on the card (LATE_ANSWER).
 * One "A: " line per question, in order: that's what the card reads back.
 */
export function lateAnswerText(reqId: string, qs: { question: string }[], answers: string[][]) {
  return [
    `<gerdr-answer req="${reqId}">`,
    "The user has now answered the question(s) you asked before the turn was interrupted. Continue with that answer.",
    ...qs.flatMap((q, i) => ["Q: " + squash(q.question, 2000), "A: " + squash(answers[i]?.join(", ") || "(empty)", 2000)]),
    "</gerdr-answer>",
  ].join("\n");
}

/**
 * What the Continue button after a cut-off turn sends: in English for the agent (it still answers in the conversation's
 * language), wrapped so the UI draws it as a notice (machineBlock). Says where to pick up, since a bare "continue"
 * sometimes made the agent start the task over.
 */
export function continueText() {
  return [
    "<gerdr-continue>",
    "Your previous turn was cut off before it finished. Continue from where you stopped; don't redo what is already done.",
    "</gerdr-continue>",
  ].join("\n");
}

/**
 * 「允许并重试」发给 agent 的话：给 agent 看的用英文（它照样按对话的语言回），包一层标签让界面认出来画成系统提示（machineBlock）。
 * 规则一行一条「- 」开头，界面从这里取出来显示。
 */
export function allowRetryText(rules: string[]) {
  return [
    "<gerdr-allowed>",
    "The user has allowed the operation that was just blocked, by adding these permission rules:",
    ...rules.map((r) => "- " + r),
    "Please retry it.",
    "</gerdr-allowed>",
  ].join("\n");
}

/*
 * `!命令` 跟着下一条消息带给 agent 的那段（hub/shell.go 的 shellContext）：一条命令一块文字，排在人说的话前面。
 * 日志里有 shell 事件画卡片，这几块不再画成人说的话；从 agent 记录重放时没有 shell 事件，就靠解析它画回卡片。
 * 和 Claude Code 自己 `!` 留下的记录（输入、输出各一条消息，machineBlock 管）不同：这里输入输出在同一块里。
 */
const SHELL_CTX = /^<bash-input>([\s\S]*?)<\/bash-input>\n<bash-stdout>([\s\S]*?)<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>\s*$/;

export const isShellContext = (text: string) => SHELL_CTX.test(text);
/**
 * A text block that is only "[Image #n]": the composer puts one in front of each inline image it sends, so the agent
 * knows which image the "[Image #n]" in the message means (Composer). Not drawn: the image is.
 */
export const isImageLabel = (text: string) => /^\[Image #\d+\]$/.test(text);

/*
 * The earlier conversation handed to a new agent (hub/handoff.go): rides in front of the first message after another
 * agent took the conversation over. The history it carries is on screen already (copied above the handoff notice), so
 * the block isn't drawn; replayed from the agent's own transcript (after a reload) it becomes a one-line notice.
 */
const HANDOFF = /^<gerdr-handoff from="([^"]*)">/;
export const isHandoffContext = (text: string) => HANDOFF.test(text);

/*
 * Gerdr's context for an external ACP agent (hub/context.go): rides in front of the first message of its session in
 * place of a system prompt (ACP has none). Instructions for the agent, never drawn, also when replayed.
 */
const isGerdrContext = (text: string) => text.startsWith("<gerdr-context>");
/** Text without the context block, for an agent that replays a message as one text (the block and what was said). */
const dropGerdrContext = (text: string) => {
  const end = "</gerdr-context>";
  const i = isGerdrContext(text) ? text.indexOf(end) : -1;
  return i < 0 ? text : text.slice(i + end.length).replace(/^\s+/, "");
};

/*
 * A live call's lines carried to the agent with the next message (hub/voice.go pendingVoiceLocked): the voice_turn
 * events already drew them as bubbles, so the block isn't drawn; replayed from the agent's transcript (no voice_turn
 * events then) it becomes the bubbles again. "User: " / "Voice: " lines after a header line.
 */
const VOICE_CTX = /^<gerdr-voice>\n[^\n]*\n([\s\S]*?)<\/gerdr-voice>\s*$/;
export const isVoiceContext = (text: string) => VOICE_CTX.test(text);
const voiceLines = (text: string) =>
  (VOICE_CTX.exec(text)?.[1] ?? "").split("\n").flatMap((l) => {
    const m = /^(User|Voice): (.*)$/.exec(l);
    return m ? [{ role: (m[1] === "Voice" ? "assistant" : "user") as "user" | "assistant", text: m[2] }] : [];
  });

/** 消息内容里去掉 `!命令` 带的那几块和换 agent 时带上的之前的对话（撤回、回退放回输入框时用：命令还在对话里，下一条照样会带上） */
export const dropShellContext = (blocks: ContentBlock[]) =>
  blocks.filter(
    (c) =>
      !(
        c.type === "text" &&
        (isShellContext(c.text) || isHandoffContext(c.text) || isGerdrContext(c.text) || isRidingNotice(c.text) || isVoiceContext(c.text))
      ),
  );

/**
 * Whether a row's text is the command itself rather than a description of it. Only command text is drawn
 * monospace: the same label switching fonts between rows (description in the tool row, monospace in the
 * task-done row; English prose like "Stop background command" in monospace) is what kept looking off.
 * Titles may be the command squeezed onto one line and cut with "…" (native's oneLine), so compare loosely.
 */
export function isCommandText(text: string | undefined, command: string | undefined): boolean {
  if (!text || !command) return false;
  const flat = (s: string) => s.split(/\s+/).join(" ").trim();
  const t = flat(text),
    c = flat(command);
  return t === c || (t.endsWith("…") && t.length > 1 && c.startsWith(t.slice(0, -1)));
}

export class Transcript {
  /**
   * sub：这是某个子 agent 的只读视图（值 = 主会话里那张子 agent 卡片的 toolCallId）。
   * 同一份日志两种读法：主视图跳过带 _meta.gerdr.subagent 的正文（子 agent 说的话），它的工具调用
   * 照样挂在卡片下面；子 agent 视图只要它自己的那些，工具调用提成顶层。
   */
  readonly sub?: string;
  /** Whose log it is: file URLs in it come from that session's host (ChatHost.forSession). */
  readonly sessionId?: string;
  constructor(sub?: string, sessionId?: string) {
    this.sub = sub;
    this.sessionId = sessionId;
  }

  messages: GMessage[] = [];
  /**
   * 排着队的插话（steer_state queued：claude 要等手上这个工具调用结束才读）。不放进 messages：放进去的话 agent 接着说的话、
   * 跑的工具全排在它后面，看着像这句话早就插进去了。先挂在最底下，被读到（started）或这一轮结束时才落进 messages ——
   * 落在它真正插进去的那个位置。重放日志走的是同一套，位置一样。
   */
  queued: GMessage[] = [];
  /**
   * 刚点了发送、还没回到日志里的消息：服务端要等 agent 进程连上（冷会话要起进程，几百毫秒到几秒）才记下这条，
   * 这段时间输入框已经清空、对话里却什么都没有，像是没发出去。先在最底下画一条，日志里那条（同一个 messageId）到了就换掉；
   * 发失败就拿掉（字放回输入框）。不是日志重放出来的，reset 不清 —— 重放里有它的那条会顺手把它换掉。
   */
  sending: GMessage[] = [];
  /**
   * `!` commands run while a turn is going (one message each, holding its data-shell card). Put into messages they
   * landed wherever the agent happened to be, splitting its reply in two around the card (user report). Like queued
   * interjections they hang at the bottom instead and land at the end of the turn, or right before the next user
   * message (which is when the agent gets them). Replaying the log does the same.
   */
  parked: GMessage[] = [];
  /**
   * Live call lines (data-voice, one message each) and in-place steers (the requests a call passes on) that came while
   * the agent was writing a stretch of text or thinking. They belong where they were said / sent, but put there at
   * once they cut that stretch in two (a Markdown list or code block broken around a bubble); the person chose to
   * keep the stretch whole. So they wait right under it, in the order they came, and land when the next thing starts
   * (another stretch, a tool call, a message, the turn's end: landHeld's callers), which is the same place on screen.
   */
  held: GMessage[] = [];
  private allCache: { m: GMessage[]; h: GMessage[]; p: GMessage[]; q: GMessage[]; s: GMessage[]; all: GMessage[] } | null = null;
  /** 界面要画的全部：正文 + 等这段文字写完的通话 + 运行中跑的命令 + 排着队的插话 + 发送中的。都没换就返回同一个数组（下游靠引用判断要不要重算）。 */
  get all(): GMessage[] {
    const c = this.allCache;
    if (c && c.m === this.messages && c.h === this.held && c.p === this.parked && c.q === this.queued && c.s === this.sending) return c.all;
    const all =
      this.held.length || this.parked.length || this.queued.length || this.sending.length
        ? [...this.messages, ...this.held, ...this.parked, ...this.queued, ...this.sending]
        : this.messages;
    this.allCache = { m: this.messages, h: this.held, p: this.parked, q: this.queued, s: this.sending, all };
    return all;
  }

  /** 先画一条发送中的（id 用 messageId：日志里那条的 id 也是它，换过去时 React 不重建这一行） */
  addSending(messageId: string, content: ContentBlock[]) {
    // Something gerdr sends for the user that's drawn as a notice, not a bubble ("allow and retry"): no bubble meanwhile
    // either, it would show the raw tags until the server's copy comes back
    if (content.length === 1 && content[0].type === "text" && machineBlock(content[0].text)?.notice) return;
    const parts: GPart[] = [];
    for (const c of content) {
      if (c.type === "text" && (isImageLabel(c.text) || isScreenContext(c.text) || isNote(c.text) || isVoiceContext(c.text))) continue;
      if (c.type === "text") parts.push({ type: "text", text: c.text });
      else if (c.type === "image") parts.push({ type: "file", mediaType: c.mimeType, url: imageURL(c) });
      else if (c.type === "resource_link") parts.push(linkPart(c, this.sessionId));
    }
    this.sending = [
      ...this.sending,
      { id: messageId, role: "user", parts, metadata: { messageId, sending: true, screen: screenOf(content), ts: Date.now(), content } },
    ];
  }

  dropSending(messageId: string) {
    if (this.sending.some((m) => m.id === messageId)) this.sending = this.sending.filter((m) => m.id !== messageId);
  }
  running = false;
  /** 正在等人回答的请求（审批 / 提问）。 */
  pending = new Map<string, "permission" | "ask">();
  lastSeq = 0;

  private tools = new Map<string, Loc>();
  private subTools = new Set<string>(); // subagents' own tool calls, kept out of the main conversation
  private chunks = new Map<string, Loc>(); // "text:<msgId>" / "reasoning:<msgId>" → part
  private lastChunkKey = "";
  private activeReasoning: Loc | null = null;
  private requests = new Map<string, Loc>();
  private lateAsks = new Set<string>(); // reqIds of data-ask parts with late set
  private shells = new Map<string, Loc>(); // `!命令` 的 id → 卡片
  private voices = new Map<string, Loc>(); // a voice line's turn → its bubble
  private planLoc: Loc | null = null;
  private replayScreen?: string; // a replayed message's screen summary, until its first visible block arrives
  private curSeq = 0;
  private idBase = "";
  private idDup = 0;

  reset(events: HubEvent[]) {
    this.messages = [];
    this.queued = [];
    this.parked = [];
    this.held = [];
    this.running = false;
    this.pending.clear();
    this.tools.clear();
    this.chunks.clear();
    this.requests.clear();
    this.lateAsks.clear();
    this.shells.clear();
    this.voices.clear();
    this.planLoc = null;
    this.replayScreen = undefined;
    this.retryLoc = null;
    this.lastChunkKey = "";
    this.activeReasoning = null;
    this.lastSeq = 0;
    // 同一份日志重放出来的消息 id 一样（见 uid），React 才不会把组件全部重建（展开状态、滚动位置都在组件里）。
    this.idBase = "";
    this.idDup = 0;
    for (const e of events) this.apply(e);
  }

  // 按生成它的那条日志的序号起名：往前补了更早的日志（loadOlder）整份重放，已有消息的 id 不变 ——
  // React 不重建、虚拟列表的行 key 对得上（从头数的话前面一多，后面全错位）。同一条日志生成两条消息时加后缀。
  private uid() {
    const base = `m${this.curSeq}`;
    this.idDup = base === this.idBase ? this.idDup + 1 : 0;
    this.idBase = base;
    return this.idDup ? `${base}_${this.idDup}` : base;
  }

  /** 排着队的插话落进正文末尾（不再标排队中）。之后 agent 的输出另起一条消息接在它后面。 */
  private landQueued(ms: GMessage[]) {
    this.messages = [...this.messages, ...ms.map((m) => ({ ...m, metadata: { ...m.metadata!, queued: false } }))];
    this.chunks.clear();
    this.lastChunkKey = "";
    this.planLoc = null;
  }

  /** The parked `!` cards go to the end of the text, each where an idle-time one would have gone. */
  private landParked() {
    if (!this.parked.length) return;
    const ps = this.parked;
    this.parked = [];
    this.messages = [...this.messages];
    for (const m of ps) {
      const p = m.parts[0] as GPart;
      const loc = this.pushPart(this.assistant(m.metadata!.ts), p);
      if (p.type === "data-shell") this.shells.set(p.data.id, loc);
    }
    this.lastChunkKey = "";
  }

  /** The agent is writing a stretch of text (or thinking) right now: it is the conversation's last part. */
  private midStretch(): boolean {
    if (!this.running || !this.lastChunkKey) return false;
    const loc = this.chunks.get(this.lastChunkKey);
    const last = this.messages.length - 1;
    return !!loc && loc.msg === last && loc.part === this.messages[last].parts.length - 1;
  }

  /** The held call lines and steers go into the conversation, in the order they came (see held). */
  private landHeld() {
    if (!this.held.length) return;
    const hs = this.held;
    this.held = [];
    this.messages = [...this.messages];
    for (const m of hs) {
      const p = m.parts[0] as GPart;
      if (m.role === "assistant" && p?.type === "data-voice") {
        this.voices.set(p.data.turn, this.pushPart(this.assistant(m.metadata!.ts), p));
      } else {
        this.messages.push({ ...m, metadata: { ...m.metadata!, heldUnder: undefined } });
      }
    }
    // What the agent writes next goes below them, in a part of its own
    this.chunks.clear();
    this.lastChunkKey = "";
  }

  /** Whether e starts the next thing after the stretch being written, so held lines and steers land before it. */
  private endsStretch(e: HubEvent): boolean {
    switch (e.kind) {
      case "user":
        // a request the call passes on while the stretch goes on waits with the lines it came from
        return !(e.inPlace && e.steer && this.midStretch());
      case "turn_start":
      case "turn_end":
      case "task":
      case "permission":
      case "ask":
      case "shell":
        return true;
      case "update": {
        const u = e.update as any;
        if (!u || u._meta?.gerdr?.subagent) return false;
        if (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") {
          const key = `${u.sessionUpdate === "agent_thought_chunk" ? "r" : "t"}:${u.messageId ?? ""}`;
          return key !== this.lastChunkKey;
        }
        return (u.sessionUpdate === "tool_call" && !u._meta?.gerdr?.parentToolCallId) || u.sessionUpdate === "plan";
      }
      default:
        return false;
    }
  }

  /** 从正文里拿掉第 i 条（转去排队的插话）：后面那些消息里记着的位置都往前挪一格。 */
  private removeMessage(i: number) {
    this.messages.splice(i, 1);
    const fix = (l: Loc | null) => (l && l.msg > i ? { msg: l.msg - 1, part: l.part } : l);
    for (const m of [this.tools, this.chunks, this.requests, this.shells, this.voices]) for (const [k, l] of m) m.set(k, fix(l)!);
    this.planLoc = fix(this.planLoc);
    this.retryLoc = fix(this.retryLoc);
  }

  /** Takes a tool call's card off the conversation (one that never ran, see turn_end); positions after it move up. */
  private dropTool(id: string) {
    const at = this.tools.get(id);
    if (!at) return;
    this.tools.delete(id);
    const m = this.touch(at.msg);
    m.parts.splice(at.part, 1);
    const fix = (l: Loc | null) => (l && l.msg === at.msg && l.part > at.part ? { msg: l.msg, part: l.part - 1 } : l);
    for (const map of [this.tools, this.chunks, this.requests, this.shells, this.voices]) for (const [k, l] of map) map.set(k, fix(l)!);
    this.planLoc = fix(this.planLoc);
    this.retryLoc = fix(this.retryLoc);
    if (!m.parts.length) this.removeMessage(at.msg);
  }

  /** 改第 i 条消息：换成一个新对象（React 靠引用判断要不要重画）。 */
  private touch(i: number): GMessage {
    const m = this.messages[i];
    const copy = { ...m, parts: [...m.parts] };
    this.messages[i] = copy;
    return copy;
  }

  private assistant(ts: number): number {
    const last = this.messages.length - 1;
    if (last >= 0 && this.messages[last].role === "assistant") return last;
    this.messages.push({ id: this.uid(), role: "assistant", parts: [], metadata: { ts } });
    this.chunks.clear();
    this.lastChunkKey = "";
    this.planLoc = null;
    return this.messages.length - 1;
  }

  /**
   * 「N 秒后重试」那行（level retry）：重试期间原地更新同一行，agent 一有新输出（= 重试成功了）或这一轮结束就收起
   * （标 done，渲染时不画 —— 不真删，删了会让 tools / requests 里记的位置错位）。不收的话成功之后它一直挂在那儿（用户报的）。
   */
  private retryLoc: Loc | null = null;

  private clearRetry() {
    const loc = this.retryLoc;
    if (!loc) return;
    this.retryLoc = null;
    const p = this.messages[loc.msg]?.parts[loc.part] as any;
    if (p?.type === "data-notice") this.setPart(loc, { ...p, data: { ...p.data, done: true } });
  }

  private setPart(loc: Loc, part: GPart) {
    const m = this.touch(loc.msg);
    m.parts[loc.part] = part;
  }

  /** The `command` input of the tool call with this id (the one that started a background task). */
  private commandOf(toolCallId?: string): string | undefined {
    if (!toolCallId) return undefined;
    for (let mi = this.messages.length - 1; mi >= 0; mi--)
      for (const p of this.messages[mi].parts)
        if (p.type === "dynamic-tool" && (p as ToolPart).toolCallId === toolCallId) {
          const c = ((p as ToolPart).input as any)?.command;
          return typeof c === "string" ? c : undefined;
        }
    return undefined;
  }

  /**
   * A machine block's notice line. The Continue button's message marks the interrupt line right above it instead
   * ("Interrupted · continued"): two lines saying one thing read as noise (user report). Its own line only when that
   * interrupt isn't the last thing there (an older log, some other order).
   */
  private pushNotice(i: number, n: GData["notice"]) {
    if (n.continues) {
      const parts = this.messages[i].parts;
      const k = parts.length - 1;
      const last = parts[k];
      if (last?.type === "data-turnEnd" || (last?.type === "data-notice" && last.data.resumable)) {
        this.setPart({ msg: i, part: k }, { ...last, data: { ...last.data, continued: true } } as GPart);
        return;
      }
    }
    this.pushPart(i, { type: "data-notice", data: n });
  }

  private pushPart(i: number, part: GPart): Loc {
    const m = this.touch(i);
    m.parts.push(part);
    return { msg: i, part: m.parts.length - 1 };
  }

  apply(e: HubEvent) {
    if (e.seq > this.lastSeq) this.lastSeq = e.seq;
    this.curSeq = e.seq;
    if (this.sub) {
      if (e.kind === "update") {
        this.messages = [...this.messages];
        this.update(e.update, e.ts);
      }
      return;
    }
    if (this.held.length && this.endsStretch(e)) this.landHeld();
    switch (e.kind) {
      case "user": {
        // `!` output / handoff / changed-skills blocks ride in front of whatever is sent next, "allow and retry"
        // included: look past them
        const own = (e.content ?? []).filter(
          (c) =>
            !(
              c.type === "text" &&
              (isShellContext(c.text) || isHandoffContext(c.text) || isGerdrContext(c.text) || isRidingNotice(c.text) || isVoiceContext(c.text))
            ),
        );
        const only = own.length === 1 && own[0].type === "text" ? own[0].text : undefined;
        const mb = only !== undefined ? machineBlock(only) : undefined;
        // Before the notice branch: it breaks early, and a sending bubble left behind stays on screen for good
        if (e.messageId) this.dropSending(e.messageId);
        const late = only !== undefined ? LATE_ANSWER.exec(only) : null;
        // What was on screen belongs to this message, so it goes on its bubble (and moves with it while it's queued).
        // Only a message drawn without a bubble leaves it as a notice line.
        const screen = mb?.notice || late ? undefined : screenOf(e.content);
        // Skills changed since the last message, a note: a notice line above it, like a compaction's
        for (const c of e.content ?? []) {
          if (screen && c.type === "text" && isScreenContext(c.text)) continue;
          const sk = c.type === "text" && isRidingNotice(c.text) ? machineBlock(c.text)?.notice : undefined;
          if (sk) {
            this.messages = [...this.messages];
            this.pushPart(this.assistant(e.ts), { type: "data-notice", data: sk });
          }
        }
        // A note delivered on its own leaves the person's pending questions and message queue alone.
        if (e.steer && e.content?.length && e.content.every((c) => c.type === "text" && isNote(c.text))) break;
        // Anything the user says closes the late questions; a late answer also fills its own card
        if (this.lateAsks.size) {
          this.messages = [...this.messages];
          for (const id of this.lateAsks) {
            const loc = this.requests.get(id);
            const p = loc && (this.messages[loc.msg]?.parts[loc.part] as any);
            if (p?.type === "data-ask") this.setPart(loc!, { ...p, data: { ...p.data, late: false } });
          }
          this.lateAsks.clear();
        }
        if (late) {
          const loc = this.requests.get(late[1]);
          const p = loc && (this.messages[loc.msg]?.parts[loc.part] as any);
          if (p?.type === "data-ask") {
            const said = [...late[2].matchAll(/^A: (.*)$/gm)].map((m) => m[1]);
            const answers: Record<string, string[]> = {};
            (p.data.request as AskRequest).questions.forEach((q, i) => (answers[q.id] = said[i] ? [said[i]] : []));
            this.messages = [...this.messages];
            this.setPart(loc!, { ...p, data: { ...p.data, answers, late: false } });
            break;
          }
        }
        if (mb?.notice) {
          this.messages = [...this.messages];
          // It carried `!` output: those parked cards ran before it, same as for a bubble below
          if (own.length < (e.content?.length ?? 0)) this.landParked();
          this.pushNotice(this.assistant(e.ts), mb.notice);
          break;
        }
        // `!` cards parked above it ran before this message (and usually go to the agent with it): they land first,
        // or they'd hang at the bottom under everything the agent does after reading them, until the turn ends.
        // A request a call passed on while the agent writes waits under the stretch with the lines it came from (held)
        const hold = !!(e.inPlace && e.steer && this.midStretch());
        if (!hold) this.landParked();
        const parts: GPart[] = [];
        for (const c of e.content ?? []) {
          if (c.type === "text" && isShellContext(c.text)) continue; // `!命令` 带过去的输出：上面已经有那张命令卡片了
          if (c.type === "text" && isHandoffContext(c.text)) continue; // the earlier conversation: it's on screen above
          if (c.type === "text" && isGerdrContext(c.text)) continue; // instructions for the agent, not something anyone said
          if (c.type === "text" && isVoiceContext(c.text)) continue; // a call's lines: the bubbles above show them
          if (c.type === "text" && isRidingNotice(c.text)) continue; // drawn above it
          if (c.type === "text" && isImageLabel(c.text)) continue;
          if (c.type === "text") parts.push({ type: "text", text: mb?.text ?? c.text });
          else if (c.type === "image") parts.push({ type: "file", mediaType: c.mimeType, url: imageURL(c) });
          else if (c.type === "resource_link") parts.push(linkPart(c, this.sessionId));
        }
        const msg: GMessage = {
          id: e.messageId ?? this.uid(),
          role: "user",
          parts,
          metadata: {
            messageId: e.messageId,
            steer: e.steer,
            now: e.now,
            held: e.held,
            from: e.from,
            fold: e.fold || undefined,
            inPlace: e.inPlace || undefined,
            screen,
            ts: e.ts,
            content: e.content,
          },
        };
        if (hold) {
          this.held = [...this.held, { ...msg, metadata: { ...msg.metadata!, heldUnder: true } }];
          break;
        }
        this.messages = [...this.messages];
        this.messages.push(msg);
        this.chunks.clear();
        this.lastChunkKey = "";
        break;
      }
      case "task": {
        // 后台任务 / 子 agent 结束了：在对话里留一张小卡片（任务栏只放在跑的）。
        if (!e.task) break;
        // A foreground tool call tracked as a task (logs from before chatlog.FinishedTasks left these out): its own
        // tool call row already shows it.
        if (!e.task.background && e.task.toolCallId && this.tools.has(e.task.toolCallId)) break;
        this.messages = [...this.messages];
        const i = this.assistant(e.ts);
        this.pushPart(i, { type: "data-task", data: { task: e.task, command: this.commandOf(e.task.toolCallId) } });
        this.lastChunkKey = "";
        break;
      }
      case "turn_start": {
        // A turn whose end never made it into the log (Gerdr went down mid-turn): its parked cards land before the next
        this.landParked();
        this.running = true;
        this.messages = [...this.messages];
        const i = this.assistant(e.ts);
        // A turn the agent started by itself: no user message above it, so say what woke it. When the task's
        // "finished" row is right above, mark that row (one line says which task and that the agent picked it up); a
        // separate line would repeat it. Otherwise a row naming the task and what it reported (a Monitor wakes the
        // agent on every new line while it still runs, so "a task finished" was wrong there and didn't say which one).
        if (e.auto) {
          const parts = this.messages[i].parts;
          const last = parts[parts.length - 1];
          if (last?.type === "data-task" && (!e.wake || last.data.task.id === e.wake.task))
            this.setPart({ msg: i, part: parts.length - 1 }, { ...last, data: { ...last.data, woke: true } });
          else if (e.wake) this.pushPart(i, { type: "data-wake", data: { wake: e.wake } });
          else this.pushPart(i, { type: "data-notice", data: { level: "auto", text: t("notice.autoTurn") } });
        }
        break;
      }
      case "steer_state": {
        const queued = e.text === "queued";
        const q = this.queued.findIndex((m) => m.metadata?.messageId === e.messageId);
        if (q >= 0) {
          // 被读到了：从底下挪进正文，接在 agent 此刻说到的地方后面
          if (!queued) {
            const m = this.queued[q];
            this.queued = this.queued.filter((_, j) => j !== q);
            this.landQueued([m]);
          }
          break;
        }
        // An in-place steer (see held) shows its state where it is
        const h = this.held.findIndex((m) => m.metadata?.messageId === e.messageId);
        if (h >= 0) {
          this.held = this.held.map((m, j) => (j === h ? { ...m, metadata: { ...m.metadata!, queued } } : m));
          break;
        }
        const i = this.messages.findIndex((m) => m.role === "user" && m.metadata?.messageId === e.messageId);
        if (i < 0) break;
        const m = { ...this.messages[i], metadata: { ...this.messages[i].metadata!, queued } };
        this.messages = [...this.messages];
        if (queued && !m.metadata.inPlace) {
          this.removeMessage(i);
          this.queued = [...this.queued, m];
        } else {
          this.messages[i] = m;
        }
        break;
      }
      case "withdrawn": {
        // Taken back (Withdraw / Send now / ↑ / Esc): drop the bubble in place. The hub used to push the whole log
        // again instead, which rebuilt a long conversation and made the withdraw feel slow.
        if (!e.messageId) break;
        if (this.queued.some((m) => m.metadata?.messageId === e.messageId)) {
          this.queued = this.queued.filter((m) => m.metadata?.messageId !== e.messageId);
          break;
        }
        if (this.held.some((m) => m.metadata?.messageId === e.messageId)) {
          this.held = this.held.filter((m) => m.metadata?.messageId !== e.messageId);
          break;
        }
        const i = this.messages.findIndex((m) => m.role === "user" && m.metadata?.messageId === e.messageId);
        if (i < 0) break;
        this.messages = [...this.messages];
        this.removeMessage(i);
        break;
      }
      case "turn_end": {
        this.messages = [...this.messages];
        this.finishReasoning(e.ts);
        this.clearRetry();
        this.running = false;
        if (e.error || (e.stopReason && e.stopReason !== "end_turn")) {
          const i = this.assistant(e.ts);
          this.pushPart(i, { type: "data-turnEnd", data: { stopReason: e.stopReason ?? "", error: e.error } });
        } else if (e.durationMs && e.durationMs > 1000) {
          // 照 Claude Code：一轮结束留一行「用时 1m 5s · ↓ 2.2k tokens」
          const i = this.assistant(e.ts);
          this.pushPart(i, { type: "data-turnStat", data: { ms: e.durationMs, tokens: e.outputTokens ?? 0, ts: e.ts } });
        }
        // 这一轮里还在「进行中」的工具调用，到这里就不会再有结果了。
        // One whose input never came was never run: the model's response was cut off while writing it and the agent
        // dropped it (the claude adapter says so at the next request, `discarded`; this catches a turn that ended
        // there, and logs from before). Taken off, as the agent itself keeps none of it.
        for (const id of [...this.tools.keys()]) {
          const loc = this.tools.get(id)!; // read again: dropping one moves the ones after it
          const p = this.messages[loc.msg]?.parts[loc.part] as ToolPart | undefined;
          if (p?.state === "input-streaming" && p.input == null) this.dropTool(id);
        }
        for (const [, loc] of this.tools) {
          const p = this.messages[loc.msg]?.parts[loc.part] as ToolPart | undefined;
          if (p && (p.state === "input-available" || p.state === "input-streaming")) {
            this.setPart(loc, {
              ...p,
              state: "output-error",
              errorText: e.stopReason === "cancelled" ? t("tool.interrupted") : t("tool.unfinished"),
              input: p.input,
            } as any);
          }
        }
        this.landParked();
        // 这一轮完了还没被读到的插话：claude 会把它们带进下一轮，就落在这一轮的末尾（别让圈一直转着）
        if (this.queued.length) {
          const q = this.queued;
          this.queued = [];
          this.landQueued(q);
        }
        break;
      }
      case "update":
        this.messages = [...this.messages];
        this.update(e.update, e.ts);
        break;
      case "permission": {
        this.messages = [...this.messages];
        const req = e.request as PermissionRequest;
        this.pending.set(e.reqId!, "permission");
        const i = this.assistant(e.ts);
        // 审批画在对应的工具调用下面；工具调用还没出现过（有的 agent 先问后报）就先补一个。
        const tc = req.toolCall;
        if (tc?.toolCallId && !this.tools.has(tc.toolCallId)) {
          this.toolStart({ toolCallId: tc.toolCallId, title: tc.title, kind: tc.kind, rawInput: tc.rawInput, status: "pending" }, e.ts);
        }
        this.requests.set(e.reqId!, this.pushPart(i, { type: "data-permission", data: { reqId: e.reqId!, request: req } }));
        break;
      }
      case "ask": {
        this.messages = [...this.messages];
        this.pending.set(e.reqId!, "ask");
        const i = this.assistant(e.ts);
        this.requests.set(e.reqId!, this.pushPart(i, { type: "data-ask", data: { reqId: e.reqId!, request: e.request as AskRequest } }));
        break;
      }
      case "permission_done":
      case "ask_done": {
        this.messages = [...this.messages];
        this.pending.delete(e.reqId!);
        const loc = this.requests.get(e.reqId!);
        if (!loc) break;
        const p = this.messages[loc.msg]?.parts[loc.part] as any;
        if (!p) break;
        const r = e.response ?? {};
        if (p.type === "data-permission") {
          this.setPart(loc, { ...p, data: { ...p.data, answer: r.optionId, cancelled: !!r.cancelled || !r.optionId } });
        } else {
          // No reason = the turn ended under it (interrupt / Esc): keep it answerable (late)
          const late = !!r.cancelled && !r.answers && !r.reason;
          if (late) this.lateAsks.add(e.reqId!);
          this.setPart(loc, { ...p, data: { ...p.data, answers: r.answers, cancelled: !!r.cancelled, reason: r.reason, late } });
        }
        break;
      }
      case "shell": {
        const id = e.messageId!;
        const part: GPart = { type: "data-shell", data: { id, command: e.text ?? "", output: "", running: true, startedAt: e.ts } };
        if (this.running) {
          this.parked = [...this.parked, { id: this.uid(), role: "assistant", parts: [part], metadata: { ts: e.ts, parked: true } }];
          break;
        }
        this.messages = [...this.messages];
        this.shells.set(id, this.pushPart(this.assistant(e.ts), part));
        this.lastChunkKey = "";
        break;
      }
      case "voice_turn": {
        // A line said on a live call: a bubble of its own (not a message: it started no turn), where it was said in
        // the conversation's time: the person wanted the call, the requests it passed on and the agent's replies in
        // the order they happened. Parking it at the bottom until the turn ended put what they said under the answer to
        // it. Said while the agent writes a stretch of text, it waits right under it until the stretch ends (held), so
        // the stretch isn't cut in two. (A `!` card still parks: its output is what the agent gets next, not something
        // said.) The same turn again only changes the text; partial = still being said, its text so far (captions).
        const turn = e.turn || `v${e.seq}`;
        const text = e.text ?? "";
        const partial = !!e.partial || undefined;
        const k = this.held.findIndex((m) => m.parts[0]?.type === "data-voice" && m.parts[0].data.turn === turn);
        if (k >= 0) {
          const m = this.held[k];
          const p = m.parts[0] as Extract<GPart, { type: "data-voice" }>;
          if (partial && !p.data.partial) break; // a late partial (a finished line's text is final)
          this.held = this.held.map((x, j) => (j === k ? { ...m, parts: [{ ...p, data: { ...p.data, text, partial } }] } : x));
          break;
        }
        const loc = this.voices.get(turn);
        const old = loc && this.messages[loc.msg]?.parts[loc.part];
        if (old?.type === "data-voice") {
          if (partial && !old.data.partial) break;
          this.messages = [...this.messages];
          this.setPart(loc!, { ...old, data: { ...old.data, text, partial } });
          break;
        }
        const part: GPart = { type: "data-voice", data: { turn, role: e.role === "assistant" ? "assistant" : "user", text, call: e.call, partial } };
        if (this.midStretch()) {
          this.held = [...this.held, { id: this.uid(), role: "assistant", parts: [part], metadata: { ts: e.ts, heldUnder: true } }];
          break;
        }
        this.messages = [...this.messages];
        this.voices.set(turn, this.pushPart(this.assistant(e.ts), part));
        // What the agent writes next goes below the bubble, in a part of its own
        this.chunks.clear();
        this.lastChunkKey = "";
        break;
      }
      case "shell_out":
      case "shell_done": {
        const edit = (p: any) =>
          e.kind === "shell_out"
            ? { ...p.data, output: p.data.output + (e.text ?? "") }
            : { ...p.data, running: false, exit: e.exit, end: e.level, error: e.error, path: e.text || undefined, endedAt: e.ts };
        const k = this.parked.findIndex((m) => m.parts[0].type === "data-shell" && m.parts[0].data.id === e.messageId);
        if (k >= 0) {
          const m = this.parked[k];
          const p = m.parts[0] as any;
          this.parked = this.parked.map((x, j) => (j === k ? { ...m, parts: [{ ...p, data: edit(p) }] } : x));
          break;
        }
        const loc = this.shells.get(e.messageId!);
        const p = loc && (this.messages[loc.msg]?.parts[loc.part] as any);
        if (!p || p.type !== "data-shell") break;
        this.messages = [...this.messages];
        this.setPart(loc!, { ...p, data: edit(p) });
        break;
      }
      case "notice": {
        // An empty retry notice = the retry got through (the request is streaming again): fold the retry line now.
        // Waiting for the first output left it up ~30s while the model re-thought, under a running status anyway.
        if (e.level === "retry" && !e.text) {
          if (this.retryLoc) {
            this.messages = [...this.messages];
            this.clearRetry();
          }
          break;
        }
        this.messages = [...this.messages];
        const data = { level: e.level ?? "info", text: e.text ?? "", until: e.until };
        if (data.level === "retry" && this.retryLoc) {
          this.setPart(this.retryLoc, { type: "data-notice", data });
          break;
        }
        const loc = this.pushPart(this.assistant(e.ts), { type: "data-notice", data });
        if (data.level === "retry") this.retryLoc = loc;
        break;
      }
    }
  }

  private update(u: any, ts: number) {
    if (!u) return;
    const tag: string | undefined = u._meta?.gerdr?.subagent;
    if (this.sub) {
      switch (u.sessionUpdate) {
        case "agent_message_chunk":
        case "agent_thought_chunk":
        case "user_message_chunk":
          if (tag !== this.sub) return;
          break;
        case "tool_call":
          if (u._meta?.gerdr?.parentToolCallId !== this.sub) return;
          u = { ...u, _meta: undefined };
          break;
        case "tool_call_update":
          if (!this.tools.has(u.toolCallId)) return;
          break;
        default:
          return;
      }
    } else if (tag) {
      return;
    } else if (u.sessionUpdate === "tool_call" && u._meta?.gerdr?.parentToolCallId) {
      // A subagent's own tool call: never in the main conversation (its sub view has it, "查看对话"). Hidden by
      // the parts' parent once only within one message: a subagent running on while the main agent wrote new messages
      // had its later calls show up in the main conversation as if the main agent made them (reported on t3)
      return this.subTool(u);
    } else if (u.sessionUpdate === "tool_call_update" && this.subTools.has(u.toolCallId)) {
      return;
    }
    // agent 有新输出了：重试成功，收起「N 秒后重试」
    if (this.retryLoc && ["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"].includes(u.sessionUpdate)) this.clearRetry();
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const reasoning = u.sessionUpdate === "agent_thought_chunk";
        const text: string = u.content?.type === "text" ? u.content.text : "";
        const qr = u._meta?.gerdr?.quickReplies;
        const key = `${reasoning ? "r" : "t"}:${u.messageId ?? ""}`;
        const i = this.assistant(ts);
        let loc = this.chunks.get(key);
        // 没有 messageId 的片段：只和紧挨着的上一段同类片段拼（中间夹了工具调用就另起一段）。
        if (!u.messageId && this.lastChunkKey !== key) loc = undefined;
        if (!reasoning) this.finishReasoning(ts);
        if (loc && loc.msg === i) {
          const p = this.messages[i].parts[loc.part] as any;
          if (reasoning && ts) {
            const prev = (p.providerMetadata?.gerdr as { startedAt?: number; endedAt?: number } | undefined) ?? {};
            this.setPart(loc, {
              ...p,
              text: p.text + text,
              providerMetadata: { ...p.providerMetadata, gerdr: { startedAt: prev.startedAt ?? ts, endedAt: ts } },
            });
            this.activeReasoning = loc;
          } else {
            this.setPart(loc, { ...p, text: p.text + text });
          }
        } else if (text) {
          if (reasoning) this.finishReasoning(ts);
          loc = this.pushPart(
            i,
            reasoning
              ? { type: "reasoning", text, state: "streaming", ...(ts ? { providerMetadata: { gerdr: { startedAt: ts, endedAt: ts } } } : {}) }
              : { type: "text", text, state: "streaming" },
          );
          this.chunks.set(key, loc);
          if (reasoning) this.activeReasoning = loc;
        }
        this.lastChunkKey = key;
        if (qr && qr.length) this.pushPart(i, { type: "data-quickReplies", data: { questions: qr } });
        break;
      }
      case "user_message_chunk": {
        // 只有导入的历史会出现（agent 重放）。一条消息可能分几块来（文字 + 贴的图），MessageId 相同，拼回一条
        let part: GPart | undefined;
        const sh = u.content?.type === "text" ? SHELL_CTX.exec(u.content.text ?? "") : null;
        if (sh) {
          // `!命令` 带过去的那段（重新载入后日志里没有 shell 事件了）：画回命令卡片
          const i = this.assistant(ts);
          const id = `r${this.curSeq}-${this.messages[i].parts.length}`; // 一条消息里可能带了好几条命令
          this.pushPart(i, { type: "data-shell", data: { id, command: sh[1], output: sh[2], running: false, error: sh[3] || undefined, replayed: true } });
          break;
        }
        if (u.content?.type === "text" && isVoiceContext(u.content.text ?? "")) {
          // A call's lines carried with a message (the log's voice_turn events are gone after a reload): bubbles again
          const i = this.assistant(ts);
          for (const l of voiceLines(u.content.text)) {
            const turn = `r${this.curSeq}-${this.messages[i].parts.length}`;
            this.pushPart(i, { type: "data-voice", data: { turn, ...l, replayed: true } });
          }
          this.lastChunkKey = "";
          break;
        }
        const ho = u.content?.type === "text" ? HANDOFF.exec(u.content.text ?? "") : null;
        if (ho) {
          this.pushPart(this.assistant(ts), { type: "data-notice", data: { level: "info", text: t("notice.handoff", { from: ho[1] }) } });
          break;
        }
        if (u.content?.type === "text" && u.content.text && isImageLabel(u.content.text)) break;
        const screen = u.content?.type === "text" ? screenOf([u.content as ContentBlock]) : undefined;
        if (screen) {
          this.replayScreen = screen; // the bubble it goes on comes with the next block
          break;
        }
        const said = u.content?.type === "text" ? dropGerdrContext(u.content.text ?? "") : "";
        if (u.content?.type === "text" && said) {
          const mb = machineBlock(said);
          if (mb?.notice) {
            // A note between the screen and the words: the screen still waits for the bubble
            if (!isRidingNotice(said)) this.replayScreen = undefined;
            this.pushNotice(this.assistant(ts), mb.notice);
            break;
          }
          part = { type: "text", text: mb?.text ?? said };
        } else if (u.content?.type === "image" && (u.content.data || u.content.blob)) {
          part = { type: "file", mediaType: u.content.mimeType, url: imageURL(u.content) };
        }
        if (!part) break;
        const onScreen = this.replayScreen;
        this.replayScreen = undefined;
        const last = this.messages.length - 1;
        if (u.messageId && last >= 0 && this.messages[last].role === "user" && this.messages[last].metadata?.messageId === u.messageId) {
          const m = this.touch(last);
          m.parts.push(part);
          if (onScreen) m.metadata = { ...m.metadata!, screen: onScreen };
        } else {
          this.messages.push({ id: u.messageId ?? this.uid(), role: "user", parts: [part], metadata: { messageId: u.messageId, screen: onScreen, ts } });
        }
        this.chunks.clear();
        this.lastChunkKey = "";
        this.activeReasoning = null;
        break;
      }
      case "tool_call":
        this.finishReasoning(ts);
        this.toolStart(u, ts);
        this.lastChunkKey = "";
        break;
      case "tool_call_update":
        if (u._meta?.gerdr?.discarded) this.dropTool(u.toolCallId);
        else this.toolUpdate(u, ts);
        break;
      case "plan": {
        const i = this.assistant(ts);
        const part: GPart = { type: "data-plan", data: { entries: u.entries ?? [] } };
        if (this.planLoc && this.planLoc.msg === i) this.setPart(this.planLoc, part);
        else this.planLoc = this.pushPart(i, part);
        break;
      }
    }
  }

  /** Seal the currently streaming reasoning part's endedAt when the next non-reasoning event arrives. */
  private finishReasoning(ts?: number) {
    const loc = this.activeReasoning;
    this.activeReasoning = null;
    if (!loc) return;
    const p = this.messages[loc.msg]?.parts[loc.part] as any;
    if (!p || p.type !== "reasoning") return;
    const prev = (p.providerMetadata?.gerdr as { startedAt?: number; endedAt?: number } | undefined) ?? {};
    const endedAt = ts && (!prev.startedAt || ts >= prev.startedAt) ? ts : prev.endedAt;
    this.setPart(loc, {
      ...p,
      state: "done",
      ...(prev.startedAt || endedAt ? { providerMetadata: { ...p.providerMetadata, gerdr: { startedAt: prev.startedAt, endedAt } } } : {}),
    });
  }

  private toolStart(u: any, ts: number): void {
    const id: string = u.toolCallId;
    if (this.tools.has(id)) return this.toolUpdate(u, ts);
    const i = this.assistant(ts);
    const meta: ToolMeta = {
      kind: u.kind ?? "other",
      locations: u.locations,
      content: u.content,
      status: u.status ?? "pending",
      parent: u._meta?.gerdr?.parentToolCallId,
      rawOutput: u.rawOutput,
      startedAt: ts,
      compact: u._meta?.gerdr?.compact,
    };
    if (meta.status === "completed" || meta.status === "failed") meta.endedAt = ts;
    const part: ToolPart = {
      type: "dynamic-tool",
      toolName: u.kind ?? "tool",
      toolCallId: id,
      title: u.title,
      state: toolState(meta.status),
      input: u.rawInput,
      toolMetadata: meta as any,
    } as ToolPart;
    this.tools.set(id, this.pushPart(i, part as GPart));
  }

  /** A subagent's tool call left out of the main conversation; its card is marked as having some (a subagent). */
  private subTool(u: any) {
    this.subTools.add(u.toolCallId);
    const loc = this.tools.get(u._meta.gerdr.parentToolCallId);
    if (!loc) return;
    const p = this.messages[loc.msg].parts[loc.part] as ToolPart;
    if (p.toolMetadata?.hasSub) return;
    this.setPart(loc, { ...p, toolMetadata: { ...(p.toolMetadata as ToolMeta), hasSub: true } } as ToolPart);
  }

  private toolUpdate(u: any, ts: number): void {
    const id: string = u.toolCallId;
    const loc = this.tools.get(id);
    if (!loc) return this.toolStart({ ...u, title: u.title ?? t("tool.untitled") }, ts);
    const p = this.messages[loc.msg].parts[loc.part] as ToolPart;
    const meta: ToolMeta = { ...(p.toolMetadata as ToolMeta) };
    if (u.kind) meta.kind = u.kind;
    if (u.locations) meta.locations = u.locations;
    if (u.content) meta.content = u.content;
    if (u.status) meta.status = u.status;
    if ((meta.status === "completed" || meta.status === "failed") && !meta.endedAt) meta.endedAt = ts;
    if (u.rawOutput !== undefined) meta.rawOutput = u.rawOutput;
    if (u._meta?.gerdr?.autoDenied) meta.autoDenied = u._meta.gerdr.autoDenied;
    if (u._meta?.gerdr?.compact) meta.compact = u._meta.gerdr.compact;
    const next: any = {
      ...p,
      title: u.title ?? p.title,
      toolName: meta.kind,
      input: u.rawInput ?? p.input,
      toolMetadata: meta,
      state: toolState(meta.status),
    };
    if (next.state === "output-error") next.errorText = t("tool.failed");
    if (next.state === "output-available") next.output = meta.content ?? null;
    this.setPart(loc, next);
  }
}

/** 图片：推过来时多半已换成地址（blob，服务端存着），老的 / 接口原样回的还是 base64。 */
// Videos the user attached go to the agent as a resource_link to the uploaded file (agents take no video blocks).
// Recognised by extension so the bubble can play them again when the log is replayed.
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|3g2|ogv)$/i;

/** The local path of a resource_link that points at a video, else null. */
export function videoLinkPath(c: ContentBlock): string | null {
  if (c.type !== "resource_link") return null;
  const p = c.uri.replace(/^file:\/\//, "");
  return VIDEO_EXT.test(p) ? p : null;
}

/** mediaType of a file the user attached by its local path (ChatHost.localPath): url is that path, not something to fetch. */
export const LOCAL_FILE = "application/x-local-file";

function linkPart(c: ContentBlock & { type: "resource_link" }, sessionId?: string): GPart {
  const v = videoLinkPath(c);
  const p = c.uri.replace(/^file:\/\//, "");
  return v
    ? { type: "file", mediaType: "video/*", url: hostFor(sessionId).fileURL(v), filename: c.name }
    : { type: "file", mediaType: LOCAL_FILE, url: p, filename: c.name || p.replace(/\/+$/, "").split("/").pop() || p };
}

function imageURL(c: { data?: string; mimeType?: string; blob?: string }) {
  return c.blob ?? `data:${c.mimeType};base64,${c.data}`;
}

function toolState(status: string): ToolPart["state"] {
  switch (status) {
    case "completed":
      return "output-available";
    case "failed":
      return "output-error";
    case "in_progress":
      return "input-available";
  }
  return "input-streaming";
}

/**
 * The tool calls of the running turn that can be moved to the background (what the row's "To background" offers):
 * the main session's commands and subagents still running in the foreground. Moving them aside is how "Send now"
 * gets the queued interjections read: they wait for the next gap, and a call that returns right away is one; they all
 * go in then, in the order sent. A turn's unfinished calls are closed at its turn_end, so in-progress ones are this
 * turn's.
 */
export function backgroundableTools(messages: GMessage[], tasks: AgentTask[]): ToolPart[] {
  const out: ToolPart[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of m.parts) {
      if (p.type !== "dynamic-tool") continue;
      const tp = p as ToolPart;
      // Only calls that are executing: "pending" (input-streaming) is the model still writing the call's input, or it
      // waiting for approval. There is nothing to move aside yet and the CLI answers backgrounded: false (measured).
      if (tp.state !== "input-available") continue;
      const meta = tp.toolMetadata;
      if (meta?.parent) continue; // a subagent's own call: its turn, its call
      const task = tasks.find((t) => t.toolCallId === tp.toolCallId);
      if (task?.background) continue;
      if (meta?.kind === "execute" || task) out.push(tp);
    }
  }
  return out;
}
