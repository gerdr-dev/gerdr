// The shapes the chat works with: the event log (HubEvent, see chatlog/EVENTS.md in the gerdr repo — change both
// sides together), ACP content blocks and requests, and ChatSession, what the chat needs to know about a session.

export type SessionMode = { id: string; name: string; description?: string };
export type ConfigSelectOption = { value: string; name: string; description?: string };
export type ConfigOption = {
  type: "select";
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: ConfigSelectOption[] | { group: string; name: string; options: ConfigSelectOption[] }[];
};
// _meta.skill：claude 适配器标的（agents/claude 的 acpCommands）—— 是 skill，pin 列表里点了只填进输入框不直接发
export type AvailableCommand = { name: string; description: string; input?: { hint?: string }; _meta?: { skill?: boolean } };

export type SessionStatus = "idle" | "running" | "waiting" | "error" | "starting";

/** 后台任务 / 子 agent（acpx.Task）。 */
/** event: a Monitor's new output (the task still runs); status: the task ended */
export type Wake = { task: string; description?: string; event?: string; status?: string };

export type AgentTask = {
  id: string;
  type: string; // local_bash | local_agent | …
  description: string;
  subagent?: string;
  toolCallId?: string;
  parent?: string; // 子 agent 起的任务：那个子 agent 的 toolCallId
  background: boolean;
  status: string; // running | completed | failed | killed …
  progress?: string;
  toolUses?: number;
  summary?: string;
  startedAt: number;
  endedAt?: number;
};

// ACP ContentBlock（只列我们会用到的）
export type ContentBlock =
  | { type: "text"; text: string; _meta?: { gerdr?: { source?: string } } }
  // blob：推给界面时图片换成了地址（/api/blobs/<sha256>），data 是空的；接口直接回的（撤回、回退）还是带 data 的原样
  | { type: "image"; data: string; mimeType: string; uri?: string; blob?: string }
  | { type: "resource_link"; uri: string; name: string }
  | { type: "resource"; resource: { uri: string; text?: string } };

export type HubEvent = {
  seq: number;
  ts: number;
  kind:
    | "user"
    | "update"
    | "turn_start"
    | "turn_end"
    | "permission"
    | "permission_done"
    | "ask"
    | "ask_done"
    | "notice"
    | "task"
    /** one model call's provider usage (providerUsage), agent = who made it (absent = main agent) */
    | "usage"
    | "steer_state"
    | "shell"
    | "shell_out"
    | "shell_done"
    /** Gerdr only: one line said on a live voice call (role, text, turn, call); a later one with the same turn replaces its text */
    | "voice_turn"
    /** Gerdr only: user message messageId was taken back (already gone from the log), remove it in place */
    | "withdrawn";
  task?: AgentTask;
  /** turn_start auto: which background task woke the agent (backend acpx.Wake), when the adapter could tell */
  wake?: Wake;
  messageId?: string;
  content?: ContentBlock[];
  steer?: boolean;
  /** user steer: sent to cut in right away (Ctrl+↵ with text) */
  now?: boolean;
  /** user steer: a slash command the hub holds until the turn ends (nothing makes it go in sooner) */
  held?: boolean;
  auto?: boolean;
  from?: string;
  /** user: the sender's one-line summary (chatlog.Event.Fold): drawn folded to it */
  fold?: string;
  /** user (steer): drawn where it was sent, not queued at the bottom until the agent reads it (chatlog.Event.InPlace) */
  inPlace?: boolean;
  durationMs?: number;
  outputTokens?: number;
  update?: any;
  stopReason?: string;
  error?: string;
  reqId?: string;
  request?: any;
  response?: any;
  level?: string;
  text?: string;
  until?: number; // notice retry: when the retry fires (unix ms)
  exit?: number; // shell_done：退出码
  /** voice_turn: who said it */
  role?: "user" | "assistant";
  /** voice_turn: the line's id (the same id again replaces its text) */
  turn?: string;
  /** voice_turn: the call's id */
  call?: string;
  /** voice_turn: the line is still being said (text so far); a later voice_turn with the same turn finishes it */
  partial?: boolean;
  /** usage: one model call's usage object as the provider sent it; turn_end in old logs: the turn's added up */
  providerUsage?: Record<string, unknown>;
  /** usage: who made the call — absent = the main agent, else the sub-agent's tool call id */
  agent?: string;
};

export type PermissionOption = { optionId: string; name: string; kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" };
export type PermissionRequest = {
  sessionId: string;
  toolCall: { toolCallId: string; title?: string; kind?: string; rawInput?: any; _meta?: any };
  options: PermissionOption[];
};

export type AskQuestion = {
  id: string;
  header?: string;
  question: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  allowOther?: boolean;
  secret?: boolean;
};
export type AskRequest = { sessionId: string; toolCallId?: string; questions: AskQuestion[] };

/** What the chat needs to know about a session (gerdr's SessionSummary has more). Mirrors chatlog.State. */
export type ChatSession = {
  id: string;
  /** Which agent (an id the host knows; shown when the conversation is empty). */
  agent: string;
  /** The engine underneath: claude | codex | native (decides a few engine-specific behaviours). */
  base?: string;
  cwd: string;
  status: SessionStatus;
  error?: string;
  modes?: { availableModes: SessionMode[]; currentModeId: string };
  configOptions?: ConfigOption[];
  commands?: AvailableCommand[];
  /** commands came from a cache (the agent hasn't reported its own yet) */
  commandsCached?: boolean;
  tasks?: AgentTask[];
  /**
   * The running turn. mode: the mode it really runs under, when that isn't the session's current one (an agent that
   * only takes a mode change at its next turn: the picker then shows "Auto*")
   */
  turn?: { startedAt: number; outputTokens: number; mode?: string };
  /**
   * Context usage. cached: of tokens, how much the last request read from the prompt cache (absent = the agent didn't
   * say). tps / ttftMs: the model's last measured output speed (tokens a second while streaming) and how long the
   * first token of the last turn took; absent until measured. tpsTurn / ttftTurn: while a turn runs, that value was
   * measured in it (else it is still the previous turn's).
   */
  context?: {
    tokens: number;
    window: number;
    cached?: number;
    compactAt?: number;
    compactSet?: number;
    tps?: number;
    ttftMs?: number;
    tpsTurn?: boolean;
    ttftTurn?: boolean;
  };
};
