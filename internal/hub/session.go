package hub

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/chatlog"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

// Record 是落盘的那部分（sessions/index.json 里一条）。
type Record struct {
	ID             string `json:"id"`
	Agent          string `json:"agent"`
	AgentSessionID string `json:"agentSessionId"`
	Cwd            string `json:"cwd"`
	Title          string `json:"title,omitempty"`
	CustomTitle    bool   `json:"customTitle,omitempty"`
	// TitleFixed: the title was given when the session was started (a panel's "Superagent 秘书", `gerdr session new
	// --title`): it names the session, not the work of one context, so a /clear and carrying it on in a new session
	// (continueFrom) keep it, and auto-naming never runs. Without it, a panel's long-lived conversation lost its name
	// at the first /clear and got one from whatever it was asked next, which then followed it through every restart.
	TitleFixed bool `json:"titleFixed,omitempty"`
	// AgentTitle: the last name the agent reported as the person's (claude's /rename). It stays in the agent's own
	// transcript, and an agent process that starts again reads it there and reports it anew: only a name other than
	// this one is news. Without it, a session renamed in Gerdr after a /rename went back to the /rename's name.
	AgentTitle string `json:"agentTitle,omitempty"`
	// 自动标题的状态（title.go）。TitleStale: legacy — /clear used to keep the old title until the next message
	// replaced it; it now clears the title outright, but records saved before that may still carry the flag.
	// TitleKey：默认逻辑在哪段上下文的哪一档起过名了；PluginTitleFor：插件在哪段上下文里起过名（这段里默认逻辑让开）。
	TitleStale     bool              `json:"titleStale,omitempty"`
	TitleKey       string            `json:"titleKey,omitempty"`
	PluginTitleFor string            `json:"pluginTitleFor,omitempty"`
	CreatedAt      int64             `json:"createdAt"`
	UpdatedAt      int64             `json:"updatedAt"`
	Mode           string            `json:"mode,omitempty"`
	Config         map[string]string `json:"config,omitempty"`
	// SyncedSize：gerdr 最后一次和 agent 的记录文件对齐时，那个文件有多大（catchUp）。比它大 = 别处接着聊过。
	SyncedSize int64 `json:"syncedSize,omitempty"`
	// GerdrOnly: the agent session was started here (not imported), or forked into a copy only Gerdr writes to
	// (Takeover). Nobody else has it, so there is no "elsewhere": no catch-up (CatchUp) and no check for another
	// process holding it before a message (Send). If someone does resume it in a terminal, the two copies fork and
	// Gerdr keeps its own — the user's call: guarding sessions that only ever lived here kept misfiring (a message
	// whose text the adapter rewrote looked "sent elsewhere" and reloaded the whole conversation). Imported sessions,
	// and records from before this flag, keep both checks. /clear's pieces inherit it with the record.
	GerdrOnly bool `json:"gerdrOnly,omitempty"`
	// Fork：回退出来、agent 还没写出记录的会话从哪儿来（acpx.RewindResponse.Fork）。接回会话时带给 agent：
	// 它重启过的话自己记的就没了，起成一个空会话，前面的对话全丢。换 id 时清掉（rekey）；agent 那边记录有了就不再理它。
	Fork *acpx.PendingFork `json:"fork,omitempty"`
	// Rewound: agent session ids this session left behind by rewinding (claude forks a new session and the old one stays
	// on disk). They are this conversation's past, not conversations of their own, so the resume list (ListImportable)
	// must not offer them; it used to, under their first message as a title. The most recent rewoundKeep only.
	Rewound []string `json:"rewound,omitempty"`
	// Cleared: legacy. Indexes written before /clear split the old conversation into its own session (clear.go) list
	// the agent session ids this tab had before each /clear here; migrateCleared turns them into sessions on load.
	Cleared []ClearedCtx `json:"cleared,omitempty"`
	// CtxTokens / CtxWindow: how full the context is (the "上下文 37%" under the composer). Saved with the record because
	// adapters only learn them from a request: kept in memory, a restarted gerdr showed nothing until the next turn,
	// and claude only reports the window at the end of a turn, so not even during the first one.
	CtxTokens int `json:"ctxTokens,omitempty"`
	CtxWindow int `json:"ctxWindow,omitempty"`
	// CtxCached: how much of the last request's input came from the prompt cache (part of CtxTokens). nil = the agent
	// didn't say (an external ACP engine, or nothing since a compaction), which is not the same as a 0% hit.
	CtxCached *int `json:"ctxCached,omitempty"`
	// CtxCompactAt / CtxCompactSet: acpx.CompactAt's (0 = not known, or it doesn't compact by itself).
	CtxCompactAt  int `json:"ctxCompactAt,omitempty"`
	CtxCompactSet int `json:"ctxCompactSet,omitempty"`
	// Handoff: this session carries on another agent's conversation (handoff.go).
	Handoff *Handoff `json:"handoff,omitempty"`
	// Tags: key → value labels set by whoever runs the session (`gerdr session tag`, ctx.sessions.tag), e.g.
	// mr=group/repo!12. Gerdr gives them no meaning; they let a coordinator find "the session for this MR" again.
	Tags map[string]string `json:"tags,omitempty"`
	// ReportTo: the session told when this one stops (turn done, waiting for a person, error); see server/report.go.
	// Parent: the session that started this one (an agent running `gerdr session new`, or a panel function it called
	// with `gerdr panel run` that started it). Followed up and down, it's the chain of who handed what to whom, any
	// number of levels deep: a task board's router → its worker → the helper that worker started → …
	Parent   string `json:"parent,omitempty"`
	ReportTo string `json:"reportTo,omitempty"`
	// SkillDirs: folders of extra skills (<dir>/<name>/SKILL.md) this session gets besides the usual ones, e.g. the
	// skills of the Work project that started it. Handed to the adapter as _meta skillRoots on new / resume.
	SkillDirs []string `json:"skillDirs,omitempty"`
	// SystemFile: a file whose text is added to the agent's system prompt, read each time its process (claude) /
	// thread (codex) / model call (native) starts, so whoever writes it changes the instructions without a message
	// in the chat or a new session. Handed to the adapter as _meta systemFile on new / resume / load.
	SystemFile string `json:"systemFile,omitempty"`
	// Project: the Gerdr project (a "space" in the layout) the session was started in, so the project's skill / MCP
	// limit applies from its first turn, before any pane shows it. Where it's shown later wins (Options.Project).
	Project string `json:"project,omitempty"`
	// ArtifactsDir: the folder this session's artifacts go in, when whoever started it chose one (a panel's task:
	// docs/dev/ARTIFACTS.md). Empty = its repository's folder (Options.Artifacts).
	ArtifactsDir string `json:"artifactsDir,omitempty"`
	// Workdir: where the agent works now when it has moved away from Cwd by itself (a worktree: Claude's EnterWorktree,
	// Gerdr Agent's / Codex's enter_worktree; docs/dev/ARCHITECTURE.md "An agent moving itself"), as the
	// adapter reports it (acpx.WorkdirKey); empty when it is in Cwd. Cwd stays the session's home: what it is grouped
	// and matched by, and where the agent is resumed (it moves itself back into the worktree). Saved so the pane
	// header is right after a gerdr restart, before the agent's process is back.
	Workdir string `json:"workdir,omitempty"`
	// Muted: do not disturb for this one conversation — nothing about it notifies the person (the UI's system
	// notifications, the phone App's notices, panel inbox items about it); it still turns unread. The per-session twin
	// of a muted workspace, for a conversation that isn't in one (a panel's always-on secretary: "workspace": "none")
	// or one the person wants quiet in a busy group. Set with `gerdr session mute`, ctx.sessions.start({ muted }) /
	// ctx.sessions.mute.
	Muted bool `json:"muted,omitempty"`
	// SkillUpdates: this session's own choice about being told when its skill files change (skillnote.go); nil =
	// the global setting (Options.SkillUpdates, config.json skillUpdates, on by default). Set with
	// `gerdr session set <session> --skill-updates on|off|default`.
	SkillUpdates *bool `json:"skillUpdates,omitempty"`
	// SkillsSeen: when the skill files were last checked (ms); changes after it are news. 0 = not counting (off, or
	// nothing sent since it came on): the next message only starts the count.
	SkillsSeen int64 `json:"skillsSeen,omitempty"`
	// ContextSent: the agent session id an external ACP agent was last given gerdr's context in (context.go). A new
	// agent session (another id) gets it again.
	ContextSent string `json:"contextSent,omitempty"`
	// Notes: what code left to go in front of the next message, whoever sends it (note.go, ctx.sessions.note).
	Notes []Note `json:"notes,omitempty"`
}

