// Package codex is the ACP adapter for Codex: an ACP agent on top, `codex app-server`'s JSON-RPC (stdio)
// underneath. Modelled on agentclientprotocol/codex-acp (TypeScript), only the parts gerdr uses. Other programs can
// embed it; see agents/EMBEDDING.md.
//
// Process model: **one app-server for all sessions** (it handles many threads), about 50MB resident. The ACP
// sessionId is codex's threadId.
package codex

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/rpcline"
	"github.com/gerdr-dev/gerdr/sysenv"
	"github.com/gerdr-dev/gerdr/worktree"
)

const (
	modeAsk      = "ask"
	modeAuto     = "auto"
	modeReadOnly = "read-only"
	modeFull     = "full-access"
)

var modes = []acp.SessionMode{
	{Id: modeAsk, Name: "Ask", Description: acp.Ptr(i18n.S("除了明显安全的读操作，每条命令都问你", "Asks before every command except clearly safe reads"))},
	{Id: modeAuto, Name: "Auto", Description: acp.Ptr(i18n.S("工作区内随便改、随便跑；越界（联网、写工作区外）才问", "Edits and runs freely in the workspace; asks only to go beyond it (network, writing outside)"))},
	{Id: modeReadOnly, Name: "Read only", Description: acp.Ptr(i18n.S("只读，不改文件", "Read-only: no file edits"))},
	{Id: modeFull, Name: "Full access", Description: acp.Ptr(i18n.S("不问、不设沙箱", "Never asks, no sandbox"))},
}

// SessionModes is available before app-server starts. The hub uses it for an empty conversation's mode picker.
func SessionModes(mode string) *acp.SessionModeState {
	if mode == "" {
		mode = modeAuto
	}
	return &acp.SessionModeState{AvailableModes: modes, CurrentModeId: acp.SessionModeId(mode)}
}

// commands：app-server 不报斜杠命令（那是 TUI 的东西），我们接了哪几个就报哪几个。
// 名字和描述照 claude 的同名命令：两边都有的常用命令在界面上用起来一样（/new 是界面上 /clear 的别名）。
var commands = []acp.AvailableCommand{
	{Name: "clear", Description: i18n.S("清空上下文：另起一段新对话，之前说过的不再带上", "Clear the context: start a fresh conversation, leaving earlier messages behind")},
	{Name: "compact", Description: i18n.S("压缩上下文：把之前的对话总结成摘要，腾出上下文空间", "Compact the context: summarize the conversation so far to free up space")},
}

// slashCommand 认「整条消息就是一个 /命令」：只有一段文字、没有图片，去掉首尾空白后是 /名字。
func slashCommand(blocks []acp.ContentBlock) string {
	if len(blocks) != 1 || blocks[0].Text == nil {
		return ""
	}
	t := strings.TrimSpace(blocks[0].Text.Text)
	for _, c := range commands {
		if t == "/"+c.Name {
			return c.Name
		}
	}
	return ""
}

func (a *Agent) announceCommands(sid string) {
	a.send(context.Background(), sid, acp.SessionUpdate{AvailableCommandsUpdate: &acp.SessionAvailableCommandsUpdate{AvailableCommands: commands}})
}

type Agent struct {
	log  *slog.Logger
	conn *acp.AgentSideConnection

	mu  sync.Mutex
	rpc *rpcline.Conn
	cmd *exec.Cmd
	// bin is the executable the running app-server was started from, and its identity then; retired is set when we
	// replace that process on purpose (binChanged), so its exit doesn't fail the turns of its successor.
	bin      binID
	binSeen  time.Time
	retired  *atomic.Bool
	sessions map[string]*session
	models   []modelInfo
	modelsAt time.Time // when models was fetched; see modelsTTL
	ext      Ext
	opts     Options
	// attachMu: one thread attaches at a time, from its config (Ext.Config sets skills/extraRoots, which is the
	// whole app-server's setting) to thread/start | thread/resume. Two at once (different projects or panels)
	// could otherwise start one with the other's skill folders.
	attachMu sync.Mutex
	// wake: this codex can wake the main agent when a sub-agent finishes, turned on for our threads (wake.go)
	wake atomic.Bool
}

// Options：「另一个 codex」（设置里配的变体）用的。Bin 换可执行文件，Args 追加在 app-server 后面，
// Env（KEY=VALUE）盖在继承来的环境上 —— 换账号一般是 CODEX_HOME（登录态、会话记录都在那个目录）或 OPENAI_API_KEY。
type Options struct {
	Bin  string
	Args []string
	Env  []string
	// Prompt：角色（设置 → Agent）追加的指令，跟在 developerInstructions 后面。
	Prompt string

	// For programs embedding the adapter (gerdr leaves these zero):

	// NoGUIHint drops gerdr's GUI hint (and the progress-notes line) from developerInstructions.
	NoGUIHint bool
	// NoWorktree leaves out the enter_worktree / exit_worktree tools (worktree.go).
	NoWorktree bool
	// AppendPrompt adds per-session text to the thread's developerInstructions (codex's own system-level
	// instructions; no need to prepend them to the first message), after Prompt. sessionID is "" when the thread
	// is being created; meta is session/new's _meta (or resume / load's).
	AppendPrompt func(sessionID, cwd string, meta map[string]any) string
	// SessionEnv adds environment variables (K=V) to the commands a session runs. One app-server serves every
	// session, so they go in as the thread's shell_environment_policy.set (replacing one in config.toml).
	SessionEnv func(sessionID string, meta map[string]any) []string
	// StrictMCP: only the mcpServers passed in session/new (or resume / load); every server in the user's
	// ~/.codex/config.toml is turned off for the thread. Either way the client's servers are added
	// (stdio and streamable HTTP; codex has no legacy SSE).
	StrictMCP bool
	// Network gives the workspace-write sandbox (the ask and auto modes) network access.
	Network bool
	// NoApprovals: codex never asks (approval policy "never"); what the sandbox doesn't allow fails instead.
	// With mode auto + Network: workspace-write, network on, no questions.
	NoApprovals bool
	// Routes: an API address served locally instead (route.go). Checked before each turn: when its answer for a
	// thread changes, the thread is reloaded with the new address, like an Ext change.
	Routes Routes
}

// Ext is where skills and MCP servers come from besides codex's own configuration (gerdr's settings).
type Ext interface {
	// Fingerprint changes when the settings for a thread (its _meta: the project it's in, acpx.SkillRoots) do; the
	// thread is re-attached with the new config before its next turn.
	Fingerprint(meta map[string]any) string
	// Config is the thread/start | thread/resume config override for cwd. rpc reaches the app-server (for
	// skills/list, skills/extraRoots/set…). meta: the thread's _meta (extra skill folders: acpx.SkillRoots, set as
	// extra roots right before it attaches).
	Config(ctx context.Context, rpc *rpcline.Conn, cwd string, meta map[string]any, log *slog.Logger) map[string]any
}

type session struct {
	id  string
	cwd string

	mu     sync.Mutex
	mode   string
	model  string
	effort string

	turnID   string          // 正在跑的那一轮；空 = 闲着
	turnDone chan turnResult // Prompt 在等的那一轮的结果
	tail     turnTail
	resuming string // ID of the completed turn whose unanswered steer is being picked up
	// compacts：`/compact` 那条消息 → 它跑出来的那一轮。压缩那一轮里没有 userMessage，
	// 按 clientId 找不回来（findTurn），回退到它头上只能靠这张表。只在内存里：
	// gerdr 重启之后回退到那条 /compact 会报找不到（回退到更早的消息不受影响）。
	compacts map[string]string
	ready    chan struct{}   // closed once the thread is resumed on a restarted app-server (client); nil = nothing pending
	extFP    string          // 接上 thread 时 skill / MCP 设置的指纹；对不上下一轮前重接
	meta     map[string]any  // session/new's _meta (Options.AppendPrompt / SessionEnv)
	mcp      []acp.McpServer // session/new's mcpServers

	tasks map[string]*acpx.Task // 子 agent（subagents.go），key 是子 thread id
	// auto: the running turn is one codex started by itself (a sub-agent woke it, wake.go), not a session/prompt.
	// woke: the sub-agent that finished last, told to the hub when the turn it wakes starts.
	auto bool
	woke *acpx.Wake
	tok  acpx.TokenMeter // 这一轮输出了多少 token（状态行）；按请求分，req 是当前这次请求的编号
	req  int
	// reqStarted: a ProgressStart went out for request req (its first reasoning / message item began)
	reqStarted bool
	sub        *subInfo // 非空 = 这是某个子 agent 的伪会话，update 改挂到主会话下（subagents.go）
	items      map[string]*itemState
	roll       *rollTail // code-mode exec / wait cards read from the rollout (codemode.go)
	cancel     bool
	errMsg     string
}