// WorkDir is the directory the agent works in now: what paths it prints are relative to, where `!` commands run.
func (r Record) WorkDir() string {
	if r.Workdir != "" {
		return r.Workdir
	}
	return r.Cwd
}

// ClearedCtx is one context dropped by /clear: its agent session id and what it was called at the time.
type ClearedCtx struct {
	ID    string `json:"id"`
	Title string `json:"title,omitempty"`
	At    int64  `json:"at"`
}

// 会话状态（给侧栏和提示用）。
const (
	StIdle     = "idle"
	StRunning  = "running"
	StWaiting  = "waiting" // 等人：审批 / 提问
	StError    = "error"
	StStarting = "starting"
)

type Session struct {
	h  *Hub
	lf logFile

	optVals map[string]any // the dropdowns' current values last handed out in a Summary (optionsLocked)
	mu      sync.Mutex
	noteMu  sync.Mutex // a message collecting notes waits for an in-flight delivery attempt to settle
	escMu   sync.Mutex // Escape 一次只跑一个：连按几下 Esc 的话，并发的几次会各自把同一句话还回去（输入框里叠好几遍，踩过）
	rec     Record
	events  []*Event
	// loaded: events holds the log. False = it's only on disk (memory.go): idle sessions don't keep their history in
	// memory, every access goes through loadLocked first.
	loaded        bool
	titlePush     sync.Mutex // one pushTitle at a time
	pushedTitle   string     // the name pushTitle gave the agent, until the agent's word of it came
	lastSeq       int64      // Seq of the log's last event, kept while unloaded (Summary.LastSeq)
	stopReason    string     // last turn_end's StopReason, kept while unloaded (Summary.StopReason)
	stopError     string     // last turn_end's Error, kept while unloaded (Summary.StopError)
	lastText      string     // newest non-empty main-agent text stretch (tail), kept while unloaded (Summary.LastText)
	lastChunk     string     // current unbroken agent_message_chunk stretch while streaming
	replyCache    ReplySummary
	replyValid    bool
	replyLocale   i18n.Locale
	lastUse       time.Time // last loadLocked: idle sessions get unloaded (Hub.unloadIdle)
	activePlugins string    // selection loaded by the last successful adapter attachment
	attached      bool      // agent 那边接上了（gerdr 重启后要先 ResumeSession）
	status        string
	running       bool
	catchingUp    bool
	adopting      bool              // 在等 gerdr 重启前没收尾的那一轮（adoptOrphanTurn），CatchUp 别插手
	orphanSince   int64             // 载入时日志里有一轮没收尾：最后一条日志的时间（只在 New 里用一次）
	steering      map[string]string // 正在插的话（msgID → 早到的队列状态），见 SendFrom
	deferred      []*deferredMsg    // slash commands sent mid-turn, waiting for the turn to end (deferred.go)
	// Stop answers at once and finishes in the background (rewind.go Escape): stopping is non-nil, and closed, from
	// the press until the agent has stopped and been rewound; the session reads as idle meanwhile, and Send / Rewind
	// wait for it. stopTurn: the stopped turn hasn't ended at the agent yet; what it still sends is dropped (emit).
	stopping  chan struct{}
	stopTurn  bool
	lastCatch time.Time // 正在从 agent 记录重新载入（CatchUp / Reload），别重入
	lastErr   string
	lastLogin string // lastErr is a failed sign-in: the command that signs the agent in again (acpx.LoginCommandKey)
	modes     *acp.SessionModeState
	config    []acp.SessionConfigOption
	commands  []acp.AvailableCommand
	pending   map[string]*pending
	turnMsg   string // 正在跑的那一轮是哪条消息开的
	// promptGen counts the session/prompt calls of the running turn: a PromptSteer agent ends the earlier prompt as
	// soon as a later one arrives, and only the latest one's answer ends the turn (runTurn).
	promptGen int
	auto      bool // 正在跑的这一轮是 agent 自己开的（后台任务跑完了在汇报），没有 runTurn 在等
	// autoNext：「agent 自己开了一轮」先于上一轮 session/prompt 的响应到了（两条路，顺序不保证）。
	// runTurn 收尾时看到它就直接接上一个 auto 的轮次，不然这一轮在界面上是「闲着」。
	autoNext bool
	autoWake json.RawMessage // what woke that auto turn (acpx.AutoTurnWakeKey), for its turn_start
	// infer: the running auto turn is a guess (inferred.go): an external agent kept sending work with no turn open.
	infer       bool
	inferLast   time.Time
	inferOpen   map[string]bool // external ACP tool calls not reported done yet
	inferTimer  *time.Timer
	agyACP      bool
	agyChildren bool
	agyProbe    func(string) bool // optional local Antigravity run-state lookup
	loading     int               // a session/load is replaying the conversation: its updates are history (inferred.go)
	// closeAfter：会话自己 `gerdr session close` 了自己（用户叫它「做完就关掉 pane」）。当场关会把它正在跑的这一轮
	// （就是发出这条命令的这一轮）掐掉，收尾的话说不出来；所以记下来，这一轮跑完再关（Hub.CloseAfterTurn）
	closeAfter    bool
	tasks         []acpx.Task
	turnStarted   int64                // 这一轮几点开始的（状态行：跑了多久）
	turnMode      string               // the mode at the turn's start (TurnInfo.Mode)
	byPerson      bool                 // the last turn was started (or joined) by a person typing, not by code / an agent
	personSaid    PersonSaid           // the last message a person typed in it (in memory only)
	quiet         bool                 // the last turn was only a /clear (Summary.Quiet)
	turnTokens    int                  // 这一轮输出了多少 token（状态行）
	speed         speedMeter           // output tok/s and first-token time, for the context details (speed.go)
	turnCost      float64              // what the agent reported spending since the last turn_end (emit puts it on the next one)
	turnUse       []acpx.Tokens        // the token reports since the last turn_end, one entry per model (same as turnCost)
	sending       map[string]bool      // 正在处理的 client 消息 id（同一条重发时挡住并发的那次）
	sendState     map[string]bool      // client message ids called off (false) or past the point of no return (true): cancelsend.go
	retryCancel   chan struct{}        // 自动重试正在等：关掉它 = 人按了停止
	prepareCancel context.CancelFunc   // background NewSession in flight (prepareAgent); cancelled on Shutdown / Delete
	shut          bool                 // Hub.Shutdown 关掉的（关了 pane）：这一轮因为进程被杀报的错不算错、不自动重试；再接上时清掉
	shells        map[string]*shellRun // 输入框里 `!命令` 还在跑的（shell.go）
	attachMu      sync.Mutex
	// wmu orders the writes to the log file (flush's appends, rewriteLog's rewrites): taken before mu, held through
	// the IO, which runs outside mu. Without it a rewrite (withdraw, rewind) ran unlocked next to flush and emit,
	// which read and set lf.Flushed under mu: a race, and an append could land in the file just replaced.
	wmu sync.Mutex
	// writing: a write is under way, so events counted as flushed may not be on disk yet: don't unload (memory.go).
	writing int
}

type pending struct {
	kind string // permission | ask
	ch   chan json.RawMessage
	req  json.RawMessage // 原样的请求（GET /api/pending 给外面的程序看）
	at   int64
}

func (s *Session) waitingLocked() string {
	var first *pending
	for _, p := range s.pending {
		if first == nil || p.at < first.at {
			first = p
		}
	}
	if first == nil {
		return ""
	}
	w := acpx.DescribeRequest(first.kind, first.req)
	if n := len(s.pending); n > 1 {
		w += fmt.Sprintf(i18n.S("（还有 %d 个）", " (+%d more)"), n-1)
	}
	return w
}

// waitingKindLocked: the oldest pending request's kind (permission | ask), "" when nothing is pending.
func (s *Session) waitingKindLocked() string {
	var first *pending
	for _, p := range s.pending {
		if first == nil || p.at < first.at {
			first = p
		}
	}
	if first == nil {
		return ""
	}
	return first.kind
}

// PendingReq：一个在等人处理的审批 / 提问（GET /api/pending）。
type PendingReq struct {
	SessionID string          `json:"sessionId"`
	Title     string          `json:"title,omitempty"`
	Agent     string          `json:"agent"`
	Cwd       string          `json:"cwd"`
	ReqID     string          `json:"reqId"`
	Kind      string          `json:"kind"` // permission | ask
	Request   json.RawMessage `json:"request"`
	Summary   string          `json:"summary"` // 一句话（acpx.DescribeRequest）
	At        int64           `json:"at"`      // unix ms
}

// Pending：这个会话里在等人处理的请求，早的在前。
func (s *Session) Pending() []PendingReq {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []PendingReq{}
	for id, p := range s.pending {
		out = append(out, PendingReq{SessionID: s.rec.ID, Title: s.rec.Title, Agent: s.rec.Agent, Cwd: s.rec.Cwd, ReqID: id, Kind: p.kind, Request: p.req, Summary: acpx.DescribeRequest(p.kind, p.req), At: p.at})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At < out[j].At })
	return out
}