type turnResult struct {
	id     string
	status string
	err    *turnError
}

// itemState 记一个 item 在流式期间攒下来的东西。
type itemState struct {
	sawDelta bool
	output   strings.Builder
	lastPush time.Time
	title    string
}

// New：e 管 skill / MCP 从哪来（nil = 全用 codex 自己的）。
func New(log *slog.Logger, e Ext) *Agent {
	return NewWith(log, e, Options{})
}

func NewWith(log *slog.Logger, e Ext, o Options) *Agent {
	return &Agent{log: log.With("agent", "codex"), sessions: map[string]*session{}, ext: e, opts: o}
}

// instructions：每个 thread 的 developerInstructions —— 界面能显示媒体的提示，加上角色追加的指令（和 AppendPrompt 的）。
func (a *Agent) instructions(sid, cwd string, meta map[string]any) string {
	var parts []string
	if !a.opts.NoGUIHint {
		// The progress line too: the same chat should read the same whichever engine runs it (acpx.ProgressHint)
		parts = append(parts, acpx.GUIHint, acpx.ProgressHint)
	}
	if p := strings.TrimSpace(a.opts.Prompt); p != "" {
		parts = append(parts, p)
	}
	if a.wake.Load() {
		parts = append(parts, wakeHint)
	}
	if f := a.opts.AppendPrompt; f != nil {
		if p := strings.TrimSpace(f(sid, cwd, meta)); p != "" {
			parts = append(parts, p)
		}
	}
	return strings.Join(parts, "\n\n")
}

// SetConn 必须在连接建好之后、处理任何请求之前调。
func (a *Agent) SetConn(c *acp.AgentSideConnection) { a.conn = c }

// ---- 进程 ----

func (a *Agent) client(ctx context.Context) (*rpcline.Conn, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.rpc != nil {
		select {
		case <-a.rpc.Done():
			a.rpc = nil
		default:
			if !a.upgradedLocked() {
				return a.rpc, nil
			}
			a.log.Info("codex was upgraded on disk; restarting the idle app-server", "bin", a.bin.path)
			a.retired.Store(true)
			_ = a.cmd.Process.Kill()
			a.rpc, a.cmd, a.models = nil, nil, nil
		}
	}
	bin, err := a.findBin()
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(bin, append([]string{"app-server"}, a.opts.Args...)...)
	cmd.Env = append(sysenv.ChildEnv(), a.opts.Env...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr := &logWriter{log: a.log}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start codex app-server: %w", err)
	}
	rpc := rpcline.New(stdout, stdin, a, a.log)
	retired := &atomic.Bool{}
	go func() {
		err := cmd.Wait()
		if retired.Load() {
			return // replaced on purpose while idle (upgradedLocked); nothing of its was running
		}
		a.log.Warn("codex app-server exited", "err", err, "stderr", stderr.Tail())
		a.onExit()
	}()
	ictx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var initRes json.RawMessage
	if err := rpc.Call(ictx, "initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "gerdr", "title": "gerdr", "version": "1"},
		"capabilities": map[string]any{"experimentalApi": true},
	}, &initRes); err != nil {
		_ = cmd.Process.Kill()
		return nil, fmt.Errorf("codex initialize: %w", err)
	}
	_ = rpc.Notify("initialized", nil)
	a.wake.Store(a.detectWake(ctx, rpc))
	a.rpc, a.cmd, a.retired = rpc, cmd, retired
	a.bin, a.binSeen = statBin(bin), time.Now()
	// app-server 重启过的话，已知的会话要 resume 回来，不然下一轮发过去它不认识这个 thread。
	// A turn sent before its thread is back would hit an app-server that doesn't know the thread: Prompt waits on
	// s.ready (more likely now that an upgraded codex replaces the process while idle, see upgradedLocked).
	for _, s := range a.sessions {
		if s.sub != nil {
			continue // a sub-agent's pseudo-session: its thread is the child's, codex reattaches it with the parent
		}
		ready := make(chan struct{})
		s.mu.Lock()
		s.ready = ready
		s.mu.Unlock()
		go func() {
			defer close(ready)
			if err := a.resumeThread(context.Background(), rpc, s); err != nil {
				a.log.Warn("resume after app-server restart failed", "thread", s.id, "err", err)
			}
		}()
	}
	return rpc, nil
}

// binID identifies an executable on disk. npm / brew upgrades replace the file at the same path (the native codex
// binary inside @openai/codex keeps its path across versions), so the path alone can't tell versions apart.
type binID struct {
	path  string
	size  int64
	mtime time.Time
}

func statBin(path string) binID {
	id := binID{path: path}
	if fi, err := os.Stat(path); err == nil {
		id.size, id.mtime = fi.Size(), fi.ModTime()
	}
	return id
}

func (a *Agent) findBin() (string, error) {
	if a.opts.Bin != "" {
		return sysenv.FindBin(a.opts.Bin)
	}
	return sysenv.FindCodex()
}

// binCheckEvery throttles upgradedLocked's look at the disk: client() runs on every call into the app-server.
const binCheckEvery = 30 * time.Second

// upgradedLocked: codex on disk is no longer the one the running app-server was started from, and nothing runs in
// it, so it can be swapped for the new one. One app-server lives as long as gerdr (days); without this an upgraded
// CLI stayed invisible in Gerdr — a new model shown by `codex` in the terminal never reached the picker, since the
// old process answers model/list with what its own version knows — until gerdr itself restarted. Only when idle: a
// restart kills running turns and sub-agents. The sessions are resumed on the new process (client()).
// Caller holds a.mu.
func (a *Agent) upgradedLocked() bool {
	if a.cmd == nil || a.bin.path == "" || time.Since(a.binSeen) < binCheckEvery {
		return false
	}
	a.binSeen = time.Now()
	bin, err := a.findBin()
	if err != nil {
		return false // not found right now (mid-upgrade?): keep the one that runs
	}
	now := statBin(bin)
	if a.bin.size == 0 || now.size == 0 || now == a.bin {
		return false
	}
	for _, s := range a.sessions {
		s.mu.Lock()
		busy := s.turnDone != nil || s.auto
		for _, t := range s.tasks {
			busy = busy || t.Status == "running"
		}
		s.mu.Unlock()
		if busy {
			return false // look again on a later call; binSeen keeps it cheap
		}
	}
	return true
}

func (a *Agent) onExit() {
	a.mu.Lock()
	ss := make([]*session, 0, len(a.sessions))
	for _, s := range a.sessions {
		ss = append(ss, s)
	}
	a.mu.Unlock()
	for _, s := range ss {
		s.mu.Lock()
		done, auto := s.endTurnLocked()
		s.mu.Unlock()
		if done != nil {
			done <- turnResult{status: "failed", err: &turnError{Message: i18n.S("codex app-server 进程退出了", "the codex app-server process exited")}}
		}
		if auto {
			a.autoEnd(context.Background(), s)
		}
	}
}

func (a *Agent) resumeThread(ctx context.Context, rpc *rpcline.Conn, s *session) error {
	s.mu.Lock()
	meta, servers := s.meta, s.mcp
	s.mu.Unlock()
	p := map[string]any{"threadId": s.id, "excludeTurns": true, "developerInstructions": a.instructions(s.id, s.cwd, meta)}
	if s.cwd != "" {
		p["cwd"] = s.cwd
	}
	a.attachMu.Lock()
	cfg, fp := a.threadConfig(ctx, rpc, s.id, s.cwd, meta, servers)
	if cfg != nil {
		p["config"] = cfg
	}
	err := rpc.Call(ctx, "thread/resume", p, nil)
	a.attachMu.Unlock()
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.extFP = fp
	s.mu.Unlock()
	return nil
}

// extConfig 把 skill / MCP 设置翻成 thread/start、thread/resume 的 config 覆盖（Options.Ext; gerdr's is in
// internal/agentwire）。覆盖是**合并**进用户配置的，所以「关掉 codex 自己的」只能逐个列出来关。
func (a *Agent) extConfig(ctx context.Context, rpc *rpcline.Conn, cwd string, meta map[string]any) (map[string]any, string) {
	if a.ext == nil {
		return nil, ""
	}
	fp := a.ext.Fingerprint(meta)
	cfg := a.ext.Config(ctx, rpc, cwd, meta, a.log)
	if len(cfg) == 0 {
		return nil, fp
	}
	return cfg, fp
}