func newSession(h *Hub, r Record) *Session {
	return &Session{h: h, rec: r, activePlugins: r.Tags[ext.PluginTag], status: StIdle, pending: map[string]*pending{}, steering: map[string]string{}, loaded: true,
		lf: logFile{Path: filepath.Join(h.opt.Dir, "sessions", r.ID+".jsonl")}}
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// recoverAfterRestart：上次 gerdr 退出时还在跑的那一轮，日志里没有结尾 —— 先补一个「中断」。
// 但那一轮**不一定**真断了：gerdr 被强杀 / 崩溃时来不及杀 claude，claude 只看到 stdin 断了，会把手上这一轮
// 跑完再退（实测：gerdr 重启后它又跑了一分钟，回复写进了自己的记录，gerdr 这边只剩半句 + 「中断」）。
// 所以返回日志里最后一条的时间（没有没收尾的轮次 = 0），由 adoptOrphanTurn 去核对、追回来。
// It works from a scan of the log (scanLog) and appends straight to the file: startup doesn't load any log (memory.go).
func (s *Session) recoverAfterRestart(sc logScan) (openSince int64) {
	var add []*Event
	if sc.open {
		openSince = sc.lastTS
		add = append(add, &Event{Seq: s.h.nextSeqLocked(), TS: now(), Kind: EvTurnEnd, StopReason: "cancelled", Error: i18n.S("Gerdr 重启，这一轮被中断了", "Gerdr restarted and this turn was interrupted")})
	}
	// 还在跑的 `!命令`：进程跟着 gerdr 没了（或者成了没人管的孤儿），补一个结束，卡片别一直转
	for _, id := range sc.shells {
		add = append(add, &Event{Seq: s.h.nextSeqLocked(), TS: now(), Kind: EvShellDone, MessageID: id, Level: "lost"})
	}
	// 没回答的审批 / 提问也一样作废。
	for _, r := range sc.unanswered {
		kind := EvPermissionDone
		if r.Kind == EvAsk {
			kind = EvAskDone
		}
		add = append(add, &Event{Seq: s.h.nextSeqLocked(), TS: now(), Kind: kind, ReqID: r.ReqID, Response: json.RawMessage(`{"cancelled":true}`)})
	}
	s.lastSeq = sc.lastSeq
	s.stopReason = sc.stopReason
	s.stopError = sc.stopError
	s.lastText = sc.lastText
	if sc.open && len(add) > 0 {
		s.stopReason = add[0].StopReason
		s.stopError = add[0].Error
	}
	if len(add) > 0 {
		if err := s.lf.Append(add); err != nil {
			s.h.log.Warn("write session log", "id", s.rec.ID, "err", err)
		}
		s.lastSeq = add[len(add)-1].Seq
	}
	return openSince
}

// nextSeqLocked: nextSeq for a caller holding h.mu, or for startup (load), before anything else runs. Not under a
// session's lock alone: that races nextSeq.
func (h *Hub) nextSeqLocked() int64 {
	h.seq++
	return h.seq
}

// Summary 是侧栏 / 面板一览要的那点东西。
type Summary struct {
	// Only while a change is pending. Empty string means none are loaded.
	ActivePlugins *string `json:"activePlugins,omitempty"`

	Record
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
	// Login: Error is the agent's sign-in failing (expired, never logged in); the shell command that signs it in
	// again, which the page offers to run in a terminal.
	Login string `json:"login,omitempty"`
	// The mode and option dropdowns go out as OptsKey (the lists, fetched from /api/options/<key>: optSets) plus the
	// current values. Hosts on an older Gerdr still send modes / configOptions inline; the page takes either.
	OptsKey   string         `json:"optsKey,omitempty"`
	ModeID    string         `json:"modeId,omitempty"`
	OptValues map[string]any `json:"optValues,omitempty"`
	// Commands goes out as CommandsKey (fetched from /api/commands/<key>, see cmdSets): the list was ~60 KB in every
	// Summary of every session, on every page load and every streamed chunk.
	Commands    []acp.AvailableCommand `json:"-"`
	CommandsKey string                 `json:"commandsKey,omitempty"`
	// CommandsCached：Commands 是借的缓存（这个会话的 agent 进程还没起，用这个 agent 上次报的）。
	// 缓存可能是旧版写的（升级 gerdr 后适配器多接了命令、claude 多了 skill），界面打 / 时照样先把进程起起来拿新的。
	CommandsCached bool         `json:"commandsCached,omitempty"`
	Pending        int          `json:"pending"`
	LastSeq        int64        `json:"lastSeq"`
	Tasks          []acpx.Task  `json:"tasks,omitempty"`
	Turn           *TurnInfo    `json:"turn,omitempty"`    // 在跑的这一轮（没在跑是 nil）
	Context        *ContextInfo `json:"context,omitempty"` // 上下文用量（agent 报过才有）
	Base           string       `json:"base,omitempty"`    // agent 实际是哪一种（变体的底子；界面上按它认图标和功能）
	Branch         string       `json:"branch,omitempty"`  // the git branch checked out where the agent works (WorkDir; pane header)
	// Waiting：在等人处理什么，一句话（最早的那个请求；acpx.DescribeRequest）。会话列表上一眼看得出「问的是什么」，
	// 手环这种只轮列表的不用再逐个去读日志
	Waiting string `json:"waiting,omitempty"`
	// WaitingSince: when the oldest of those requests came in (unix ms), so a watcher can tell "waiting for 20 minutes".
	WaitingSince int64 `json:"waitingSince,omitempty"`
	// WaitingKind: what the oldest of them is — "permission" (a command / edit to approve: only a person may) or "ask"
	// (a question: whoever handed it the work can answer, by sending a message, which answers it).
	WaitingKind string `json:"waitingKind,omitempty"`
	// ByPerson: the last turn came from a person typing in it (Gerdr's UI, `gerdr session send` in a terminal), not
	// from code or another agent. --report-to skips such turns: the person saw the answer, the coordinator needn't.
	ByPerson bool `json:"byPerson,omitempty"`
	// PersonSaid: the last message a person typed in it, and when. A board that follows a worker from outside its chat
	// (the Superagent's activity feed) shows what the user told it there, which it would otherwise never see. Kept in
	// memory only: after a restart it is empty until they type again.
	PersonSaid PersonSaid `json:"personSaid,omitzero"`
	// Quiet: the last turn ended with nothing to read (it was only a /clear: clearOnly) or a person stopped it.
	// Watchers don't announce it as done — a "Done" notification for a /clear the person just typed, or for a turn
	// they cancelled, is noise (user report: a cancelled task said 完成).
	Quiet bool `json:"quiet,omitempty"`
	// StopReason / StopError / LastText: cached from the log so list callers don't have to load every session's
	// full .jsonl from disk (which blew past loadedBudget when a panel listed dozens of active tasks).
	StopReason string `json:"stopReason,omitempty"`
	StopError  string `json:"stopError,omitempty"`
	LastText   string `json:"lastText,omitempty"`
}

type PersonSaid struct {
	Text string `json:"text,omitempty"`
	At   int64  `json:"at,omitempty"`
}

type ContextInfo struct {
	Tokens int `json:"tokens"`
	Window int `json:"window"`
	// Cached: of Tokens, how much the last request read from the prompt cache (absent = unknown).
	Cached *int `json:"cached,omitempty"`
	// CompactAt: compacted by itself at this many tokens; CompactSet: the size set for that, when another number.
	CompactAt  int `json:"compactAt,omitempty"`
	CompactSet int `json:"compactSet,omitempty"`
	// Tps / TtftMs: the model's last measured output speed and first-token time (speed.go; absent = not yet).
	Tps    float64 `json:"tps,omitempty"`
	TtftMs int64   `json:"ttftMs,omitempty"`
	// TpsTurn / TtftTurn: while a turn runs, the value was measured in it (false: still the previous turn's).
	// Both false when idle.
	TpsTurn  bool `json:"tpsTurn,omitempty"`
	TtftTurn bool `json:"ttftTurn,omitempty"`
}

type TurnInfo struct {
	StartedAt    int64 `json:"startedAt"`
	OutputTokens int   `json:"outputTokens"`
	// Mode: the mode this turn really runs under, when a person changed it after the turn started and the agent only
	// applies the change from its next turn (the picker shows the new one), see modeAppliesNow.
	Mode string `json:"mode,omitempty"`
}

func (s *Session) contextLocked() *ContextInfo {
	if s.rec.CtxTokens == 0 || s.rec.CtxWindow == 0 {
		return nil
	}
	c := &ContextInfo{Tokens: s.rec.CtxTokens, Window: s.rec.CtxWindow, Cached: s.rec.CtxCached, CompactAt: s.rec.CtxCompactAt, CompactSet: s.rec.CtxCompactSet, TtftMs: s.speed.ttftMs}
	if s.speed.tps > 0 {
		c.Tps = math.Round(s.speed.tps*10) / 10
	}
	if s.running {
		c.TpsTurn, c.TtftTurn = s.speed.tpsTurn, s.speed.firstSeen
	}
	return c
}

func (s *Session) turnInfoLocked() *TurnInfo {
	if !s.running || s.stopping != nil {
		return nil
	}
	t := &TurnInfo{StartedAt: s.turnStarted, OutputTokens: s.turnTokens}
	if s.modes != nil && s.turnMode != "" && s.turnMode != string(s.modes.CurrentModeId) && !modeAppliesNow(s.h.Base(s.rec.Agent), string(s.modes.CurrentModeId)) {
		t.Mode = s.turnMode
	}
	return t
}

// turnModeLocked: the mode a turn starting now runs under, for TurnInfo.Mode (shown only while a change made after
// the turn started hasn't reached it, modeAppliesNow).
func (s *Session) turnModeLocked() string {
	if s.modes == nil {
		return ""
	}
	return string(s.modes.CurrentModeId)
}

// modeAppliesNow: whether a running turn of this agent switches to mode at once, or only its next turn does.
//   - claude: set_permission_mode reaches the running CLI.
//   - native: judges every tool call against the current mode.
//   - codex: the approval policy and sandbox are fixed per turn by turn/start; a turn/steer carries none. Only
//     full-access takes effect mid-turn: the adapter then accepts every approval codex asks for, which also lets a
//     command the old sandbox refused escalate out of it (agents/codex SetSessionMode).
//
// Asks already on screen are answered by SetMode for a mode that never asks (modeAllowsAll).
//   - external ACP agents may fix the mode when a turn starts: Antigravity (`agy acp`) reports a mode changed mid-turn
//     at once but keeps asking under the old one until its next prompt (measured: set_mode auto on the first ask, the
//     turn's next two commands still asked, the next turn's didn't), so "I set Auto and it still asks" read as Gerdr
//     ignoring the picker. Assume they don't apply it.
func modeAppliesNow(base, mode string) bool {
	switch base {
	case "claude", "native":
		return true
	case "codex":
		return mode == "full-access"
	}
	return gerdrFullAccess(base, mode) // Gerdr answers the asks itself, from the next one on
}

// Shut: the session was shut down (Hub.Shutdown: its pane closed, `gerdr session close`) and not attached again
// since. Its record stays; nothing of it runs until someone sends to it.
func (s *Session) Shut() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.shut && !s.attached
}

func (s *Session) Summary() Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	last := s.lastSeq
	if n := len(s.events); s.loaded && n > 0 {
		last = s.events[n-1].Seq
	}
	cmds, cached := s.commands, false
	if len(cmds) == 0 && s.h.cmds != nil {
		cached = true
		cmds = s.h.cmds.get(s.rec.Agent) // 这个会话的进程还没起：用这个 agent 上次报的
		if len(cmds) == 0 {
			cmds = s.h.cmds.get(s.h.Base(s.rec.Agent)) // 新建的变体还没报过：先借原版的
		}
	}
	modes, config, modeID, values := s.optionsLocked()
	var actual *string
	if loaded := s.activePlugins; loaded != s.rec.Tags[ext.PluginTag] {
		actual = &loaded
	}
	return Summary{Record: s.rec, ActivePlugins: actual, Status: s.status, Error: s.lastErr, Login: s.loginLocked(), OptsKey: s.h.optSets.key(modes, config), ModeID: modeID, OptValues: values, Commands: cmds, CommandsKey: s.h.cmdSets.key(cmds), CommandsCached: cached && len(cmds) > 0, Pending: len(s.pending), LastSeq: last, Tasks: s.tasks, Turn: s.turnInfoLocked(), Context: s.contextLocked(), Base: s.h.Base(s.rec.Agent), Branch: gitBranch(s.rec.WorkDir()), Waiting: s.waitingLocked(), WaitingSince: s.waitingSinceLocked(), WaitingKind: s.waitingKindLocked(), ByPerson: s.byPerson, PersonSaid: s.personSaid, Quiet: s.quiet, StopReason: s.stopReason, StopError: s.stopError, LastText: s.lastText}
}

func (s *Session) waitingSinceLocked() int64 {
	var at int64
	for _, p := range s.pending {
		if at == 0 || p.at < at {
			at = p.at
		}
	}
	return at
}

func (s *Session) ID() string { return s.rec.ID }

// Record is a copy of the session's record as it is now.
func (s *Session) Record() Record {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rec
}

// Events 返回整份日志的拷贝。
func (s *Session) Events() []*Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	out := make([]*Event, len(s.events))
	copy(out, s.events)
	return out
}

// emit 记一条日志并广播（流式片段并进上一条还没落盘的，见 chatlog.Add）。
// While a stopped turn winds down at the agent (stopTurn), what it still sends is dropped: the person already saw it
// stop, and a rolled-back turn is already gone from the log (Escape).
func (s *Session) emit(e *Event) {
	switch e.Kind {
	case EvUpdate, EvTurnEnd, EvPermission, EvPermissionDone, EvAsk, EvAskDone, EvSteerState:
		s.mu.Lock()
		drop := s.stopTurn
		s.mu.Unlock()
		if drop {
			return
		}
	}
	s.record(e)
}

// record is emit without the stopped-turn filter.
func (s *Session) record(e *Event) {
	e.Seq = s.h.nextSeq()
	e.TS = now()
	var use []acpx.Tokens
	if e.Kind == EvTurnEnd {
		// The cost and token reports that came in since the last turn ended (the agent sends its turn's before the
		// turn ends: acp-go-sdk processes notifications before the response that follows them)
		s.mu.Lock()
		e.CostUSD, s.turnCost = s.turnCost, 0
		use, s.turnUse = s.turnUse, nil
		s.mu.Unlock()
	}
	if s.h.opt.Dir != "" {
		e = s.h.slim(e) // pasted images go to blobs/ before the event is kept (memory.go)
	}
	s.mu.Lock()
	s.loadLocked()
	s.events, _ = chatlog.Add(s.events, s.lf.Flushed, e)
	s.noteEventLocked(e)
	s.rec.UpdatedAt = e.TS
	s.mu.Unlock()
	s.h.broadcastEvents(s.rec.ID, []*Event{e}, false)
	if e.Kind == EvTurnEnd {
		s.mu.Lock()
		r := TurnRecord{TS: e.TS, SessionID: s.rec.ID, Agent: s.rec.Agent, Base: s.h.Base(s.rec.Agent), Cwd: s.rec.Cwd, StopReason: e.StopReason, Auto: e.Auto,
			DurationMs: e.DurationMs, OutputTokens: e.OutputTokens, CostUSD: e.CostUSD, Tokens: use}
		s.mu.Unlock()
		s.h.recordTurn(r)
	}
}

// noteEventLocked keeps the lightweight summary fields (StopReason, StopError, LastText) current as events arrive,
// so listing sessions never has to load their full logs back from disk.
func (s *Session) noteEventLocked(e *Event) {
	s.replyValid = false
	switch e.Kind {
	case EvTurnStart:
		s.stopReason, s.stopError, s.lastChunk = "", "", ""
	case EvTurnEnd:
		s.stopReason, s.stopError, s.lastChunk = e.StopReason, e.Error, ""
	case EvUser, EvAsk, EvPermission:
		s.lastChunk = ""
	case EvUpdate:
		if bytes.Contains(e.Update, []byte(`"agent_message_chunk"`)) || bytes.Contains(e.Update, []byte(`"tool_call"`)) {
			switch kind, text := extractAgentChunk(e.Update); kind {
			case "agent_message_chunk":
				s.lastChunk += text
				if len(s.lastChunk) > 4096 {
					s.lastChunk = tailText(s.lastChunk, 1000)
				}
				if t := tailText(s.lastChunk, 500); t != "" {
					s.lastText = t
				}
			case "tool_call":
				s.lastChunk = ""
			}
		}
	}
}

// flush 把还没落盘的日志写下去。force=false 时最后一条流式片段先不写（它可能还会长）。
func (s *Session) flush(force bool) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if s.h.closed.Load() {
		return // the hub is closed: its directory may be gone (Hub.Close)
	}
	s.mu.Lock()
	if !s.loaded {
		s.mu.Unlock()
		return
	}
	n := len(s.events)
	if !force && n > 0 && s.events[n-1].Kind == EvUpdate {
		if chatlog.IsChunk(s.events[n-1].Update) {
			n--
		}
	}
	if n <= s.lf.Flushed {
		s.mu.Unlock()
		return
	}
	batch := append([]*Event(nil), s.events[s.lf.Flushed:n]...)
	from := s.lf.Flushed
	s.lf.Flushed = n
	s.writing++
	s.mu.Unlock()
	err := s.lf.Append(batch)
	s.mu.Lock()
	s.writing--
	if err != nil {
		s.h.log.Warn("write session log", "id", s.rec.ID, "err", err)
		if s.lf.Flushed == n {
			s.lf.Flushed = from
		}
	}
	s.mu.Unlock()
}