// refreshExt：设置改过了就把这个 thread 退订再接回来 —— 对一个已经加载着的 thread 直接
// thread/resume，新的 config 不生效（实测），得先让它卸载。
func (a *Agent) refreshExt(ctx context.Context, rpc *rpcline.Conn, s *session) {
	if a.ext == nil && a.opts.Routes == nil {
		return
	}
	s.mu.Lock()
	meta, cwd := s.meta, s.cwd
	s.mu.Unlock()
	fp := ""
	if a.ext != nil {
		fp = a.ext.Fingerprint(meta)
	}
	fp += routeFP(a.route(ctx, rpc, cwd))
	s.mu.Lock()
	stale := s.extFP != fp
	s.mu.Unlock()
	if !stale {
		return
	}
	if err := rpc.Call(ctx, "thread/unsubscribe", map[string]any{"threadId": s.id}, nil); err != nil {
		a.log.Warn("thread/unsubscribe failed", "err", err)
		return
	}
	if err := a.resumeThread(ctx, rpc, s); err != nil {
		a.log.Warn("re-resume after ext change failed", "err", err)
	}
}

// Close 关掉 app-server。
func (a *Agent) Close() {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cmd != nil && a.cmd.Process != nil {
		_ = a.cmd.Process.Kill()
	}
}

// logWriter：app-server 的 stderr 平时只记 Debug（它很吵），但留着最后一段 —— 进程意外退出时跟着那条 Warn 打出来，
// 不然「codex initialize: connection closed」到底为什么一个字都查不到（踩过：它正好在被 npm 升级替换）。
type logWriter struct {
	log  *slog.Logger
	mu   sync.Mutex
	tail string
}

func (w *logWriter) Write(p []byte) (int, error) {
	if s := strings.TrimSpace(string(p)); s != "" {
		w.log.Debug("codex stderr", "line", s)
		w.mu.Lock()
		w.tail = (w.tail + "\n" + s)
		if len(w.tail) > 2000 {
			w.tail = w.tail[len(w.tail)-2000:]
		}
		w.mu.Unlock()
	}
	return len(p), nil
}

func (w *logWriter) Tail() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return strings.TrimSpace(w.tail)
}

func (a *Agent) session(id acp.SessionId) (*session, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.sessions[string(id)]
	if s == nil {
		return nil, acp.NewInvalidParams(map[string]any{"sessionId": id, "error": "unknown session"})
	}
	return s, nil
}

func (s *session) endTurnLocked() (chan turnResult, bool) {
	ch := s.turnDone
	auto := s.auto
	s.turnDone, s.turnID, s.auto = nil, "", false
	s.resuming, s.tail = "", 0
	return ch, auto
}

// ---- ACP: 初始化 / 会话 ----

func (a *Agent) Initialize(ctx context.Context, p acp.InitializeRequest) (acp.InitializeResponse, error) {
	return acp.InitializeResponse{
		ProtocolVersion: acp.ProtocolVersionNumber,
		AgentInfo:       &acp.Implementation{Name: "gerdr-codex", Title: acp.Ptr("Codex"), Version: "1"},
		AgentCapabilities: acp.AgentCapabilities{
			LoadSession:        true,
			PromptCapabilities: acp.PromptCapabilities{Image: true, EmbeddedContext: true},
			SessionCapabilities: acp.SessionCapabilities{
				List:   &acp.SessionListCapabilities{},
				Resume: &acp.SessionResumeCapabilities{},
				Close:  &acp.SessionCloseCapabilities{},
			},
		},
		AuthMethods: []acp.AuthMethod{},
		Meta:        map[string]any{"steering": map[string]any{"supported": true, "activeOnly": true}},
	}, nil
}

func (a *Agent) Authenticate(ctx context.Context, p acp.AuthenticateRequest) (acp.AuthenticateResponse, error) {
	return acp.AuthenticateResponse{}, nil
}

func (a *Agent) Logout(ctx context.Context, p acp.LogoutRequest) (acp.LogoutResponse, error) {
	return acp.LogoutResponse{}, nil
}

func modeFromMeta(meta map[string]any, def string) string {
	if v, ok := acpx.GetMeta(meta, "mode"); ok {
		if s, ok := v.(string); ok {
			for _, m := range modes {
				if string(m.Id) == s {
					return s
				}
			}
		}
	}
	return def
}

func (a *Agent) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	rpc, err := a.client(ctx)
	if err != nil {
		return acp.NewSessionResponse{}, err
	}
	mode := modeFromMeta(p.Meta, modeAuto)
	ap, sb := a.modeParams(mode)
	params := map[string]any{"cwd": p.Cwd, "approvalPolicy": ap, "sandbox": sandboxMode(sb), "developerInstructions": a.instructions("", p.Cwd, p.Meta)}
	if v, ok := acpx.GetMeta(p.Meta, "model"); ok {
		if m, ok := v.(string); ok && m != "" {
			params["model"] = m
		}
	}
	if !a.opts.NoWorktree {
		params["dynamicTools"] = worktreeTools()
	}
	a.attachMu.Lock()
	cfg, fp := a.threadConfig(ctx, rpc, "", p.Cwd, p.Meta, p.McpServers)
	if cfg != nil {
		params["config"] = cfg
	}
	var res threadStartResp
	err = rpc.Call(ctx, "thread/start", params, &res)
	a.attachMu.Unlock()
	if err != nil {
		return acp.NewSessionResponse{}, err
	}
	s := &session{id: res.Thread.ID, cwd: p.Cwd, mode: mode, model: res.Model, items: map[string]*itemState{}, extFP: fp, roll: newRollTail(res.Thread.ID, false), meta: p.Meta, mcp: p.McpServers}
	if res.ReasoningEffort != nil {
		s.effort = *res.ReasoningEffort
	}
	a.mu.Lock()
	a.sessions[s.id] = s
	a.mu.Unlock()
	a.announceCommands(s.id)
	return acp.NewSessionResponse{
		SessionId:     acp.SessionId(s.id),
		Modes:         SessionModes(mode),
		ConfigOptions: a.configOptions(ctx, s),
	}, nil
}

func (a *Agent) ResumeSession(ctx context.Context, p acp.ResumeSessionRequest) (acp.ResumeSessionResponse, error) {
	s, err := a.attach(ctx, string(p.SessionId), p.Cwd, p.Meta, p.McpServers)
	if err != nil {
		return acp.ResumeSessionResponse{}, err
	}
	return acp.ResumeSessionResponse{
		Modes:         &acp.SessionModeState{AvailableModes: modes, CurrentModeId: acp.SessionModeId(s.mode)},
		ConfigOptions: a.configOptions(ctx, s),
	}, nil
}

func (a *Agent) attach(ctx context.Context, id, cwd string, meta map[string]any, servers []acp.McpServer) (*session, error) {
	rpc, err := a.client(ctx)
	if err != nil {
		return nil, err
	}
	mode := modeFromMeta(meta, modeAuto)
	a.mu.Lock()
	if old := a.sessions[id]; old != nil {
		old.mu.Lock()
		if meta == nil {
			meta = old.meta
		}
		if servers == nil {
			servers = old.mcp
		}
		old.mu.Unlock()
	}
	a.mu.Unlock()
	cwd = resumeCwd(cwd, meta)
	ap, sb := a.modeParams(mode)
	params := map[string]any{"threadId": id, "excludeTurns": true, "approvalPolicy": ap, "sandbox": sandboxMode(sb), "developerInstructions": a.instructions(id, cwd, meta)}
	if cwd != "" {
		params["cwd"] = cwd
	}
	a.attachMu.Lock()
	cfg, fp := a.threadConfig(ctx, rpc, id, cwd, meta, servers)
	if cfg != nil {
		params["config"] = cfg
	}
	var res threadStartResp
	err = rpc.Call(ctx, "thread/resume", params, &res)
	a.attachMu.Unlock()
	if err != nil {
		return nil, err
	}
	s := &session{id: id, cwd: res.Thread.Cwd, mode: mode, model: res.Model, items: map[string]*itemState{}, extFP: fp, roll: newRollTail(id, true), meta: meta, mcp: servers}
	if s.cwd == "" {
		s.cwd = cwd
	}
	if res.ReasoningEffort != nil {
		s.effort = *res.ReasoningEffort
	}
	a.mu.Lock()
	if old := a.sessions[id]; old != nil {
		old.mu.Lock()
		s.turnID, s.turnDone, s.compacts = old.turnID, old.turnDone, old.compacts
		if old.roll != nil {
			s.roll = old.roll // keep the read position and the open cards across a re-attach mid-turn
		}
		old.mu.Unlock()
	}
	a.sessions[id] = s
	a.mu.Unlock()
	a.announceCommands(id)
	if worktree.RootOf(s.cwd) != "" {
		a.noteWorkdir(ctx, s) // Gerdr's record may predate the move (it was made while Gerdr wasn't listening)
	}
	return s, nil
}