// rewriteLog replaces the log file with the events after edit (run under mu, may be nil) changed them, and returns
// them. The file is written outside mu (a long log takes tens of ms), with the events already counted as flushed so
// emit doesn't merge a chunk into one being written; events emitted meanwhile go after them with the next flush.
func (s *Session) rewriteLog(edit func()) []*Event {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	s.mu.Lock()
	s.loadLocked()
	written := s.events[:s.lf.Flushed]
	if edit != nil {
		edit()
		s.replyValid = false
	}
	all := append([]*Event(nil), s.events...)
	s.lf.Flushed = len(all)
	s.writing++
	s.mu.Unlock()
	err := s.lf.ReplaceTail(written, all)
	s.mu.Lock()
	s.writing--
	s.mu.Unlock()
	if err != nil {
		s.h.log.Warn("rewrite log", "id", s.rec.ID, "err", err)
	}
	return all
}

func (s *Session) setStatus() {
	s.mu.Lock()
	st := StIdle
	switch {
	case s.stopping != nil: // stopped as far as the person is concerned (Escape)
	case len(s.pending) > 0:
		st = StWaiting
	case s.running:
		st = StRunning
	case s.lastErr != "":
		st = StError
	}
	changed := st != s.status
	s.status = st
	s.mu.Unlock()
	if changed {
		s.h.broadcastSession(s)
	}
}

// ensureAttached：gerdr 重启后（或 agent 进程换过之后）先把会话接回 agent 那边。
func (s *Session) ensureAttached(ctx context.Context) (*agenthost.Host, error) {
	s.attachMu.Lock()
	defer s.attachMu.Unlock()
	return s.attach(ctx)
}

func (s *Session) cancelPrepare() {
	s.mu.Lock()
	s.shut = true
	cancel := s.prepareCancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *Session) prepareAgent() {
	// Match createSession / send's 2-minute budget: an external ACP host has up to 60s to start and initialize,
	// followed by session/new plus mode / config setup.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	s.mu.Lock()
	if s.shut {
		s.mu.Unlock()
		cancel()
		return
	}
	s.prepareCancel = cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		s.prepareCancel = nil
		s.mu.Unlock()
	}()
	s.attachMu.Lock()
	defer s.attachMu.Unlock()
	s.mu.Lock()
	pending := !s.shut && !s.attached && s.rec.AgentSessionID == ""
	s.mu.Unlock()
	if pending {
		if _, err := s.attach(ctx); err != nil && ctx.Err() == nil {
			// A failed warm-up leaves the empty conversation usable. Sending retries with the send's own context.
			s.h.log.Warn("prepare agent session", "session", s.ID(), "err", err)
		}
	}
}

// attach is called with attachMu held, by the first send, a background start, or a reconnect.
func (s *Session) attach(ctx context.Context) (*agenthost.Host, error) {
	c, err := s.h.host(ctx, s.rec.Agent)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	attached := s.attached
	rec := s.rec
	// The adapters retain metadata from attachment. A tag change alone would
	// update the title bar but leave the old skills, MCP and prompt in use.
	refresh := s.activePlugins != rec.Tags[ext.PluginTag] && !s.running && s.stopping == nil && len(s.pending) == 0
	if refresh {
		for _, task := range s.tasks {
			if task.Status == "running" {
				refresh = false
				break
			}
		}
	}
	s.mu.Unlock()
	if attached {
		if !refresh {
			return c, nil
		}
		// Close only the idle adapter session. Hub.Shutdown also closes shells,
		// reports the session ended and cancels work. Native refreshes in-place.
		if s.h.Base(rec.Agent) != "native" {
			if _, err := c.Conn.CloseSession(ctx, acp.CloseSessionRequest{SessionId: acp.SessionId(rec.AgentSessionID)}); err != nil {
				return nil, fmt.Errorf(i18n.S("重新加载插件失败：%s", "reloading plugins failed: %s"), errText(err))
			}
		}
		s.mu.Lock()
		s.attached = false
		s.mu.Unlock()
	}
	meta := map[string]any{}
	if rec.Mode != "" {
		meta["mode"] = rec.Mode
	}
	for k, v := range rec.Config {
		meta[k] = v
	}
	if rec.Fork != nil {
		meta["fork"] = rec.Fork
	}
	s.h.extMeta(rec, meta)
	if rec.AgentSessionID == "" {
		res, err := c.Conn.NewSession(ctx, acp.NewSessionRequest{Cwd: rec.Cwd, McpServers: s.h.mcpFor(rec), Meta: acpx.Meta(meta)})
		if err != nil {
			return nil, fmt.Errorf(i18n.S("启动会话失败：%s", "starting the session failed: %s"), errText(err))
		}
		s.h.rekey(s, string(res.SessionId))
		s.mu.Lock()
		s.attached, s.shut, s.activePlugins = true, false, rec.Tags[ext.PluginTag]
		s.modes, s.config = s.h.withFullAccess(rec.Agent, res.Modes), res.ConfigOptions
		s.h.learnOptions(rec.Agent, s.modes, s.config, meta)
		s.mu.Unlock()
		if ctx.Err() == nil {
			s.applyMode(ctx, c, rec.Mode)
			s.applyConfig(ctx, c, rec.Config)
		}
		s.syncRecFromState()
		s.h.saveIndex()
		s.h.broadcastSession(s)
		return c, nil
	}
	s.beginLoading()
	res, err := c.Conn.ResumeSession(ctx, acp.ResumeSessionRequest{SessionId: acp.SessionId(rec.AgentSessionID), Cwd: rec.Cwd, McpServers: s.h.mcpFor(rec), Meta: acpx.Meta(meta)})
	s.endLoading()
	if err != nil {
		// A session whose agent side was never spoken to is usually not on disk at all (claude and codex both write
		// on the first message), so it can't be reattached: start a fresh agent session in its place, which nobody
		// can tell apart.
		if !s.agentHeardUser() {
			nres, nerr := c.Conn.NewSession(ctx, acp.NewSessionRequest{Cwd: rec.Cwd, McpServers: s.h.mcpFor(rec), Meta: acpx.Meta(meta)})
			if nerr == nil {
				s.h.rekey(s, string(nres.SessionId))
				s.mu.Lock()
				s.attached, s.shut, s.activePlugins = true, false, rec.Tags[ext.PluginTag]
				s.modes, s.config = s.h.withFullAccess(rec.Agent, nres.Modes), nres.ConfigOptions
				s.h.learnOptions(s.rec.Agent, s.modes, s.config, nil)
				s.mu.Unlock()
				s.applyMode(ctx, c, rec.Mode)
				s.syncRecFromState()
				s.h.broadcastSession(s)
				return c, nil
			}
		}
		return nil, fmt.Errorf(i18n.S("接回会话失败：%s", "reattaching the session failed: %s"), errText(err))
	}
	s.mu.Lock()
	s.attached, s.shut, s.activePlugins = true, false, rec.Tags[ext.PluginTag]
	s.modes, s.config = s.h.withFullAccess(rec.Agent, res.Modes), res.ConfigOptions
	s.h.learnOptions(s.rec.Agent, s.modes, s.config, nil)
	s.mu.Unlock()
	s.applyMode(ctx, c, rec.Mode)
	s.syncRecFromState()
	s.h.broadcastSession(s)
	return c, nil
}

// agentHeardUser: whether this session's agent session has been sent a message. Only what comes after the last
// handoff notice counts: a handoff (switching agent, importing a Code conversation into a panel) starts a new agent
// session under a copy of the old log, and that copy's user messages never reached it. Counting them left an
// imported conversation that was reopened before anyone wrote in it stuck on "no rollout found" (codex) instead of
// getting a fresh agent session; the handoff block still carries the copy on the next message.
func (s *Session) agentHeardUser() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	for i := len(s.events) - 1; i >= 0; i-- {
		e := s.events[i]
		if e.Kind == EvNotice && e.Level == handoffLevel {
			return false
		}
		if e.Kind == EvUser {
			return true
		}
		if _, ok := userChunkHead(e); ok {
			return true
		}
	}
	return false
}

// syncRecFromState 把当前模式 / 配置记进 Record（下次接回时原样带上）。
// optionsLocked: the mode / option lists for this session's dropdowns and their current values. Until it is attached
// to its agent it has none of its own: the lists are the ones this kind of agent last reported (optCache, shared, not
// to be edited) and the current values are its own record's.
func (s *Session) optionsLocked() (modes []acp.SessionMode, config []acp.SessionConfigOption, modeID string, values map[string]any) {
	var cached agentOpts
	if (s.modes == nil || len(s.config) == 0) && s.h.opts != nil {
		key := s.rec.Agent
		var ok bool
		if cached, ok = s.h.opts.shared(key); !ok {
			key = s.h.Base(s.rec.Agent)
			cached, _ = s.h.opts.shared(key)
		}
		cached.Modes = s.h.cachedFullAccess(key, cached.Modes)
	}
	switch {
	case s.modes != nil:
		modes, modeID = s.modes.AvailableModes, string(s.modes.CurrentModeId)
	case cached.Modes != nil:
		modes, modeID = cached.Modes.AvailableModes, string(cached.Modes.CurrentModeId)
		if s.rec.Mode != "" {
			modeID = s.rec.Mode
		}
	}
	own := len(s.config) > 0
	config = s.config
	if !own {
		config = cached.Config
	}
	// value: an option's id and current value (a select's string or a toggle's bool); ok false for other kinds
	value := func(c acp.SessionConfigOption) (id, str string, b, isBool, ok bool) {
		switch {
		case c.Select != nil:
			cur := string(c.Select.CurrentValue)
			// The record's value, for a session not attached yet. Empty = never picked, the agent's default (old
			// versions stored "auto" as empty): keep the cached actual value then
			if r, ok := s.rec.Config[string(c.Select.Id)]; !own && ok && r != "" {
				cur = r
			}
			return string(c.Select.Id), cur, false, false, true
		case c.Boolean != nil:
			return string(c.Boolean.Id), "", c.Boolean.CurrentValue, true, true
		}
		return "", "", false, false, false
	}
	// The same map as last time while nothing changed: every session list builds every Summary, and a fresh map
	// for each was most of what a list allocated. Handed out read-only (marshalled); a change makes a new one.
	if same := s.optVals != nil; same {
		n := 0
		for _, c := range config {
			id, str, b, isBool, ok := value(c)
			if !ok {
				continue
			}
			n++
			old, found := s.optVals[id]
			if isBool {
				same = found && old == any(b) // comparing with a bool doesn't allocate
			} else {
				os, isStr := old.(string)
				same = found && isStr && os == str
			}
			if !same {
				break
			}
		}
		if same && n == len(s.optVals) {
			return modes, config, modeID, s.optVals
		}
	}
	for _, c := range config {
		if id, str, b, isBool, ok := value(c); ok {
			if values == nil {
				values = map[string]any{}
			}
			if isBool {
				values[id] = b
			} else {
				values[id] = str
			}
		}
	}
	s.optVals = values
	return modes, config, modeID, values
}

func (s *Session) syncRecFromState() {
	s.mu.Lock()
	if s.modes != nil {
		s.rec.Mode = string(s.modes.CurrentModeId)
	}
	if len(s.config) > 0 {
		if s.rec.Config == nil {
			s.rec.Config = map[string]string{}
		}
		for _, o := range s.config {
			if o.Select != nil {
				s.rec.Config[string(o.Select.Id)] = string(o.Select.CurrentValue)
			}
		}
	}
	s.mu.Unlock()
}

// ---- 设置 ----

func (s *Session) SetMode(ctx context.Context, mode string) error {
	c, err := s.ensureAttached(ctx)
	if err != nil {
		return err
	}
	// claude 会把模式 / 模型的变化写进记录文件：是我们改的，别让下次打开时当成「别处聊过」（CatchUp）
	defer func() { go s.markSynced(2 * time.Second) }()
	// Gerdr's own full access never reaches the agent (it keeps its mode, Gerdr answers its asks); leaving it does.
	if !gerdrFullAccess(s.h.Base(s.rec.Agent), mode) {
		if _, err := c.Conn.SetSessionMode(ctx, acp.SetSessionModeRequest{SessionId: acp.SessionId(s.agentSID()), ModeId: acp.SessionModeId(mode)}); err != nil {
			return err
		}
	}
	s.mu.Lock()
	if s.modes != nil {
		s.modes.CurrentModeId = acp.SessionModeId(mode)
	}
	s.mu.Unlock()
	if modeAllowsAll(s.h.Base(s.rec.Agent), mode) {
		s.allowOpenAsks()
	}
	s.syncRecFromState()
	s.h.saveIndex()
	s.h.broadcastSession(s)
	return nil
}

// modeAllowsAll: mode never asks. Switching to it answers the asks already on screen: neither claude's CLI nor
// codex looks at an ask it has sent again, so a command waiting for approval kept waiting after the person picked
// "never ask".
func modeAllowsAll(base, mode string) bool {
	switch base {
	case "claude", "native":
		return mode == "bypassPermissions"
	case "codex":
		return mode == "full-access"
	}
	return gerdrFullAccess(base, mode)
}