// LoadSession = resume + 把历史当成 session/update 重放一遍（导入在别处开过的会话时用）。
func (a *Agent) LoadSession(ctx context.Context, p acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	s, err := a.attach(ctx, string(p.SessionId), p.Cwd, p.Meta, p.McpServers)
	if err != nil {
		return acp.LoadSessionResponse{}, err
	}
	rpc, err := a.client(ctx)
	if err != nil {
		return acp.LoadSessionResponse{}, err
	}
	var turns []turn
	cursor := ""
	for i := 0; i < 50; i++ {
		params := map[string]any{"threadId": s.id, "limit": 50, "sortDirection": "asc", "itemsView": "full"}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var res struct {
			Data       []turn  `json:"data"`
			NextCursor *string `json:"nextCursor"`
		}
		if err := rpc.Call(ctx, "thread/turns/list", params, &res); err != nil {
			return acp.LoadSessionResponse{}, err
		}
		turns = append(turns, res.Data...)
		if res.NextCursor == nil || *res.NextCursor == "" {
			break
		}
		cursor = *res.NextCursor
	}
	a.replayTurns(ctx, s, turns)
	return acp.LoadSessionResponse{
		Modes:         &acp.SessionModeState{AvailableModes: modes, CurrentModeId: acp.SessionModeId(s.mode)},
		ConfigOptions: a.configOptions(ctx, s),
	}, nil
}

func (a *Agent) ListSessions(ctx context.Context, p acp.ListSessionsRequest) (acp.ListSessionsResponse, error) {
	rpc, err := a.client(ctx)
	if err != nil {
		return acp.ListSessionsResponse{}, err
	}
	params := map[string]any{"limit": 50, "sortKey": "updated_at"}
	if p.Cwd != nil && *p.Cwd != "" {
		params["cwd"] = *p.Cwd
	}
	if p.Cursor != nil {
		params["cursor"] = *p.Cursor
	}
	var res struct {
		Data       []thread `json:"data"`
		NextCursor *string  `json:"nextCursor"`
	}
	if err := rpc.Call(ctx, "thread/list", params, &res); err != nil {
		// sortKey 的取值各版本不一样，失败就退回默认排序再试一次。
		delete(params, "sortKey")
		if err2 := rpc.Call(ctx, "thread/list", params, &res); err2 != nil {
			return acp.ListSessionsResponse{}, err
		}
	}
	out := acp.ListSessionsResponse{NextCursor: res.NextCursor}
	for _, t := range res.Data {
		if t.Ephemeral {
			continue
		}
		title := t.Preview
		if t.Name != nil && *t.Name != "" {
			title = *t.Name
		}
		up := time.Unix(t.UpdatedAt, 0).UTC().Format(time.RFC3339)
		out.Sessions = append(out.Sessions, acp.SessionInfo{SessionId: acp.SessionId(t.ID), Cwd: t.Cwd, Title: acp.Ptr(oneLine(title, 120)), UpdatedAt: &up})
	}
	return out, nil
}

func (a *Agent) CloseSession(ctx context.Context, p acp.CloseSessionRequest) (acp.CloseSessionResponse, error) {
	a.mu.Lock()
	s := a.sessions[string(p.SessionId)]
	delete(a.sessions, string(p.SessionId))
	rpc := a.rpc
	a.mu.Unlock()
	if s != nil && rpc != nil {
		s.mu.Lock()
		tid := s.turnID
		s.mu.Unlock()
		if tid != "" {
			_ = rpc.Call(ctx, "turn/interrupt", map[string]any{"threadId": s.id, "turnId": tid}, nil)
		}
		_ = rpc.Call(ctx, "thread/unsubscribe", map[string]any{"threadId": s.id}, nil)
	}
	return acp.CloseSessionResponse{}, nil
}

func (a *Agent) SetSessionMode(ctx context.Context, p acp.SetSessionModeRequest) (acp.SetSessionModeResponse, error) {
	s, err := a.session(p.SessionId)
	if err != nil {
		return acp.SetSessionModeResponse{}, err
	}
	ok := false
	for _, m := range modes {
		if m.Id == p.ModeId {
			ok = true
		}
	}
	if !ok {
		return acp.SetSessionModeResponse{}, acp.NewInvalidParams(map[string]any{"modeId": p.ModeId})
	}
	s.mu.Lock()
	s.mode = string(p.ModeId)
	s.mu.Unlock()
	// Sent with the next turn/start: the approval policy and sandbox are turn/start parameters, and a turn/steer
	// carries neither, so the running turn keeps its old ones. Full access still takes effect at once from this side:
	// askPermission accepts what codex asks from now on (the hub answers the asks already on screen,
	// hub.modeAllowsAll), which also lets a command the old sandbox refused escalate out of it.
	return acp.SetSessionModeResponse{}, nil
}

func (a *Agent) SetSessionConfigOption(ctx context.Context, p acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	if p.ValueId == nil {
		return acp.SetSessionConfigOptionResponse{}, acp.NewInvalidParams("only select options are supported")
	}
	s, err := a.session(p.ValueId.SessionId)
	if err != nil {
		return acp.SetSessionConfigOptionResponse{}, err
	}
	s.mu.Lock()
	switch string(p.ValueId.ConfigId) {
	case "model":
		s.model = string(p.ValueId.Value)
		// 换了模型，原来的思考强度不一定还认，退回这个模型的默认值。
		s.effort = ""
	case "effort":
		s.effort = string(p.ValueId.Value)
	default:
		s.mu.Unlock()
		return acp.SetSessionConfigOptionResponse{}, acp.NewInvalidParams(map[string]any{"configId": p.ValueId.ConfigId})
	}
	s.mu.Unlock()
	return acp.SetSessionConfigOptionResponse{ConfigOptions: a.configOptions(ctx, s)}, nil
}

func (a *Agent) configOptions(ctx context.Context, s *session) []acp.SessionConfigOption {
	models := a.listModels(ctx)
	if len(models) == 0 {
		return nil
	}
	s.mu.Lock()
	cur, effort := s.model, s.effort
	s.mu.Unlock()
	var opts acp.SessionConfigSelectOptionsUngrouped
	var curModel *modelInfo
	for i, m := range models {
		if m.Hidden && m.Model != cur {
			continue
		}
		name := m.DisplayName
		if name == "" {
			name = m.Model
		}
		opts = append(opts, acp.SessionConfigSelectOption{Value: acp.SessionConfigValueId(m.Model), Name: name, Description: nilIfEmpty(m.Description)})
		if m.Model == cur {
			curModel = &models[i]
		}
	}
	if cur == "" {
		for i, m := range models {
			if m.IsDefault {
				cur, curModel = m.Model, &models[i]
			}
		}
	} else if curModel == nil {
		// The thread runs a model the list doesn't offer (set in config.toml, or the list is behind): show it
		// anyway, or the picker marks some other model as current.
		opts = append(acp.SessionConfigSelectOptionsUngrouped{{Value: acp.SessionConfigValueId(cur), Name: cur}}, opts...)
	}
	out := []acp.SessionConfigOption{{Select: &acp.SessionConfigOptionSelect{
		Id: "model", Name: "Model", Type: "select", Category: acp.Ptr(acp.SessionConfigOptionCategoryModel),
		CurrentValue: acp.SessionConfigValueId(cur), Options: acp.SessionConfigSelectOptions{Ungrouped: &opts},
	}}}
	if curModel != nil && len(curModel.SupportedReasoningEfforts) > 0 {
		if effort == "" {
			effort = curModel.DefaultReasoningEffort
		}
		var eo acp.SessionConfigSelectOptionsUngrouped
		for _, e := range curModel.SupportedReasoningEfforts {
			eo = append(eo, acp.SessionConfigSelectOption{Value: acp.SessionConfigValueId(e.ReasoningEffort), Name: acpx.EffortName(e.ReasoningEffort), Description: nilIfEmpty(e.Description)})
		}
		out = append(out, acp.SessionConfigOption{Select: &acp.SessionConfigOptionSelect{
			Id: "effort", Name: "Effort", Type: "select", Category: acp.Ptr(acp.SessionConfigOptionCategoryThoughtLevel),
			CurrentValue: acp.SessionConfigValueId(effort), Options: acp.SessionConfigSelectOptions{Ungrouped: &eo},
		}})
	}
	return out
}