// allowOpenAsks answers the open permission requests with their allow-once option. A plan's "ready to code?"
// (switch_mode) is a question about the plan, not a permission, and stays.
func (s *Session) allowOpenAsks() {
	type open struct {
		id  string
		req json.RawMessage
	}
	var asks []open
	s.mu.Lock()
	for id, p := range s.pending {
		if p.kind == "permission" {
			asks = append(asks, open{id, p.req})
		}
	}
	s.mu.Unlock()
	for _, a := range asks {
		var req acp.RequestPermissionRequest
		if json.Unmarshal(a.req, &req) != nil {
			continue
		}
		if opt := allowOption(req); opt != "" {
			resp, _ := json.Marshal(map[string]any{"optionId": opt})
			_ = s.Answer(a.id, resp) // already answered meanwhile: nothing to do
		}
	}
}

func (s *Session) SetConfig(ctx context.Context, id, value string) error {
	c, err := s.ensureAttached(ctx)
	if err != nil {
		return err
	}
	// claude 会把模式 / 模型的变化写进记录文件：是我们改的，别让下次打开时当成「别处聊过」（CatchUp）
	defer func() { go s.markSynced(2 * time.Second) }()
	if err := s.setAgentConfig(ctx, c, id, value); err != nil {
		return err
	}
	s.syncRecFromState()
	s.h.saveIndex()
	s.h.broadcastSession(s)
	return nil
}

func (s *Session) setAgentConfig(ctx context.Context, c *agenthost.Host, id, value string) error {
	res, err := c.Conn.SetSessionConfigOption(ctx, acp.SetSessionConfigOptionRequest{ValueId: &acp.SetSessionConfigOptionValueId{
		SessionId: acp.SessionId(s.agentSID()), ConfigId: acp.SessionConfigId(id), Value: acp.SessionConfigValueId(value),
	}})
	if err != nil {
		return err
	}
	s.mu.Lock()
	if len(res.ConfigOptions) > 0 {
		s.config = res.ConfigOptions
		s.h.learnOptions(s.rec.Agent, s.modes, s.config, nil)
	} else {
		// Taken, but the agent has no list to answer with yet (claude before its first process since Gerdr started):
		// what is shown then is the record's value (optionsLocked), which would stay the old one
		if s.rec.Config == nil {
			s.rec.Config = map[string]string{}
		}
		s.rec.Config[id] = value
	}
	s.mu.Unlock()
	return nil
}

// Rename: a person's (or an agent's, `gerdr session rename`) name for the session. fixed = its name for good, as one
// given at start (Record.TitleFixed): kept through /clear. Otherwise a fixed name stays fixed under the new title.
// An empty title hands naming back to auto-naming. The agent's own name for it follows (pushTitle), so its /resume list
// and Gerdr don't say two things.
func (s *Session) Rename(title string, fixed bool) {
	s.mu.Lock()
	s.rec.Title = strings.TrimSpace(title)
	s.rec.CustomTitle = s.rec.Title != ""
	s.rec.TitleFixed = (s.rec.TitleFixed || fixed) && s.rec.CustomTitle
	push := s.rec.CustomTitle && s.rec.AgentSessionID != "" && builtinAgent(s.h.Base(s.rec.Agent))
	s.mu.Unlock()
	s.h.saveIndex()
	s.h.broadcastSession(s)
	if push {
		go s.pushTitle()
	}
}

// pushTitle gives the agent the name the person set here. In the background and best effort: an agent that can't take
// it now (nothing written yet) keeps its old name, which AgentTitle then keeps from coming back over this one.
func (s *Session) pushTitle() {
	s.titlePush.Lock() // in order; each sends the name as it is by then
	defer s.titlePush.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s.mu.Lock()
	agent, sid, cwd, title := s.rec.Agent, s.rec.AgentSessionID, s.rec.Cwd, s.rec.Title
	if !s.rec.CustomTitle || sid == "" {
		s.mu.Unlock()
		return
	}
	s.pushedTitle = title // before asking: the agent's word of it can come before the answer
	s.mu.Unlock()
	c, err := s.h.host(ctx, agent)
	if err == nil {
		_, err = agenthost.Call[map[string]any](ctx, c, acpx.MethodRename, acpx.RenameRequest{SessionId: acp.SessionId(sid), Cwd: cwd, Title: title})
	}
	s.mu.Lock()
	if err != nil {
		s.pushedTitle = ""
	} else {
		s.rec.AgentTitle = title
	}
	s.mu.Unlock()
	if err != nil {
		s.h.log.Info("agent's session name not changed", "session", s.ID(), "err", err)
		return
	}
	s.h.saveIndex()
}

func (s *Session) close(ctx context.Context) {
	_ = s.Cancel(ctx)
	s.stopShells()
	s.mu.Lock()
	for id, p := range s.pending {
		close(p.ch)
		delete(s.pending, id)
	}
	attached := s.attached
	sid := s.rec.AgentSessionID
	s.mu.Unlock()
	if attached {
		if c, err := s.h.host(ctx, s.rec.Agent); err == nil {
			_, _ = c.Conn.CloseSession(ctx, acp.CloseSessionRequest{SessionId: acp.SessionId(sid)})
		}
	}
	s.endInferred()
}

func (s *Session) heldElsewhere(ctx context.Context, c *agenthost.Host) []acpx.Holder {
	s.mu.Lock()
	sid := s.rec.AgentSessionID
	s.mu.Unlock()
	res, err := agenthost.Call[acpx.HoldersResponse](ctx, c, acpx.MethodHolders, acpx.HoldersRequest{SessionId: acp.SessionId(sid)})
	if err != nil {
		return nil // 不支持的 agent（codex、外部 agent）= 没法判断，照常发
	}
	return res.Holders
}

// Takeover：处理「别处开着」。fork 之后 agent 那边是一个新会话（rekey）；对话日志在 gerdr 这边照旧连着。
func (s *Session) Takeover(ctx context.Context, action string) error {
	// 不先接回会话：codex 那种情况正是接不回来（别处占着），直接拿 agent 会话 id 去 fork
	c, err := s.h.host(ctx, s.rec.Agent)
	if err != nil {
		return err
	}
	s.mu.Lock()
	sid := s.rec.AgentSessionID
	s.mu.Unlock()
	res, err := agenthost.Call[acpx.TakeoverResponse](ctx, c, acpx.MethodTakeover, acpx.TakeoverRequest{SessionId: acp.SessionId(sid), Action: action})
	if err != nil {
		return fmt.Errorf(i18n.S("处理失败：%s", "failed: %s"), errText(err))
	}
	if res.SessionId != "" && string(res.SessionId) != sid {
		s.h.rekey(s, string(res.SessionId))
		s.mu.Lock()
		s.rec.GerdrOnly = true // the copy lives only here (the notice below says so)
		s.mu.Unlock()
		s.h.saveIndex()
		s.emit(&Event{Kind: EvNotice, Level: "info", Text: i18n.S("另起了一份接着聊：从这里往下只在 Gerdr 里，别处那个会话不受影响", "Forked into a new copy: from here on it lives only in Gerdr; the session elsewhere is unaffected")})
	}
	return nil
}

// loginLocked: the sign-in command for the last error, while that error stands (the places that clear lastErr
// don't each clear lastLogin).
func (s *Session) loginLocked() string {
	if s.lastErr == "" {
		return ""
	}
	return s.lastLogin
}