// modelsTTL: how long a model/list answer is reused. The app-server lives as long as gerdr (days), and the account's
// model list changes under it (new models roll out, codex refreshes its own models_cache.json); caching the first
// answer forever left the picker stuck on whatever was offered at startup while the CLI already had the new models.
const modelsTTL = 5 * time.Minute

func (a *Agent) listModels(ctx context.Context) []modelInfo {
	a.mu.Lock()
	cached, fresh := a.models, a.models != nil && time.Since(a.modelsAt) < modelsTTL
	a.mu.Unlock()
	if fresh {
		return cached
	}
	rpc, err := a.client(ctx)
	if err != nil {
		return cached
	}
	var res struct {
		Data []modelInfo `json:"data"`
	}
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := rpc.Call(cctx, "model/list", map[string]any{"limit": 100}, &res); err != nil {
		a.log.Warn("model/list failed", "err", err)
		return cached // a stale list beats an empty picker
	}
	a.mu.Lock()
	a.models, a.modelsAt = res.Data, time.Now()
	a.mu.Unlock()
	return res.Data
}

// clear：/clear（codex TUI 里叫 /new）。app-server 没有「清空 thread」，TUI 也是另开一个 thread：
// 照原来的目录 / 权限 / 模型 thread/start 一个新的，然后和 claude 的 /clear 走同一条路 —— 用旧 id 发
// sessionId + cleared 让 hub 把记录换成新 id（之后回退、恢复都按新的来，对话里留一条「上下文已清空」）。
// 不接的话 "/clear" 会当成一句普通的话发给模型，它回一句「已清空」，上下文其实原样都在（用户踩过）。
// 旧 id 留作别名（同 claude 的 adoptID），hub 换 id 之前路上的调用照样找得到。
func (a *Agent) clear(ctx context.Context, rpc *rpcline.Conn, s *session) (acp.PromptResponse, error) {
	s.mu.Lock()
	old, cwd, mode, model, meta, servers := s.id, s.cwd, s.mode, s.model, s.meta, s.mcp
	s.mu.Unlock()
	ap, sb := a.modeParams(mode)
	params := map[string]any{"cwd": cwd, "approvalPolicy": ap, "sandbox": sandboxMode(sb), "developerInstructions": a.instructions("", cwd, meta)}
	if model != "" {
		params["model"] = model
	}
	a.attachMu.Lock()
	cfg, fp := a.threadConfig(ctx, rpc, "", cwd, meta, servers)
	if cfg != nil {
		params["config"] = cfg
	}
	var res threadStartResp
	err := rpc.Call(ctx, "thread/start", params, &res)
	a.attachMu.Unlock()
	if err != nil {
		return acp.PromptResponse{}, err
	}
	a.send(ctx, old, acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Meta(map[string]any{"sessionId": res.Thread.ID, "cleared": true})}})
	s.mu.Lock()
	s.id, s.extFP = res.Thread.ID, fp
	s.compacts = nil
	s.items = map[string]*itemState{}
	s.mu.Unlock()
	a.mu.Lock()
	a.sessions[res.Thread.ID] = s
	a.mu.Unlock()
	// 旧 thread 不再用：卸载掉，别让 app-server 一直挂着它
	_ = rpc.Call(ctx, "thread/unsubscribe", map[string]any{"threadId": old}, nil)
	return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
}

// ---- ACP: 一轮 ----

func (a *Agent) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	s, err := a.session(p.SessionId)
	if err != nil {
		return acp.PromptResponse{}, err
	}
	rpc, err := a.client(ctx)
	if err != nil {
		return acp.PromptResponse{}, err
	}
	s.mu.Lock()
	busy, ready := s.turnDone != nil, s.ready
	s.mu.Unlock()
	if ready != nil {
		select {
		case <-ready:
		case <-ctx.Done():
			return acp.PromptResponse{}, ctx.Err()
		}
	}
	if !busy && slashCommand(p.Prompt) == "clear" {
		return a.clear(ctx, rpc, s)
	}
	if !busy {
		a.refreshExt(ctx, rpc, s)
	}
	s.mu.Lock()
	if s.turnDone != nil {
		s.mu.Unlock()
		return acp.PromptResponse{}, acp.NewInvalidRequest("a turn is already running; use _session/steering")
	}
	done := make(chan turnResult, 1)
	s.turnDone = done
	s.cancel = false
	s.errMsg = ""
	mode, model, effort := s.mode, s.model, s.effort
	s.mu.Unlock()

	compact := slashCommand(p.Prompt) == "compact"
	if compact {
		// 手动压缩在 app-server 里就是普通的一轮（turn/started → contextCompaction → turn/completed），
		// 只是响应里不带 turn id：等 turn/started 填进 s.turnID。
		if err := rpc.Call(ctx, "thread/compact/start", map[string]any{"threadId": s.id}, nil); err != nil {
			s.mu.Lock()
			s.turnDone = nil
			s.mu.Unlock()
			return acp.PromptResponse{}, err
		}
	} else {
		ap, sb := a.modeParams(mode)
		// The artifacts folder is outside the repository: without it among the writable roots the sandbox refuses
		// the images / reports the prompt tells the agent to put there (docs/dev/ARTIFACTS.md)
		s.mu.Lock()
		meta := s.meta
		s.mu.Unlock()
		if d := acpx.ArtifactsDir(meta); d != "" && sb["type"] == "workspaceWrite" {
			sb["writableRoots"] = []string{d}
		}
		s.mu.Lock()
		cwd := s.cwd
		s.mu.Unlock()
		params := map[string]any{
			"threadId":       s.id,
			"input":          toInputs(p.Prompt),
			"approvalPolicy": ap,
			"sandboxPolicy":  sb,
		}
		// The folder the thread works in: changed by enter_worktree / exit_worktree mid-turn, it takes effect here
		// (commands, the sandbox root, and the thread's saved cwd: worktree.go)
		if cwd != "" {
			params["cwd"] = cwd
		}
		if p.MessageId != nil {
			params["clientUserMessageId"] = *p.MessageId
		}
		if model != "" {
			params["model"] = model
		}
		if effort != "" {
			params["effort"] = effort
		}
		var res turnResp
		if err := rpc.Call(ctx, "turn/start", params, &res); err != nil {
			s.mu.Lock()
			s.turnDone = nil
			s.mu.Unlock()
			return acp.PromptResponse{}, err
		}
		s.mu.Lock()
		if s.turnDone == done && s.turnID == "" && s.resuming == "" {
			s.turnID = res.Turn.ID
		}
		s.mu.Unlock()
	}

	var r turnResult
	select {
	case r = <-done:
	case <-ctx.Done():
		// acp-go-sdk 收到 session/cancel 时会顺手取消这个 Prompt 请求的 ctx（连接断了也会）。
		// 照样打断对面，并且**等这一轮真的收尾**再返回 —— 不等的话 client 以为这一轮完了，
		// 紧接着发的回退 / 新消息会撞上「还有一轮在跑」（e2e 测出来的）。
		// A late steer may have started a continuation since the initial turn/start response.
		var turnID string
		s.mu.Lock()
		if s.turnDone == done {
			s.cancel = true
			turnID = s.turnID
		}
		s.mu.Unlock()
		if turnID != "" {
			ictx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			_ = rpc.Call(ictx, "turn/interrupt", map[string]any{"threadId": s.id, "turnId": turnID}, nil)
			cancel()
		}
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			s.mu.Lock()
			if s.turnDone == done {
				s.endTurnLocked()
			}
			s.mu.Unlock()
		}
		return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
	}
	s.mu.Lock()
	cancelled := s.cancel
	if compact && p.MessageId != nil && r.id != "" {
		if s.compacts == nil {
			s.compacts = map[string]string{}
		}
		s.compacts[*p.MessageId] = r.id
	}
	s.mu.Unlock()
	switch r.status {
	case "interrupted":
		return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
	case "failed":
		if cancelled {
			return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
		}
		msg := "turn failed"
		if r.err != nil && r.err.Message != "" {
			msg = r.err.Message
			if r.err.AdditionalDetails != nil && *r.err.AdditionalDetails != "" {
				msg += "\n" + *r.err.AdditionalDetails
			}
		}
		return acp.PromptResponse{}, acp.NewInternalError(map[string]any{"message": msg})
	}
	return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
}

func (a *Agent) Cancel(ctx context.Context, p acp.CancelNotification) error {
	s, err := a.session(p.SessionId)
	if err != nil {
		return nil
	}
	s.mu.Lock()
	tid := s.turnID
	s.cancel = true
	s.mu.Unlock()
	if tid == "" {
		return nil
	}
	a.mu.Lock()
	rpc := a.rpc
	a.mu.Unlock()
	if rpc == nil {
		return nil
	}
	go func() {
		cctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := rpc.Call(cctx, "turn/interrupt", map[string]any{"threadId": s.id, "turnId": tid}, nil); err != nil {
			a.log.Warn("turn/interrupt failed", "err", err)
		}
	}()
	return nil
}

// complete：用 codex exec 跑一次小问答（hub 起会话标题用，acpx.MethodComplete）。用默认模型、低推理档，
// --ephemeral 不留 rollout（不然「接着之前的聊」列表里会多出一堆起标题的会话），只读沙箱、在临时目录里跑。
// 不带 opts.Args：那是给 app-server 的参数，exec 不一定认。一次大约 15 秒、1 万多 token（多半是 codex 自带的
// 系统提示，走缓存），所以 hub 只在几个节点上调它。
func (a *Agent) complete(ctx context.Context, q acpx.CompleteRequest) (acpx.CompleteResponse, error) {
	var res acpx.CompleteResponse
	bin, err := sysenv.FindCodex()
	if a.opts.Bin != "" {
		bin, err = sysenv.FindBin(a.opts.Bin)
	}
	if err != nil {
		return res, err
	}
	f, err := os.CreateTemp("", "gerdr-complete-*.txt")
	if err != nil {
		return res, err
	}
	f.Close()
	defer os.Remove(f.Name())
	limit := 90 * time.Second
	if q.Model != "" || q.WebSearch {
		limit = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	// 结果从 -o 的文件拿：stdout 上还混着进度和 hook 的输出
	args := []string{"exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only"}
	if q.Model == "" {
		args = append(args, "-c", "model_reasoning_effort=low")
	} else if q.Model != "default" {
		args = append(args, "-m", q.Model)
	}
	if q.WebSearch {
		args = append(args, "-c", `web_search="live"`)
	} else {
		args = append(args, "-c", `web_search="disabled"`)
	}
	for _, im := range q.Images { // exec takes images as files; it tells the format from the bytes
		p, err := completeImageFile(im)
		if err != nil {
			return res, err
		}
		defer os.Remove(p)
		args = append(args, "--image="+p)
	}
	cmd := exec.CommandContext(ctx, bin, append(args, "--json", "-o", f.Name(), "-")...)
	prompt := q.Prompt
	if q.System != "" { // exec has no flag for instructions
		prompt = q.System + "\n\n" + prompt
	}
	cmd.Stdin = strings.NewReader(prompt)
	var events bytes.Buffer
	cmd.Stdout = &events
	cmd.Dir = os.TempDir()
	cmd.Env = append(sysenv.ChildEnv(), a.opts.Env...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return res, fmt.Errorf("codex exec: %w: %s", err, oneLineTail(append(stderr.Bytes(), events.Bytes()...)))
	}
	b, err := os.ReadFile(f.Name())
	res = completeEvents(events.Bytes())
	res.Text = strings.TrimSpace(string(b))
	return res, err
}

// completeEvents: what `codex exec --json` says it looked up, and what the turn cost.
func completeEvents(out []byte) acpx.CompleteResponse {
	var res acpx.CompleteResponse
	for _, line := range bytes.Split(out, []byte("\n")) {
		var m struct {
			Type string `json:"type"`
			Item struct {
				Type   string `json:"type"`
				Query  string `json:"query"`
				Action struct {
					Type    string   `json:"type"`
					Query   string   `json:"query"`
					Queries []string `json:"queries"`
					URL     string   `json:"url"`
				} `json:"action"`
				Results []struct {
					URL string `json:"url"`
				} `json:"results"`
			} `json:"item"`
			Usage struct {
				In  int `json:"input_tokens"`
				Out int `json:"output_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal(line, &m) != nil {
			continue
		}
		if m.Type == "turn.completed" {
			res.Tokens += m.Usage.In + m.Usage.Out
		}
		if m.Type != "item.completed" || m.Item.Type != "web_search" {
			continue
		}
		s := acpx.CompleteSearch{Type: "search", Queries: m.Item.Action.Queries, Sources: []string{}}
		if m.Item.Action.Type == "open_page" {
			s.Type, s.URL = "open_page", m.Item.Action.URL
		} else if len(s.Queries) == 0 {
			if q := cmp.Or(m.Item.Action.Query, m.Item.Query); q != "" {
				s.Queries = []string{q}
			}
		}
		if s.Queries == nil {
			s.Queries = []string{}
		}
		for _, r := range m.Item.Results {
			if r.URL != "" {
				s.Sources = append(s.Sources, r.URL)
			}
		}
		if len(s.Queries) > 0 || s.URL != "" || len(s.Sources) > 0 {
			res.Searches = append(res.Searches, s)
		}
	}
	return res
}

func completeImageFile(im acpx.CompleteImage) (string, error) {
	b, err := base64.StdEncoding.DecodeString(im.Data)
	if err != nil {
		return "", err
	}
	f, err := os.CreateTemp("", "gerdr-complete-*."+strings.TrimPrefix(im.MimeType, "image/"))
	if err != nil {
		return "", err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

func oneLineTail(b []byte) string {
	s := strings.Join(strings.Fields(string(b)), " ")
	if r := []rune(s); len(r) > 200 {
		s = string(r[len(r)-200:])
	}
	return s
}

// ---- 扩展方法 ----

func (a *Agent) HandleExtensionMethod(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case acpx.MethodUsage:
		return a.usage(ctx)
	case acpx.MethodComplete:
		var p acpx.CompleteRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		return a.complete(ctx, p)
	case acpx.MethodTranscriptStat:
		// 别处（终端 / Codex App）接着聊过：rollout 文件会长（hub 的 CatchUp 拿它判断要不要重新载入）
		var p acpx.TranscriptStatRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		path := a.rolloutPath(string(p.SessionId))
		if path == "" {
			return nil, fmt.Errorf(i18n.S("找不到 thread %s 的记录", "no record of thread %s"), p.SessionId)
		}
		st, err := os.Stat(path)
		if err != nil {
			return nil, err
		}
		res := acpx.TranscriptStatResponse{Size: st.Size(), ModTime: st.ModTime().UnixMilli()}
		if p.Since >= 0 {
			res.NewUserTexts = rolloutUserTexts(path, p.Since)
		}
		return res, nil
	case acpx.MethodTakeover:
		// codex 自己保证一个 thread 同一时间只有一处能写：别处（终端 / Codex App）开着时 thread/resume 直接报
		// 「already has an active writer」，不会分叉（实测）。所以这里只有 fork：thread/fork 复制出一个新 thread
		// 接着聊（不用先接上原来那个 —— 它正被别处占着，也接不上）。「关掉那边」做不了：没有登记文件，不知道是哪个进程。
		var p acpx.TakeoverRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		if p.Action != "fork" {
			return nil, acp.NewInvalidParams(map[string]any{"action": p.Action, "error": i18n.S("codex 只能另起一份", "codex can only fork into a new copy")})
		}
		rpc, err := a.client(ctx)
		if err != nil {
			return nil, err
		}
		var res struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		if err := rpc.Call(ctx, "thread/fork", map[string]any{"threadId": string(p.SessionId)}, &res); err != nil {
			return nil, err
		}
		return acpx.TakeoverResponse{SessionId: acp.SessionId(res.Thread.ID)}, nil
	case acpx.MethodRename:
		var p acpx.RenameRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		rpc, err := a.client(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]any{}, rpc.Call(ctx, "thread/name/set", map[string]any{"threadId": string(p.SessionId), "name": p.Title}, nil)
	case acpx.MethodFork:
		// A fork with the same engine (hub/fork.go): the app-server's own thread/fork, which copies the history into a
		// new thread and registers it in codex's databases; copying the rollout file here would miss those. The
		// original thread is left as it is. excludeTurns: only the new id is needed, not the history back.
		var p acpx.ForkRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		if p.Before != "" {
			// thread/fork copies the running turn too, and has nothing to cut it at: the hub hands the settled
			// history over as text instead
			return nil, acp.NewInvalidParams("codex can't fork a thread at a message while its turn runs")
		}
		rpc, err := a.client(ctx)
		if err != nil {
			return nil, err
		}
		var res struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		if err := rpc.Call(ctx, "thread/fork", map[string]any{"threadId": string(p.SessionId), "excludeTurns": true}, &res); err != nil {
			return nil, err
		}
		if res.Thread.ID == "" {
			return nil, errors.New("thread/fork returned no thread")
		}
		return acpx.ForkResponse{SessionId: acp.SessionId(res.Thread.ID)}, nil
	case acpx.MethodSteer:
		var p acpx.SteerRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		return a.steer(ctx, p)
	case acpx.MethodRewind:
		var p acpx.RewindRequest
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		return a.rewind(ctx, p)
	}
	return nil, acp.NewMethodNotFound(method)
}

func (a *Agent) steer(ctx context.Context, p acpx.SteerRequest) (acpx.SteerResponse, error) {
	s, err := a.session(p.SessionId)
	if err != nil {
		return acpx.SteerResponse{}, err
	}
	s.mu.Lock()
	tid := s.turnID
	s.mu.Unlock()
	if tid == "" {
		return acpx.SteerResponse{Outcome: acpx.SteerPromptRequired}, nil
	}
	rpc, err := a.client(ctx)
	if err != nil {
		return acpx.SteerResponse{}, err
	}
	params := map[string]any{"threadId": s.id, "expectedTurnId": tid, "input": toInputs(p.Prompt)}
	if p.MessageId != "" {
		params["clientUserMessageId"] = p.MessageId
	}
	if err := rpc.Call(ctx, "turn/steer", params, nil); err != nil {
		// 撞上这一轮刚好结束：让 client 改发 session/prompt。
		s.mu.Lock()
		still := s.turnID == tid
		s.mu.Unlock()
		e := strings.ToLower(err.Error())
		if still && (strings.Contains(e, "cannot steer") || strings.Contains(e, "activeturnnotsteerable")) {
			// A compact or review turn takes no steer ("cannot steer a compact turn", codex 0.166): have the hub
			// hold it until this turn ends. Returning the error lost the message.
			return acpx.SteerResponse{Outcome: acpx.SteerHold}, nil
		}
		if !still || strings.Contains(e, "active turn") {
			return acpx.SteerResponse{Outcome: acpx.SteerPromptRequired}, nil
		}
		return acpx.SteerResponse{}, err
	}
	return acpx.SteerResponse{Outcome: acpx.SteerInjected}, nil
}

// rewind 用 thread/revert 就地截掉那一轮和之后的。那条消息是哪一轮的，靠当初 turn/start 带的
// clientUserMessageId —— codex 把它存成了 userMessage item 的 clientId，所以重启之后也找得到。
func (a *Agent) rewind(ctx context.Context, p acpx.RewindRequest) (acpx.RewindResponse, error) {
	s, err := a.session(p.SessionId)
	if err != nil {
		return acpx.RewindResponse{}, err
	}
	s.mu.Lock()
	busy := s.turnDone != nil
	s.mu.Unlock()
	if busy {
		return acpx.RewindResponse{}, acp.NewInvalidRequest("cannot rewind while a turn is running")
	}
	rpc, err := a.client(ctx)
	if err != nil {
		return acpx.RewindResponse{}, err
	}
	s.mu.Lock()
	turnID := s.compacts[p.MessageId]
	s.mu.Unlock()
	if turnID == "" {
		turnID, err = a.findTurn(ctx, rpc, s.id, p.MessageId)
		if err != nil {
			return acpx.RewindResponse{}, err
		}
	}
	if err := rpc.Call(ctx, "thread/revert", map[string]any{"threadId": s.id, "beforeTurnId": turnID}, nil); err != nil {
		return acpx.RewindResponse{}, err
	}
	return acpx.RewindResponse{SessionId: p.SessionId}, nil
}

func (a *Agent) findTurn(ctx context.Context, rpc *rpcline.Conn, threadID, messageID string) (string, error) {
	cursor := ""
	for i := 0; i < 100; i++ {
		params := map[string]any{"threadId": threadID, "limit": 50, "sortDirection": "desc", "itemsView": "full"}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var res struct {
			Data       []turn  `json:"data"`
			NextCursor *string `json:"nextCursor"`
		}
		if err := rpc.Call(ctx, "thread/turns/list", params, &res); err != nil {
			return "", err
		}
		for _, t := range res.Data {
			for _, raw := range t.Items {
				var h itemHead
				_ = json.Unmarshal(raw, &h)
				if h.Type != "userMessage" {
					continue
				}
				var um userMessageItem
				_ = json.Unmarshal(raw, &um)
				if um.ClientID != nil && *um.ClientID == messageID {
					return t.ID, nil
				}
			}
		}
		if res.NextCursor == nil || *res.NextCursor == "" {
			break
		}
		cursor = *res.NextCursor
	}
	return "", acp.NewInvalidParams(map[string]any{"messageId": messageID, "error": "message not found in thread"})
}

// ---- 对端发来的请求（审批 / 提问） ----

func (a *Agent) HandleRequest(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case "item/commandExecution/requestApproval":
		var p commandApprovalParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		title := "Run command"
		if p.Command != nil {
			title = stripShell(*p.Command)
			// gerdr 自己的 session / ui 命令（多个会话协作）：直接放行，见 sysenv.SafeGerdrCLI。
			if sysenv.SafeGerdrCLI(title) {
				return map[string]any{"decision": "accept"}, nil
			}
		}
		raw := map[string]any{"command": title}
		if p.Cwd != nil {
			raw["cwd"] = *p.Cwd
		}
		if p.Reason != nil {
			raw["reason"] = *p.Reason
		}
		opt, err := a.askPermission(ctx, p.ThreadID, p.ItemID, title, acp.ToolKindExecute, raw, true)
		if err != nil {
			return map[string]any{"decision": "cancel"}, nil
		}
		return map[string]any{"decision": decision(opt)}, nil
	case "item/fileChange/requestApproval":
		var p fileApprovalParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		raw := map[string]any{}
		if p.Reason != nil {
			raw["reason"] = *p.Reason
		}
		if p.GrantRoot != nil {
			raw["grantRoot"] = *p.GrantRoot
		}
		title := a.itemTitle(p.ThreadID, p.ItemID, "Edit files")
		opt, err := a.askPermission(ctx, p.ThreadID, p.ItemID, title, acp.ToolKindEdit, raw, true)
		if err != nil {
			return map[string]any{"decision": "cancel"}, nil
		}
		return map[string]any{"decision": decision(opt)}, nil
	case "item/permissions/requestApproval":
		var p permissionsApprovalParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		var perms any
		_ = json.Unmarshal(p.Permissions, &perms)
		raw := map[string]any{"permissions": perms, "cwd": p.Cwd}
		if p.Reason != nil {
			raw["reason"] = *p.Reason
		}
		opt, err := a.askPermission(ctx, p.ThreadID, p.ItemID, "Grant additional permissions", acp.ToolKindOther, raw, true)
		if err != nil || strings.HasPrefix(opt, "reject") {
			return map[string]any{"permissions": map[string]any{}, "scope": "turn"}, nil
		}
		scope := "turn"
		if opt == "allow_always" {
			scope = "session"
		}
		return map[string]any{"permissions": perms, "scope": scope}, nil
	case "item/tool/requestUserInput":
		var p userInputParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		req := acpx.AskRequest{SessionId: acp.SessionId(p.ThreadID), ToolCallId: p.ItemID}
		for _, q := range p.Questions {
			aq := acpx.AskQuestion{Id: q.ID, Header: q.Header, Question: q.Question, AllowOther: q.IsOther || len(q.Options) == 0, Secret: q.IsSecret}
			for _, o := range q.Options {
				aq.Options = append(aq.Options, acpx.AskOption{Label: o.Label, Description: o.Description})
			}
			req.Questions = append(req.Questions, aq)
		}
		var res acpx.AskResponse
		raw, err := a.conn.CallExtension(ctx, acpx.MethodAsk, req)
		if err == nil {
			err = json.Unmarshal(raw, &res)
		}
		answers := map[string]any{}
		if err == nil && !res.Cancelled {
			for id, v := range res.Answers {
				answers[id] = map[string]any{"answers": v}
			}
		} else {
			// codex 的 requestUserInput 没有「拒绝」这一档，只能回答案：每道题都填上「为什么没答」的说明。
			// 空着回的话 codex 看到的是一份空答卷，不知道发生了什么（和 claude 那边「被关掉了」同一个毛病）
			why := acpx.AskDeclined(res.Reason, res.Text)
			for _, q := range req.Questions {
				answers[q.Id] = map[string]any{"answers": []string{why}}
			}
		}
		return map[string]any{"answers": answers}, nil
	case "item/tool/call":
		return a.dynamicTool(ctx, params)
	case "mcpServer/elicitation/request":
		// MCP 服务器要表单：gerdr 还没有通用表单界面，先拒绝（agent 会照常往下走）。
		return map[string]any{"action": "decline", "content": nil, "_meta": nil}, nil
	}
	return nil, &rpcline.Error{Code: -32601, Message: "Gerdr does not handle " + method}
}

func decision(opt string) string {
	switch opt {
	case "allow_once":
		return "accept"
	case "allow_always":
		return "acceptForSession"
	case "reject_once", "reject_always":
		return "decline"
	}
	return "cancel"
}

func (a *Agent) askPermission(ctx context.Context, threadID, itemID, title string, kind acp.ToolKind, raw map[string]any, always bool) (string, error) {
	if a.fullAccess(threadID) {
		return "allow_once", nil // switched to Full access during a turn that started under an asking mode
	}
	opts := []acp.PermissionOption{
		{OptionId: "allow_once", Name: i18n.S("允许", "Allow"), Kind: acp.PermissionOptionKindAllowOnce},
	}
	if always {
		opts = append(opts, acp.PermissionOption{OptionId: "allow_always", Name: i18n.S("本会话都允许", "Always allow in this session"), Kind: acp.PermissionOptionKindAllowAlways})
	}
	opts = append(opts, acp.PermissionOption{OptionId: "reject_once", Name: i18n.S("拒绝", "Deny"), Kind: acp.PermissionOptionKindRejectOnce})
	res, err := a.conn.RequestPermission(ctx, acp.RequestPermissionRequest{
		SessionId: acp.SessionId(threadID),
		ToolCall: acp.ToolCallUpdate{
			ToolCallId: acp.ToolCallId(itemID),
			Title:      acp.Ptr(title),
			Kind:       acp.Ptr(kind),
			Status:     acp.Ptr(acp.ToolCallStatusPending),
			RawInput:   raw,
		},
		Options: opts,
	})
	if err != nil {
		return "", err
	}
	if res.Outcome.Selected != nil {
		return string(res.Outcome.Selected.OptionId), nil
	}
	return "", errors.New("cancelled")
}

// fullAccess: threadID's session (a sub-agent asks under its parent's mode) is in full-access now.
func (a *Agent) fullAccess(threadID string) bool {
	a.mu.Lock()
	s := a.sessions[threadID]
	if s != nil && s.sub != nil {
		s = s.sub.parent
	}
	a.mu.Unlock()
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.mode == modeFull
}

func (a *Agent) itemTitle(threadID, itemID, def string) string {
	a.mu.Lock()
	s := a.sessions[threadID]
	a.mu.Unlock()
	if s == nil {
		return def
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if it := s.items[itemID]; it != nil && it.title != "" {
		return it.title
	}
	return def
}

// ---- 杂项 ----

func (a *Agent) modeParams(mode string) (approval any, sandbox map[string]any) {
	ap, sb := modeParams(mode)
	if sb["type"] == "workspaceWrite" && a.opts.Network {
		sb["networkAccess"] = true
	}
	if a.opts.NoApprovals {
		ap = "never"
	}
	return ap, sb
}

func modeParams(mode string) (approval any, sandbox map[string]any) {
	ws := map[string]any{"type": "workspaceWrite", "writableRoots": []string{}, "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false}
	switch mode {
	case modeAsk:
		return "untrusted", ws
	case modeReadOnly:
		return "on-request", map[string]any{"type": "readOnly", "networkAccess": false}
	case modeFull:
		return "never", map[string]any{"type": "dangerFullAccess"}
	}
	return "on-request", ws
}

func sandboxMode(sb map[string]any) string {
	switch sb["type"] {
	case "readOnly":
		return "read-only"
	case "dangerFullAccess":
		return "danger-full-access"
	}
	return "workspace-write"
}

func toInputs(blocks []acp.ContentBlock) []userInput {
	var out []userInput
	for _, b := range blocks {
		switch {
		case b.Text != nil:
			out = append(out, userInput{Type: "text", Text: b.Text.Text, TextElements: []any{}})
		case b.Image != nil:
			url := b.Image.Uri
			if url == nil || *url == "" || !strings.HasPrefix(*url, "http") {
				out = append(out, userInput{Type: "image", URL: "data:" + b.Image.MimeType + ";base64," + b.Image.Data})
			} else {
				out = append(out, userInput{Type: "image", URL: *url})
			}
		case b.ResourceLink != nil:
			// codex 的 mention 要 name + path，而一个裸路径给模型看就够了（它自己会去读）。
			path := strings.TrimPrefix(b.ResourceLink.Uri, "file://")
			out = append(out, userInput{Type: "text", Text: "@" + path, TextElements: []any{}})
		case b.Resource != nil:
			if b.Resource.Resource.TextResourceContents != nil {
				r := b.Resource.Resource.TextResourceContents
				out = append(out, userInput{Type: "text", Text: fmt.Sprintf("<file path=%q>\n%s\n</file>", strings.TrimPrefix(r.Uri, "file://"), r.Text), TextElements: []any{}})
			}
		}
	}
	if len(out) == 0 {
		out = append(out, userInput{Type: "text", Text: "", TextElements: []any{}})
	}
	return out
}

// stripShell 把 `/bin/zsh -lc 'echo hi'` 剥成 `echo hi`（codex 把每条命令都包一层登录 shell）。
func stripShell(cmd string) string {
	for _, pre := range []string{"/bin/zsh -lc ", "/bin/bash -lc ", "bash -lc ", "zsh -lc ", "/bin/sh -c ", "sh -c "} {
		if strings.HasPrefix(cmd, pre) {
			rest := strings.TrimPrefix(cmd, pre)
			if len(rest) >= 2 && (rest[0] == '\'' && rest[len(rest)-1] == '\'') {
				return strings.ReplaceAll(rest[1:len(rest)-1], `'\''`, `'`)
			}
			if len(rest) >= 2 && rest[0] == '"' && rest[len(rest)-1] == '"' {
				return rest[1 : len(rest)-1]
			}
			return rest
		}
	}
	return cmd
}

func oneLine(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}

func nilIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

var _ acp.Agent = (*Agent)(nil)
var _ acp.AgentLoader = (*Agent)(nil)
var _ io.Writer = (*logWriter)(nil)

// rolloutPath：thread 的记录文件 <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<时间>-<thread id>.jsonl。
// CODEX_HOME 以这个实例配的为准（另一个账号的 codex 变体），再看环境、最后 ~/.codex。
func (a *Agent) rolloutPath(id string) string {
	if id == "" || strings.ContainsAny(id, "/*?[") {
		return ""
	}
	home := os.Getenv("CODEX_HOME")
	for _, kv := range a.opts.Env {
		if v, ok := strings.CutPrefix(kv, "CODEX_HOME="); ok {
			home = v
		}
	}
	if home == "" {
		h, _ := os.UserHomeDir()
		home = filepath.Join(h, ".codex")
	}
	m, _ := filepath.Glob(filepath.Join(home, "sessions", "*", "*", "*", "rollout-*-"+id+".jsonl"))
	if len(m) == 0 {
		return ""
	}
	return m[0]
}

// rolloutUserTexts：rollout 文件 offset 之后人说的话（event_msg / user_message）。
func rolloutUserTexts(path string, offset int64) []string {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || offset > st.Size() {
		offset = 0
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return nil
	}
	var out []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1<<20), 256<<20)
	for sc.Scan() {
		if !bytes.Contains(sc.Bytes(), []byte(`"user_message"`)) {
			continue
		}
		var l struct {
			Type    string `json:"type"`
			Payload struct {
				Type    string `json:"type"`
				Message string `json:"message"`
			} `json:"payload"`
		}
		if json.Unmarshal(sc.Bytes(), &l) == nil && l.Type == "event_msg" && l.Payload.Type == "user_message" {
			if t := strings.TrimSpace(l.Payload.Message); t != "" {
				out = append(out, t)
			}
		}
	}
	return out
}
