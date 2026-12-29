// Package hub 管所有会话：起 agent、转发审批 / 提问、决定「这句话是插话还是新开一轮」、
// 记日志、广播给前端。
package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/agents/claude"
	"github.com/gerdr-dev/gerdr/agents/codex"
	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
	"github.com/gerdr-dev/gerdr/internal/agentwire"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// AgentDef 描述一种 agent。内置 claude / codex / native（gerdr 自己的，直接调模型接口，config.json 的 llm 配了模型才能用）；用户可以在 config.json 的 agents 里加两种：
//   - 变体（Base = claude / codex）：同一个适配器、换一套启动参数 —— 典型是「claude 2」：
//     同一个 Claude Code、另一个账号（Env 里给 ANTHROPIC_API_KEY，或者给一个单独的 CLAUDE_CONFIG_DIR 在里面 /login）。
//     每个变体是一个**单独的适配器实例**（各自的进程、各自的会话记录目录），会话按变体 id 记，不会串到原版上去。
//   - 外部 ACP agent（Command）：自己会说 ACP 的程序。
//
// 变体也是「角色」：可以带一段追加的系统提示（Prompt），只给挑出来的 skill / MCP（Skills / MCP，nil = 照全局设置），
// 新会话的默认模式 / 模型另存在 config.json 的 defaultModes / defaultConfig（按 agent id，内置的三个也一样，见 NewDefaults）。
// 角色可以基于 native（Gerdr Agent）：它没有可执行文件，Bin / Args / Env 不起作用。
type AgentDef struct {
	ID      string            `json:"id"`
	Name    string            `json:"name"`
	Command []string          `json:"command,omitempty"` // 外部 agent 的启动命令；内置的为空
	Base    string            `json:"base,omitempty"`    // claude / codex / native：变体
	Bin     string            `json:"bin,omitempty"`     // 变体：换一个可执行文件（空 = 和原版一样找）
	Args    []string          `json:"args,omitempty"`    // 变体：追加的命令行参数
	Env     map[string]string `json:"env,omitempty"`     // variants and external agents: environment variables
	Prompt  string            `json:"prompt,omitempty"`  // 变体：追加的系统提示
	// Providers：引擎是 native 时只用这几个模型服务商（config.json llm.providers 的 id）；空 = 全部。
	Providers []string `json:"providers,omitempty"`
	// Skills / MCP：只给这几个（按名字）。不写 = 照全局设置；写了空列表 = 一个都不给。
	Skills []string `json:"skills"`
	MCP    []string `json:"mcp"`
	// Icon: a built-in glyph picked in Settings → Agent (ui/src/components/AgentGlyph.tsx); only the UI reads it.
	Icon  string `json:"icon,omitempty"`
	Color string `json:"color,omitempty"` // a palette key recolouring the icon; same file
	// ShowThinking: how the UI shows reasoning blocks for this agent ("expanded" | "latest" | "collapsed"; empty = expanded,
	// or the legacy top-level showThinking). UI-only; changing it must not restart the agent process.
	ShowThinking string `json:"showThinking,omitempty"`
	// Hidden: built-in ones only (claude / codex / native). Taken out of the agent lists (Settings → Agent, the
	// new-session picker, `gerdr session agents`) — "deleted" for the person. The engine itself stays: sessions
	// already on it carry on, roles built on it keep working, and it comes back when this is cleared.
	Hidden bool `json:"hidden,omitempty"`
	// Addon: the add-on that brings this agent (WithAddonAgents); never in config.json.
	Addon string `json:"-"`
}

// only：这个角色对 skill / MCP 的限定。
func (d AgentDef) only() ext.Only { return ext.Only{Skills: d.Skills, MCP: d.MCP} }

func (d AgentDef) envList() []string {
	keys := make([]string, 0, len(d.Env))
	for k := range d.Env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	home, _ := os.UserHomeDir()
	for _, k := range keys {
		v := d.Env[k]
		// 子进程不经过 shell，没人替你展开 ~（CLAUDE_CONFIG_DIR=~/.claude-2 会变成当前目录下一个叫「~」的目录）
		if v == "~" || strings.HasPrefix(v, "~/") {
			v = filepath.Join(home, v[1:])
		}
		out = append(out, k+"="+v)
	}
	return out
}

// builtinNames: the built-in agents' names when config.json doesn't rename them.
var builtinNames = map[string]string{"claude": "Claude Code", "codex": "Codex", "native": edition.Rename("Gerdr Agent")}

// ValidAgentDefs picks the usable entries of config.json's agents (a variant or an external command, ids unique) and
// fills in missing names. An entry with a built-in id (claude / codex / native) edits that built-in agent: its own
// name, icon, prompt, skills / MCP, launch settings, or Hidden. Its engine is always itself.
func ValidAgentDefs(in []AgentDef) []AgentDef {
	var out []AgentDef
	seen := map[string]bool{}
	for _, a := range in {
		if a.ID == "" || seen[a.ID] {
			continue
		}
		if builtinAgent(a.ID) {
			if (a.Base != "" && a.Base != a.ID) || len(a.Command) > 0 {
				continue
			}
			a.Base = a.ID
			if a.Name == "" {
				a.Name = builtinNames[a.ID]
			}
			seen[a.ID] = true
			out = append(out, a)
			continue
		}
		if p, ok := presetAgent(a); ok {
			seen[a.ID] = true
			out = append(out, p)
			continue
		}
		if a.Addon == "" {
			a.Hidden = false // a role is deleted outright; built-in, preset and add-ons' agents would only come back
		}
		if a.Base != "" && !builtinAgent(a.Base) {
			continue
		}
		if a.Base == "" && len(a.Command) == 0 {
			continue
		}
		if a.Name == "" {
			a.Name = a.ID
		}
		seen[a.ID] = true
		out = append(out, a)
	}
	return out
}

// WithAddonAgents is config.json's agents with the ones add-ons bring (addons.Manager.Agents) after them. An entry with
// an add-on agent's id edits it: what the entry leaves out is the add-on's, so taking one off the list is only
// {id, hidden}. A role of the person's own that happens to have the id (another engine, a command) stays theirs.
func WithAddonAgents(defs, brought []AgentDef) []AgentDef {
	out := append([]AgentDef(nil), defs...)
	for _, b := range brought {
		if builtinAgent(b.ID) || IsPresetAgent(b.ID) {
			continue
		}
		i := slices.IndexFunc(out, func(d AgentDef) bool { return d.ID == b.ID })
		if i < 0 {
			out = append(out, b)
			continue
		}
		d := out[i]
		if len(d.Command) > 0 || (d.Base != "" && d.Base != b.Base) {
			continue
		}
		if d.Base == "" { // written by hand or by the CLI; Settings saves every field
			if d.Prompt == "" {
				d.Prompt = b.Prompt
			}
			if d.Icon == "" && d.Color == "" {
				d.Icon, d.Color = b.Icon, b.Color
			}
		}
		if d.Name == "" {
			d.Name = b.Name
		}
		if len(d.Providers) == 0 {
			d.Providers = b.Providers
		}
		d.Base, d.Addon = b.Base, b.Addon
		out[i] = d
	}
	return out
}

// builtinAgent：内置的三个（不是变体、不是外部命令）。
func builtinAgent(id string) bool { return id == "claude" || id == "codex" || id == "native" }

// presetAgents: external ACP agents listed by themselves, like the built-in ones, once their program is on this
// computer: nobody has to know the command line and add them in Settings first. They run as any external agent does
// (Command); a config.json entry with the same id edits one (name, icon, command, env, prompt, Hidden), as for
// claude / codex. Prompt is the default until such an entry exists: the progress-notes line the built-in engines carry
// in their own prompts, here where the person can change or delete it (agentwire.ExternalPrompt).
var presetAgents = map[string]AgentDef{
	"agy": {ID: "agy", Name: "Antigravity", Command: []string{"agy", "acp"}, Icon: "spark", Prompt: acpx.ProgressHint},
}

// findPresetBin: whether a preset's program is installed (a variable so tests don't depend on this computer's PATH).
var findPresetBin = sysenv.FindBin

// IsPresetAgent: id is one of presetAgents (the CLI treats it like a built-in one: hide / restore, edit in place).
func IsPresetAgent(id string) bool { _, ok := presetAgents[id]; return ok }

// presetAgent: a preset's definition, as an entry in config.json edits it (missing command / name filled in).
func presetAgent(a AgentDef) (AgentDef, bool) {
	p, ok := presetAgents[a.ID]
	if !ok || a.Base != "" {
		return a, false
	}
	if len(a.Command) == 0 {
		a.Command = p.Command
	}
	if a.Name == "" {
		a.Name = p.Name
	}
	if a.Icon == "" && a.Color == "" {
		a.Icon = p.Icon
	}
	return a, true
}

// PresetEngine: a preset ACP agent as Settings shows it among the engines (Claude Code, Codex, Gerdr): its command
// and whether its program is on this computer. Kept apart from Agents(), which drops a preset a role already runs.
type PresetEngine struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Command   []string `json:"command"`
	Installed bool     `json:"installed"`
	// Prompt: the default prompt a new agent on this engine starts with (Settings fills it in, editable)
	Prompt string `json:"prompt,omitempty"`
}

// PresetEngines: every preset with whether it is installed, sorted by id.
func PresetEngines() []PresetEngine {
	out := make([]PresetEngine, 0, len(presetAgents))
	for id, p := range presetAgents {
		_, err := findPresetBin(p.Command[0])
		out = append(out, PresetEngine{ID: id, Name: p.Name, Command: p.Command, Installed: err == nil, Prompt: p.Prompt})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// runsProgram: d is an external agent started by this program (its command's first word, by file name).
func runsProgram(d AgentDef, prog string) bool {
	return d.Base == "" && len(d.Command) > 0 && filepath.Base(d.Command[0]) == prog
}

type Options struct {
	PluginDefaults func() ext.PluginDefaults // snapshotted for new sessions, never applied retroactively
	// noFlusher: tests that call flush / unloadIdle themselves. The flusher calling unloadIdle at the same time as
	// the test made two of them run at once (in production only the flusher calls it), unloading more than asked.
	noFlusher bool

	Dir         string // ~/.gerdr
	ClaudeIdle  time.Duration
	ExtraAgents []AgentDef
	// AgentOrder: display order of agents (config.json agentOrder), by id (claude, codex, native, or role ids).
	// Unlisted agents follow in default order; unknown ids are ignored.
	AgentOrder []string
	Log        *slog.Logger
	Ext        *ext.Manager // skill / MCP 从哪来；nil = 全用 agent 自己的
	// Routes: model API addresses add-ons' services serve locally (internal/addons/routes.go); agents pointed at one
	// talk to the service instead. nil = none.
	Routes Routes
	// LLM：native agent 的模型配置（config.json 的 llm），每次现取。nil = 没配。
	LLM func() native.Config
	// AddonStatus: an add-on's service's status line, said when an agent it brings has no models. nil = none.
	AddonStatus func(addon string) string
	// Defaults：新会话的默认模式 / 模型（config.json 的 defaultModes / defaultConfig），按 agent id，每次现取。
	Defaults func(agent string) NewDefaults
	// SkillDirs: extra skill folders for a session beyond its Record.SkillDirs, worked out when it starts or
	// resumes (the server: a session in a Work directory gets that Work's skills/). nil = none.
	SkillDirs func(rec Record) []string
	// MCP: MCP servers a session's agent gets from gerdr (the tools of the panel it works for: `gerdr panel
	// mcp`), worked out on every new / resume / load like SkillDirs. nil = none.
	MCP func(rec Record) []acp.McpServer
	// Project: the project a session is in, handed to the adapter as _meta project (agentwire.ProjectKey) on every
	// new / resume / load, for the project's skill / MCP limit (ext.Manager.ForProject). nil = Record.Project.
	Project func(rec Record) string
	// Artifacts: the folder a session's artifacts go in (docs/dev/ARTIFACTS.md), handed to the adapter as _meta
	// artifactsDir on every new / resume / load; it may not exist yet. nil = Record.ArtifactsDir.
	Artifacts func(rec Record) string
	// SkillUpdates: the global setting for telling sessions their skill files changed (skillnote.go), read on every
	// message; a session's Record.SkillUpdates overrides it. nil = on.
	SkillUpdates func() bool
}

// mcpFor is the MCP servers handed to the agent for a session: never nil (ACP wants a list). An external ACP agent
// also gets gerdr's own MCP servers here, the only way it can (agentwire.ExternalMCP); gerdr's adapters get those
// from the ext settings themselves.
func (h *Hub) mcpFor(rec Record) []acp.McpServer {
	out := []acp.McpServer{}
	if h.opt.MCP != nil {
		if l := h.opt.MCP(rec); l != nil {
			out = append(out, l...)
		}
	}
	if def, ok := h.agentDef(rec.Agent); ok && len(def.Command) > 0 {
		h.mu.Lock()
		c := h.hosts[rec.Agent]
		h.mu.Unlock()
		var caps acp.McpCapabilities
		if c != nil {
			caps = c.Info.AgentCapabilities.McpCapabilities
		}
		meta := map[string]any{}
		h.extMeta(rec, meta)
		out = append(out, agentwire.ExternalMCP(h.opt.Ext.Scoped(def.only()), acpx.Meta(meta), caps)...)
	}
	return out
}

// extMeta adds what decides a session's skills / MCP / extra instructions to the _meta of a new / resume / load:
// its extra skill folders, its project, its system file, its artifacts folder and where its agent works now.
// panelOf is the panel a conversation works for: its own panel tag, the panel its bot lives in, or, for a helper a panel's conversation started,
// the panel of the one it reports to (worker → helper → helper's helper; server.panelOf does the same for triggers, bots aside).
// Never called with h.mu held.
func (h *Hub) panelOf(rec Record) string {
	tags, up := rec.Tags, rec.ReportTo
	for range 4 {
		if p := tags["panel"]; p != "" {
			return p
		}
		// A bot's conversation works for the panel the bot lives in (its key is <panel>:<id>)
		if b, _, ok := strings.Cut(tags["bot"], ":"); ok && b != "" {
			return b
		}
		if up == "" {
			return ""
		}
		s, err := h.Session(up)
		if err != nil {
			return ""
		}
		sum := s.Summary()
		tags, up = sum.Tags, sum.ReportTo
	}
	return ""
}

func (h *Hub) extMeta(rec Record, meta map[string]any) {
	if roots := h.skillRoots(rec); len(roots) > 0 {
		meta["skillRoots"] = roots
	}
	p := rec.Project
	if h.opt.Project != nil {
		p = h.opt.Project(rec)
	}
	if p != "" {
		meta["project"] = p
	}
	if ids := rec.Tags[ext.PluginTag]; ids != "" {
		meta[ext.PluginTag] = ids
	}
	if b := rec.Tags["bot"]; b != "" {
		meta["bot"] = b // agentwire.BotKey: the bot's own MCP and what it switches off
	}
	if p := h.panelOf(rec); p != "" {
		meta["panel"] = p // agentwire.PanelKey
	}
	if rec.SystemFile != "" {
		meta["systemFile"] = rec.SystemFile
	}
	a := rec.ArtifactsDir
	if h.opt.Artifacts != nil {
		a = h.opt.Artifacts(rec)
	}
	if a != "" {
		meta["artifactsDir"] = a
	}
	// Where the agent moved itself (a worktree): the resume's cwd is the session's home, and an agent that can't
	// restore its own move (Codex: the cwd given wins) goes back there from this instead (acpx.WorkdirKey).
	if rec.Workdir != "" {
		meta[acpx.WorkdirKey] = rec.Workdir
	}
}

// skillRoots: the extra skill folders a session's agent gets (Record.SkillDirs + Options.SkillDirs), existing ones.
func (h *Hub) skillRoots(rec Record) []string {
	dirs := append([]string(nil), rec.SkillDirs...)
	if h.opt.SkillDirs != nil {
		dirs = append(dirs, h.opt.SkillDirs(rec)...)
	}
	var out []string
	seen := map[string]bool{}
	for _, d := range dirs {
		if st, err := os.Stat(d); err == nil && st.IsDir() && !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	return out
}

// NewDefaults：一种 agent（或角色）新开会话时用的模式和配置项（model / effort…，键是 agent 报的配置项 id）。
type NewDefaults struct {
	Mode   string
	Config map[string]string
}

// extra：设置里改了会热换，所以不放在 opt 里读；单独一把锁（Summary 持着会话锁时要读它，而 h.mu 的顺序是先 hub 后会话）。
func (h *Hub) extra() []AgentDef {
	h.defsMu.RLock()
	defer h.defsMu.RUnlock()
	return h.defs
}

func (h *Hub) agentOrder() []string {
	h.defsMu.RLock()
	defer h.defsMu.RUnlock()
	return h.order
}

// SetAgentOrder updates the display order of Agents() (config.json agentOrder). Display-only: running hosts stay up.
func (h *Hub) SetAgentOrder(order []string) {
	cp := append([]string(nil), order...)
	h.defsMu.Lock()
	h.order = cp
	h.defsMu.Unlock()
}

// SetAgents closes hosts whose effective launch settings changed. Their sessions reattach on next use.
func (h *Hub) SetAgents(defs []AgentDef) {
	defs = ValidAgentDefs(defs)
	h.mu.Lock()
	h.defsMu.Lock()
	old := h.defs
	h.defs = defs
	h.defsMu.Unlock()
	var stale []*agenthost.Host
	for id, c := range h.hosts {
		// A built-in host can already be running before its first config entry is saved.
		before, _ := agentDefinition(old, id)
		after, ok := agentDefinition(defs, id)
		if !ok || !sameProcess(before, after) {
			stale = append(stale, c)
			delete(h.hosts, id)
		}
	}
	h.mu.Unlock()
	for _, c := range stale {
		c.Close()
	}
}

// sameProcess: whether a running host started from a still matches b. Name is display-only (read live from
// h.extra() wherever it shows), so a rename must not close the host: closing it cuts every running turn on it off
// ("peer disconnected before response").
func sameProcess(a, b AgentDef) bool {
	a.Name, b.Name = "", ""
	a.Icon, b.Icon, a.Color, b.Color = "", "", "", ""
	a.ShowThinking, b.ShowThinking = "", ""
	a.Hidden, b.Hidden = false, false
	return reflect.DeepEqual(a, b)
}

// Base：这个 agent 实际是哪一种（claude / codex / 外部 agent 自己的 id）。界面上图标、哪些功能可用都按它判断。
func (h *Hub) Base(agent string) string {
	if builtinAgent(agent) {
		return agent
	}
	for _, d := range h.extra() {
		if d.ID == agent && d.Base != "" {
			return d.Base
		}
	}
	return agent
}

type Hub struct {
	// stopFlush ends the flusher; flushDone is closed once it has (Close waits for it: no write after Close returns).
	stopFlush chan struct{}
	flushDone chan struct{}
	closeOnce sync.Once
	// closed: set by Close once its last flush is done; nothing is written into the directory after (a turn the
	// closing hosts end still emits, but the next start adopts it: adoptOrphanTurn).
	closed atomic.Bool
	// Elsewhere: a session this hub doesn't hold but can report to, on another computer this one drives
	// (docs/dev/MULTIHOST.md); ok = it exists, next = where it reports to itself (to catch loops). nil = none.
	Elsewhere func(id string) (next string, ok bool)
	// Ended: a session's conversation ended for the person — closed (no pane shows it any more, or `gerdr session
	// close`), deleted, or cleared (/clear: the tab goes on with a new, empty conversation). What was tied to that
	// conversation goes with it, like Claude Code's background tasks when its session closes (the waits:
	// server/waitsapi.go; its helpers: server/report.go endHelpers). why: "closed" / "deleted" / "cleared". nil = nobody
	// cares. Called outside the hub's locks.
	Ended func(id, why string)

	opt  Options
	log  *slog.Logger
	cmds *cmdCache

	// The last summary broadcast per session, as JSON (subs.go sameAsSent). Many callers broadcast "something may
	// have changed", and about one push in eight (measured while agents ran) was identical to the one before. Each
	// costs every client a store update: on a phone with hundreds of sessions ~10ms of main thread, frames dropped.
	sentMu sync.Mutex
	sent   map[string][]byte

	// cmdSets: command lists by content, so a Summary carries a key instead of the list (commands.go)
	cmdSets cmdSets
	optSets optSets // mode / option lists by content, the same way (commands.go)
	opts    *optCache

	mu       sync.Mutex
	hosts    map[string]*agenthost.Host // agent id → 连接（懒起）
	starting map[string]chan struct{}
	sessions map[string]*Session // gerdr id → 会话
	byAgent  map[string]*Session // agent:acpSessionId → 会话
	// early：agent 在 session/new 的响应之前就推过来的通知（斜杠命令列表多半是这么来的），
	// 那时这边还没登记这个会话。攒着，登记时补上；不攒的话 codex 新会话里打 / 什么都没有。
	early map[string][]earlyUpdate
	subs  map[*Sub]struct{}
	seq   int64
	// 增量补发（Watch 带 since）靠这两个判断前端手里那份还能不能接着用，见 Watch。
	bootSeq int64            // 载入完旧日志时的序号：重启前拿到的（≤ 它）都不信
	resetAt map[string]int64 // 会话 id → 最近一次整份重推（撤回 / 回退 / 清空改写了日志）时的序号，≤ 它的都不信
	drafts  map[string]Draft // session id → unsent composer text, shared by every device (draft.go)

	indexMu sync.Mutex // serializes snapshots and their replacement of sessions/index.json

	defsMu sync.RWMutex
	defs   []AgentDef // config.json 里的 agents（变体 + 外部 agent）
	order  []string   // config.json agentOrder: display order by agent id

	usageOnce sync.Once
	usage     *usageCache // 用量额度的缓存（usage.go）

	turns *turnLog // one line per finished turn (turns.go); nil without a data directory

	loginMu sync.Mutex
	logins  map[string]*claude.LoginRun // agent id → its latest sign-in from the page (login.go)
}

func New(opt Options) (*Hub, error) {
	if opt.Log == nil {
		opt.Log = slog.Default()
	}
	if err := os.MkdirAll(filepath.Join(opt.Dir, "sessions"), 0o700); err != nil {
		return nil, err
	}
	h := &Hub{
		opt: opt, log: opt.Log,
		hosts: map[string]*agenthost.Host{}, starting: map[string]chan struct{}{},
		sessions: map[string]*Session{}, byAgent: map[string]*Session{}, early: map[string][]earlyUpdate{}, subs: map[*Sub]struct{}{},
		resetAt: map[string]int64{}, drafts: map[string]Draft{},
	}
	h.defs = ValidAgentDefs(opt.ExtraAgents)
	h.order = append([]string(nil), opt.AgentOrder...)
	h.cmds = newCmdCache(opt.Dir)
	if opt.Dir != "" {
		h.turns = newTurnLog(opt.Dir)
	}
	h.opts = newOptCache(opt.Dir)
	if err := h.load(); err != nil {
		return nil, err
	}
	h.bootSeq = h.seq
	// 等 hub 整个建好再去核对没收尾的轮次（要起 agent、广播事件）
	for _, s := range h.sessions {
		if s.orphanSince > 0 {
			go s.adoptOrphanTurn(s.orphanSince)
		}
	}
	h.stopFlush = make(chan struct{})
	if !opt.noFlusher {
		h.flushDone = make(chan struct{})
		go h.flusher()
	}
	return h, nil
}

// Agents 列出能用的 agent（available 表示本机找得到它）。
func (h *Hub) Agents() []map[string]any {
	var out []map[string]any
	_, cerr := sysenv.FindClaude()
	_, xerr := sysenv.FindCodex()
	// The built-in three first, as config.json edits them; then the roles. A hidden built-in one isn't listed.
	list := []AgentDef{}
	for _, id := range []string{"claude", "codex", "native"} {
		d, _ := h.agentDef(id)
		if d.Hidden {
			continue
		}
		// Gerdr Agent without a model configured isn't listed: most people only use claude / codex, and an option
		// that can never work is noise
		if id == "native" && native.Available(h.llm().Only(d.Providers)) != nil {
			continue
		}
		list = append(list, d)
	}
	extra := h.extra()
	for _, a := range extra {
		if !builtinAgent(a.ID) && !a.Hidden {
			list = append(list, a)
		}
	}
	// A preset nobody edited: listed once its program is installed, unless a role of the person's already runs it
	// (an "Antigravity" they added from the presets before this existed would show twice).
presets:
	for id, p := range presetAgents {
		prog := p.Command[0]
		for _, a := range extra {
			if a.ID == id || runsProgram(a, prog) {
				continue presets
			}
		}
		if _, err := findPresetBin(prog); err == nil {
			list = append(list, p)
		}
	}
	if order := h.agentOrder(); len(order) > 0 && len(list) > 1 {
		rank := make(map[string]int, len(order))
		for _, id := range order {
			if _, dup := rank[id]; !dup {
				rank[id] = len(rank)
			}
		}
		tail := len(rank)
		sort.SliceStable(list, func(i, j int) bool {
			ri, oki := rank[list[i].ID]
			if !oki {
				ri = tail
			}
			rj, okj := rank[list[j].ID]
			if !okj {
				rj = tail
			}
			return ri < rj
		})
	}
	for _, a := range list {
		m := map[string]any{"id": a.ID, "name": a.Name, "available": true}
		if !builtinAgent(a.ID) {
			m["base"] = a.Base // a role's engine; the built-in ones are their own (and readers tell roles by it)
		}
		if a.Addon != "" {
			// Not in the page's copy of config.json: what its settings row and editor start from
			m["addon"], m["providers"] = a.Addon, a.Providers
		}
		// prompt: what the role is for, in the user's words — what a coordinator (a board's router) picks it by
		if a.Prompt != "" {
			m["prompt"] = a.Prompt
		}
		if a.Icon != "" {
			m["icon"] = a.Icon
		}
		if a.Color != "" {
			m["color"] = a.Color
		}
		// install: the command that installs it, where that is all it takes (sysenv.NotFoundError)
		builtin := func(err error) {
			m["available"], m["error"] = err == nil, errStr(err)
			var nf *sysenv.NotFoundError
			if errors.As(err, &nf) && nf.Install != "" && builtinAgent(a.ID) {
				m["install"] = nf.Install
			}
		}
		switch {
		case a.Base != "" && a.Base != "native" && a.Bin != "":
			if _, err := sysenv.FindBin(a.Bin); err != nil {
				m["available"], m["error"] = false, err.Error()
			}
		case a.Base == "claude":
			builtin(cerr)
		case a.Base == "codex":
			builtin(xerr)
		case a.Base == "native":
			err := native.Available(h.llm().Only(a.Providers))
			if err != nil && a.Addon != "" {
				// Its models come from the add-on's service: signed out, most likely, and the service says so
				why := ""
				if h.opt.AddonStatus != nil {
					why = h.opt.AddonStatus(a.Addon)
				}
				if why == "" {
					why = i18n.S("扩展还没给出可用的模型", "the add-on has brought no models yet")
				}
				err = fmt.Errorf(i18n.S("%s（设置 → 扩展 → %s）", "%s (Settings → Add-ons → %s)"), why, a.Addon)
			} else if err != nil && len(a.Providers) > 0 && len(h.llm().Only(a.Providers).Providers) == 0 {
				// 勾的服务商都被删了（比 Available 那句「去加一个」更说得清）
				err = fmt.Errorf(i18n.S("勾的服务商（%s）已经删了：编辑它重新勾一个", "The selected providers (%s) have been deleted: edit it to pick another"), strings.Join(a.Providers, i18n.S("、", ", ")))
			}
			m["available"], m["error"] = err == nil, errStr(err)
		}
		out = append(out, m)
	}
	// options：这种 agent 上次报的模式 / 配置项（optCache），设置里编辑「新会话默认」时拿它画下拉框。
	// 新加的角色还没开过会话，用它底子的。
	for _, m := range out {
		id, _ := m["id"].(string)
		o, ok := h.opts.get(id)
		if !ok {
			o, ok = h.opts.get(h.Base(id))
		}
		// On Gerdr Agent's engine: what its providers have now. The last conversation's list goes stale without another
		// one to report it, as providers change with an add-on's sign-in or settings; and an add-on's agent never run
		// would show the plain Gerdr Agent's models, none of them its own.
		if d, ok1 := h.agentDef(id); ok1 && h.Base(id) == "native" {
			if o.Config = h.llm().Only(d.Providers).SessionOptions("", ""); o.Modes == nil {
				o.Modes = native.SessionModes()
			}
			ok = true
		}
		if ok {
			if o.Modes != nil {
				o.Modes = h.cachedFullAccess(id, o.Modes)
				o.Config = withoutModeOption(o.Modes.AvailableModes, o.Config)
			}
			m["options"] = o
			// models / efforts: the values `start` takes as model / effort, with the names people see in the picker.
			// A coordinator (a panel's router, an agent running `gerdr session agents`) picks from these; without
			// them it only knew aliases like "fable" and couldn't tell which version they meant.
			if c := optionChoices(o.Config, "model"); len(c) > 0 {
				m["models"] = c
			}
			if c := optionChoices(o.Config, "effort"); len(c) > 0 {
				m["efforts"] = c
			}
			// modes: what `start` takes as mode (claude: default / acceptEdits / plan / auto; codex: its own; a role:
			// its engine's). Each agent names its own, so a panel can't hard-code them (codex's full-access was missing
			// from the Superagent's list).
			if o.Modes != nil && len(o.Modes.AvailableModes) > 0 {
				var c []map[string]any
				for _, x := range o.Modes.AvailableModes {
					v := map[string]any{"id": string(x.Id), "name": x.Name}
					if x.Description != nil && *x.Description != "" {
						v["description"] = *x.Description
					}
					c = append(c, v)
				}
				m["modes"] = c
			}
		}
	}
	return out
}

// optionChoices lists a select option's values as {id, name, description?}; nil when the agent has no such option.
func optionChoices(opts []acp.SessionConfigOption, id string) []map[string]any {
	sel, ok := selectOption(opts, id)
	if !ok {
		return nil
	}
	var out []map[string]any
	for _, x := range selectValues(sel) {
		c := map[string]any{"id": string(x.Value), "name": x.Name}
		if x.Description != nil && *x.Description != "" {
			c["description"] = *x.Description
		}
		out = append(out, c)
	}
	return out
}

// selectValues: every value a select option offers, grouped or not.
func selectValues(o *acp.SessionConfigOptionSelect) []acp.SessionConfigSelectOption {
	var out []acp.SessionConfigSelectOption
	if u := o.Options.Ungrouped; u != nil {
		out = append(out, *u...)
	}
	if g := o.Options.Grouped; g != nil {
		for _, grp := range *g {
			out = append(out, grp.Options...)
		}
	}
	return out
}

// LLM is the configured models (config.json llm, keys filled in): for one-off calls outside a session (g.llm).
func (h *Hub) LLM() native.Config { return h.llm() }

func (h *Hub) llm() native.Config {
	if h.opt.LLM == nil {
		return native.Config{}
	}
	return h.opt.LLM()
}

// Routes: API addresses served locally (addons.Services).
type Routes interface {
	// Rewrite: the address agent (its id: claude, codex, a role) configured with base uses instead; "" = base.
	Rewrite(agent, base string) string
}

// routesFor is r as one agent sees it, for the adapters (claude.Routes / codex.Routes).
type routesFor struct {
	r     Routes
	agent string
}

func (x routesFor) Rewrite(base string) string { return x.r.Rewrite(x.agent, base) }

// claudeRoutes / codexRoutes: nil interfaces when there are no routes, so the adapters skip working out addresses.
func claudeRoutes(r Routes, agent string) claude.Routes {
	if r == nil {
		return nil
	}
	return routesFor{r, agent}
}

func codexRoutes(r Routes, agent string) codex.Routes {
	if r == nil {
		return nil
	}
	return routesFor{r, agent}
}

// routeLLM points providers whose address an add-on serves locally at that service (internal/addons/routes.go). The
// config is read for each model call, so a route taking effect or going away applies from the next call on.
func routeLLM(c native.Config, r Routes, agent string) native.Config {
	if r == nil {
		return c
	}
	ps := make([]native.Provider, len(c.Providers))
	copy(ps, c.Providers)
	for i := range ps {
		if to := r.Rewrite(agent, ps[i].BaseURL); to != "" {
			ps[i].BaseURL = to
		}
	}
	c.Providers = ps
	return c
}

func errStr(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// agentDef: an agent's definition. A built-in one is always there (hidden or not: sessions on it keep working),
// as config.json edits it.
func (h *Hub) agentDef(id string) (AgentDef, bool) {
	return agentDefinition(h.extra(), id)
}

func agentDefinition(defs []AgentDef, id string) (AgentDef, bool) {
	for _, a := range defs {
		if a.ID == id {
			return a, true
		}
	}
	if builtinAgent(id) {
		return AgentDef{ID: id, Name: builtinNames[id], Base: id}, true
	}
	if p, ok := presetAgents[id]; ok {
		return p, true
	}
	return AgentDef{}, false
}

// host 拿（必要时起）某种 agent 的连接。
func (h *Hub) host(ctx context.Context, agent string) (*agenthost.Host, error) {
	for {
		h.mu.Lock()
		if c := h.hosts[agent]; c != nil {
			select {
			case <-c.Conn.Done():
				delete(h.hosts, agent)
			default:
				h.mu.Unlock()
				return c, nil
			}
		}
		if ch := h.starting[agent]; ch != nil {
			h.mu.Unlock()
			select {
			case <-ch:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		def, ok := h.agentDef(agent)
		if !ok {
			h.mu.Unlock()
			return nil, fmt.Errorf("unknown agent %q", agent)
		}
		ch := make(chan struct{})
		h.starting[agent] = ch
		h.mu.Unlock()

		c, err := h.startHost(ctx, def)
		h.mu.Lock()
		delete(h.starting, agent)
		close(ch)
		// Settings can change while a host starts. Only publish a host that matches the current definition.
		current, ok := h.agentDef(agent)
		if !ok || !sameProcess(def, current) {
			h.mu.Unlock()
			if c != nil {
				c.Close()
			}
			continue
		}
		if err == nil {
			h.hosts[agent] = c
			// 连接换了：之前挂在旧连接上的会话都要重新接一次。
			for _, s := range h.sessions {
				if s.rec.Agent == agent {
					s.mu.Lock()
					s.attached = false
					s.mu.Unlock()
				}
			}
		}
		h.mu.Unlock()
		return c, err
	}
}

func (h *Hub) startHost(ctx context.Context, def AgentDef) (*agenthost.Host, error) {
	agent := def.ID
	log := h.log.With("agent", agent)
	handler := &agentHandler{h: h, agent: agent}
	sctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	base := def.Base
	if builtinAgent(agent) {
		base = agent
	}
	// 角色限定了 skill / MCP 的，给它一个只看得见挑中那几个的 ext（设置、目录还是同一份）
	em := h.opt.Ext.Scoped(def.only())
	switch base {
	case "claude":
		return agenthost.StartInProc(sctx, claude.New(log, claude.Options{IdleTimeout: h.opt.ClaudeIdle, Ext: agentwire.ClaudeExt(em), Bin: def.Bin, Args: def.Args, Env: append(def.envList(), agentwire.ClaudeNoMemoryEnv...), Prompt: def.Prompt, AppendPrompt: agentwire.SessionPrompt(em), Routes: claudeRoutes(h.opt.Routes, agent)}), handler, log)
	case "codex":
		return agenthost.StartInProc(sctx, codex.NewWith(log, agentwire.CodexExt(em), codex.Options{Bin: def.Bin, Args: append(append([]string(nil), agentwire.CodexNoMemoryArgs...), def.Args...), Env: def.envList(), Prompt: def.Prompt, AppendPrompt: agentwire.SessionPrompt(em), Routes: codexRoutes(h.opt.Routes, agent)}), handler, log)
	case "native":
		// 基于 Gerdr Agent 的角色和原版共用会话目录（id 是 uuid，撞不了）和记忆：记忆是人的偏好、项目的约定，不分角色
		return agenthost.StartInProc(sctx, native.New(log, agentwire.NativeOptions(filepath.Join(h.opt.Dir, "native"), em, func() native.Config { return routeLLM(h.llm().Only(def.Providers), h.opt.Routes, agent) }, def.Prompt)), handler, log)
	}
	home, _ := os.UserHomeDir()
	return agenthost.StartProcess(sctx, def.Command, def.envList(), home, handler, log)
}

// Close 关掉所有 agent。
func (h *Hub) Close() {
	h.closeOnce.Do(func() {
		if h.stopFlush != nil {
			close(h.stopFlush)
		}
		if h.flushDone != nil {
			<-h.flushDone
		}
	})
	h.mu.Lock()
	hosts := h.hosts
	h.hosts = map[string]*agenthost.Host{}
	ss := make([]*Session, 0, len(h.sessions))
	for _, s := range h.sessions {
		ss = append(ss, s)
	}
	h.mu.Unlock()
	for _, s := range ss {
		s.flush(true)
	}
	h.saveIndex()
	h.closed.Store(true)
	for _, c := range hosts {
		c.Close()
	}
}

// ---- agent → hub ----

type agentHandler struct {
	h     *Hub
	agent string
}

func (a *agentHandler) find(sid acp.SessionId) *Session {
	a.h.mu.Lock()
	defer a.h.mu.Unlock()
	return a.h.byAgent[a.agent+":"+string(sid)]
}

type earlyUpdate struct {
	at time.Time
	u  acp.SessionUpdate
}

func (a *agentHandler) OnUpdate(n acp.SessionNotification) {
	key := a.agent + ":" + string(n.SessionId)
	a.h.mu.Lock()
	s := a.h.byAgent[key]
	if s == nil {
		// 只留几秒、几条：真正没人认领的（比如已经删掉的会话迟到的流）别一直占着内存。
		now := time.Now()
		for k, v := range a.h.early {
			if now.Sub(v[len(v)-1].at) > 10*time.Second {
				delete(a.h.early, k)
			}
		}
		if q := a.h.early[key]; len(q) < 32 {
			a.h.early[key] = append(q, earlyUpdate{now, n.Update})
		}
	}
	a.h.mu.Unlock()
	if s != nil {
		s.onUpdate(n.Update)
	}
}

// claimEarly 取走这个 key 下攒着的通知（调用方持有 h.mu）。
func (h *Hub) claimEarly(key string) []earlyUpdate {
	q := h.early[key]
	delete(h.early, key)
	return q
}

func replayEarly(s *Session, q []earlyUpdate) {
	for _, e := range q {
		s.onUpdate(e.u)
	}
}

func (a *agentHandler) OnPermission(ctx context.Context, req acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	s := a.find(req.SessionId)
	if s == nil {
		return acp.RequestPermissionResponse{Outcome: acp.NewRequestPermissionOutcomeCancelled()}, nil
	}
	return s.askPermission(ctx, req)
}

func (a *agentHandler) OnAsk(ctx context.Context, req acpx.AskRequest) (acpx.AskResponse, error) {
	s := a.find(req.SessionId)
	if s == nil {
		return acpx.AskResponse{Cancelled: true}, nil
	}
	return s.ask(ctx, req)
}

// ---- 持久化 ----

func (h *Hub) indexPath() string     { return filepath.Join(h.opt.Dir, "sessions", "index.json") }
func (h *Hub) scanCachePath() string { return filepath.Join(h.opt.Dir, "sessions", "scan-cache.json") }

func (h *Hub) load() error {
	b, err := os.ReadFile(h.indexPath())
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var recs []Record
	if err := json.Unmarshal(b, &recs); err != nil {
		return fmt.Errorf("sessions/index.json: %w", err)
	}
	cache := loadScanCache(h.scanCachePath())
	sessions := make([]*Session, len(recs))
	scans := make([]logScan, len(recs))
	scanErrs := make([]error, len(recs))
	prevSizes := make([]int64, len(recs))
	var misses []scanJob
	for i, r := range recs {
		s := newSession(h, r)
		s.loaded = false // read on first use (memory.go)
		sessions[i] = s
		st, err := os.Stat(s.lf.Path)
		if err != nil {
			if !os.IsNotExist(err) {
				misses = append(misses, scanJob{idx: i, path: s.lf.Path})
			}
			continue
		}
		prevSizes[i] = st.Size()
		if ce, ok := cache[r.ID]; ok && st.Size() == ce.Size && st.ModTime().UnixNano() == ce.ModNano {
			scans[i] = logScan{
				lastSeq:    ce.LastSeq,
				stopReason: ce.StopReason,
				stopError:  ce.StopError,
				lastText:   ce.LastText,
			}
			continue
		}
		misses = append(misses, scanJob{idx: i, path: s.lf.Path})
	}
	scanLogsParallel(misses)
	for _, j := range misses {
		scans[j.idx] = j.sc
		scanErrs[j.idx] = j.err
	}
	nextCache := make(map[string]scanCacheEntry, len(recs))
	for i, r := range recs {
		s := sessions[i]
		sc := scans[i]
		if scanErrs[i] != nil {
			h.log.Warn("read session log", "id", r.ID, "err", scanErrs[i])
		}
		h.seq = max(h.seq, sc.lastSeq)
		s.orphanSince = s.recoverAfterRestart(sc)
		h.sessions[r.ID] = s
		if r.AgentSessionID != "" {
			h.byAgent[r.Agent+":"+r.AgentSessionID] = s
		}
		if scanErrs[i] == nil {
			if st, err := os.Stat(s.lf.Path); err == nil {
				// If recoverAfterRestart needed to append recovery events, only cache when the append actually grew the file.
				recovered := sc.open || len(sc.shells) > 0 || len(sc.unanswered) > 0
				if !recovered || st.Size() > prevSizes[i] {
					nextCache[r.ID] = scanCacheEntry{
						Size:       st.Size(),
						ModNano:    st.ModTime().UnixNano(),
						LastSeq:    s.lastSeq,
						StopReason: s.stopReason,
						StopError:  s.stopError,
						LastText:   s.lastText,
					}
				}
			}
		}
	}
	if len(misses) > 0 || len(nextCache) != len(cache) {
		saveScanCache(h.scanCachePath(), nextCache)
	}
	h.migrateCleared()
	return nil
}

func (h *Hub) saveIndex() {
	h.indexMu.Lock()
	defer h.indexMu.Unlock()
	if h.closed.Load() {
		return
	}
	h.mu.Lock()
	recs := make([]Record, 0, len(h.sessions))
	for _, s := range h.sessions {
		s.mu.Lock()
		rec := s.rec
		rec.Config = maps.Clone(rec.Config)
		recs = append(recs, rec)
		s.mu.Unlock()
	}
	h.mu.Unlock()
	sort.Slice(recs, func(i, j int) bool { return recs[i].CreatedAt < recs[j].CreatedAt })
	b, _ := json.MarshalIndent(recs, "", "  ")
	tmp := h.indexPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err == nil {
		_ = os.Rename(tmp, h.indexPath())
	}
}

// flusher writes the sessions' logs every 2s until Close. It used to run forever: a closed hub kept writing into its
// directory, which made tests fail at random while their temp directory was being removed ("directory not empty"),
// and left a goroutine behind per Hub.
func (h *Hub) flusher() {
	defer close(h.flushDone)
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-h.stopFlush:
			return
		case <-t.C:
		}
		h.mu.Lock()
		ss := make([]*Session, 0, len(h.sessions))
		for _, s := range h.sessions {
			ss = append(ss, s)
		}
		h.mu.Unlock()
		for _, s := range ss {
			s.flush(false)
		}
		h.unloadIdle()
	}
}

func (h *Hub) nextSeq() int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.seq++
	return h.seq
}

// ---- 会话的增删查 ----

func (h *Hub) Session(id string) (*Session, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.sessions[id]
	if s == nil {
		return nil, errors.New("session not found")
	}
	return s, nil
}

func (h *Hub) List() []Summary {
	h.mu.Lock()
	ss := make([]*Session, 0, len(h.sessions))
	for _, s := range h.sessions {
		ss = append(ss, s)
	}
	h.mu.Unlock()
	out := make([]Summary, 0, len(ss))
	for _, s := range ss {
		out = append(out, s.Summary())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

type CreateOptions struct {
	pluginsResolved bool // a handoff keeps the original selection, even if empty

	Agent  string            `json:"agent"`
	Cwd    string            `json:"cwd"`
	Mode   string            `json:"mode,omitempty"`
	Config map[string]string `json:"config,omitempty"`
	// Import：接上一个在别处开过的会话（agent 自己的 session id），历史从它那儿重放。
	Import string `json:"import,omitempty"`
	Title  string `json:"title,omitempty"`
	// ContinueFrom: a gerdr session of another agent whose conversation this new session carries on (handoff.go).
	ContinueFrom string `json:"continueFrom,omitempty"`
	// Fork: with ContinueFrom, the user is forking that conversation (the same agent allowed): the new one is named
	// "Fork: <its title>" and its agent is told it is a branch, not a takeover (handoff.go).
	Fork bool `json:"fork,omitempty"`
	// ForkText: a fork with the same engine hands the history over as text (handoff.go) instead of copying the agent's
	// session (fork.go): a fresh context that starts from a summary. Off by default (the Fork dialog's tick box,
	// `gerdr session fork --text`). Another engine always gets text, there being no other way.
	ForkText bool `json:"forkText,omitempty"`
	// ForkBefore: with Fork, where the fork ends: right before this user message, the one after the reply the person
	// forked from (the chat's "Fork from here"); empty = the whole conversation. What came after is left out, so one
	// of several directions talked over in a conversation can be taken up on its own.
	ForkBefore string `json:"forkBefore,omitempty"`
	// History: the same, for a conversation that lives on another computer (docs/dev/MULTIHOST.md): its record and
	// log come along, since this hub can't read them. Any agent, the same one included: it's a move, not a switch.
	History *History `json:"history,omitempty"`
	// Tags / ReportTo / SkillDirs: see Record. ReportTo must be an existing session.
	Tags      map[string]string `json:"tags,omitempty"`
	ReportTo  string            `json:"reportTo,omitempty"`
	SkillDirs []string          `json:"skillDirs,omitempty"`
	// SystemFile: see Record.
	SystemFile string `json:"systemFile,omitempty"`
	// Project: see Record.Project. A session carried on from another (ContinueFrom) stays in that one's project.
	Project string `json:"project,omitempty"`
	// ArtifactsDir: see Record.ArtifactsDir.
	ArtifactsDir string `json:"artifactsDir,omitempty"`
	// Parent: see Record.Parent.
	Parent string `json:"parent,omitempty"`
	// Muted: see Record.Muted.
	Muted bool `json:"muted,omitempty"`
	// SkillUpdates: see Record.SkillUpdates.
	SkillUpdates *bool `json:"skillUpdates,omitempty"`
	// FromCLI: started by code (`gerdr session new`, a panel): a model / effort it names must be on offer
	// (checkConfig), and switching to the same agent is allowed.
	FromCLI bool `json:"-"`
	// NoPermissiveDefault: a permissive default mode (full access) isn't applied on its own. Set for `gerdr session
	// new`, which runs without approval (sysenv.SafeGerdrCLI refuses --mode for the same reason): a sandboxed agent
	// must not borrow the user's default to open an unguarded session. Not for panels: the user installed them, and a
	// worker the user's panel starts should get the mode the user set as default (the user, 2026-11-27).
	NoPermissiveDefault bool `json:"-"`
	// CallerModeLevel: with NoPermissiveDefault, the permissive default is still applied when its ModeLevel is no
	// higher than this: the level of the panel worker starting its `--report-to self` helper (server/sessionapi.go).
	// A helper never gets more than its caller (the user, 2026-12-07); 0 = never.
	CallerModeLevel int `json:"-"`
	// PrepareInBackground lets a person type into a fresh Codex or external ACP conversation while its agent starts.
	PrepareInBackground bool `json:"-"`
	// lazyStart: nobody is about to speak in it, so the agent's process waits for the first message
	// (acpx.MetaLazyStart). Set by continueFrom.
	lazyStart bool
}

// BuiltinMode: the mode a new session starts in when Settings has none for its agent (or role), by engine. The
// adapters' own defaults ask before everything, which is more prompting than people here want: Claude Code's classifier
// ("auto") decides instead, and Gerdr Agent runs with full access (it still asks before reading keys and credentials).
// The UI mirrors this in ui/src/lib/defaults.ts (BUILTIN_MODES) so the picker shows the same default.
var BuiltinMode = map[string]string{"claude": "auto", "native": "bypassPermissions"}

// builtinEffort is the new-session fallback for built-in engines and their roles.
const builtinEffort = "medium"

// permissive: modes that act without asking a person.
var permissive = regexp.MustCompile(`(?i)bypass|full-access|dontAsk`)

// Mode levels: how much a mode lets an agent do without asking a person, comparable across engines, so "a helper
// gets no more than the agent starting it" holds when a Claude Code worker starts a Codex helper. The same id means
// different things per engine: Codex's "auto" is a sandbox (writes only inside the workspace, no network, asks to go
// past it) while Claude Code's "auto" lets a classifier approve everything but dangerous steps, which in practice is
// full access (the user, 2026-12-07).
const (
	ModeReadOnly  = 1 // looks, doesn't touch
	ModeAsk       = 2 // asks before edits / commands
	ModeWorkspace = 3 // edits (and for codex runs) freely inside the workspace, asks past it
	ModeFull      = 4 // doesn't ask, or only for dangerous steps
)

// ModeLevel is mode's level for an agent of engine base (Hub.Base); 0 when unknown. Ids of external agents are
// guessed: a permissive-looking id is full, anything else unknown.
func ModeLevel(base, mode string) int {
	switch base {
	case "claude", "native":
		switch mode {
		case "plan":
			return ModeReadOnly
		case "default":
			return ModeAsk
		case "acceptEdits":
			return ModeWorkspace
		case "auto", "bypassPermissions", "dontAsk":
			return ModeFull
		}
	case "codex":
		switch mode {
		case "read-only":
			return ModeReadOnly
		case "ask":
			return ModeAsk
		case "auto":
			return ModeWorkspace
		case "full-access":
			return ModeFull
		}
	}
	if permissive.MatchString(mode) {
		return ModeFull
	}
	return 0
}

// Store only effective plugin IDs, so resuming, forking and switching agents
// keep the original selection after changes to the defaults.
func (h *Hub) preparePlugins(rec *Record, resolved bool) error {
	m := h.opt.Ext
	if m == nil {
		return nil
	}
	var defaults ext.PluginDefaults
	if !resolved && h.opt.PluginDefaults != nil {
		defaults = h.opt.PluginDefaults()
	}
	ids := rec.Tags[ext.PluginTag]
	if len(defaults) == 0 && ids == "" {
		return nil
	}
	project := rec.Project
	if h.opt.Project != nil {
		project = h.opt.Project(*rec)
	}
	if project == "" {
		project = "default"
	}
	if !resolved {
		ids = m.ResolvePluginTag(defaults, project, h.panelOf(*rec), ids)
		if ids == "" {
			delete(rec.Tags, ext.PluginTag)
			return nil
		}
		if rec.Tags == nil {
			rec.Tags = map[string]string{}
		}
		rec.Tags[ext.PluginTag] = ids
		if _, err := cleanTags(rec.Tags); err != nil {
			return err
		}
	}
	plugins, err := m.SelectedPlugins(project, ids)
	if err != nil {
		return err
	}
	for _, p := range plugins {
		d, _ := m.PluginData(project, p.Name)
		if err := os.MkdirAll(d, 0700); err != nil {
			return err
		}
	}
	return nil
}

func (h *Hub) Create(ctx context.Context, o CreateOptions) (*Session, error) {
	if o.ContinueFrom != "" {
		return h.continueFrom(ctx, o)
	}
	if o.History != nil {
		return h.continueHistory(ctx, o)
	}
	def, ok := h.agentDef(o.Agent)
	if !ok {
		return nil, fmt.Errorf("unknown agent %q", o.Agent)
	}
	tags, err := cleanTags(o.Tags)
	if err != nil {
		return nil, err
	}
	if o.ReportTo != "" {
		if _, err := h.Session(o.ReportTo); err != nil {
			if _, ok := h.elsewhere(o.ReportTo); !ok {
				return nil, err
			}
		}
	}
	cwd, err := normCwd(o.Cwd)
	if err != nil {
		return nil, err
	}
	// The UI and CLI both use these defaults. Explicit session options take precedence over settings,
	// and settings take precedence over the engine fallback.
	explicitMode := o.Mode != ""
	base := h.Base(o.Agent)
	d := NewDefaults{}
	if h.opt.Defaults != nil {
		d = h.opt.Defaults(o.Agent)
		if d.Mode == "" {
			d.Mode = BuiltinMode[base]
		}
		held := o.NoPermissiveDefault && permissive.MatchString(d.Mode) && o.CallerModeLevel < ModeLevel(base, d.Mode)
		if o.Mode == "" && !held {
			o.Mode = d.Mode
		}
	}
	var defConfig map[string]string
	if o.Import == "" {
		defConfig = d.Config
		if _, set := defConfig["effort"]; !set && builtinAgent(base) {
			defConfig = mergeConfig(map[string]string{"effort": builtinEffort}, defConfig)
		}
	}
	meta := map[string]any{}
	if o.Mode != "" {
		meta["mode"] = o.Mode
	}
	for k, v := range defConfig {
		if _, given := o.Config[k]; !given {
			meta[k] = v
		}
	}
	for k, v := range o.Config {
		meta[k] = v
	}
	// 新建时给的标题是人起的（`gerdr session new --title`），算手动命名、不被自动标题盖掉；导入时带进来的是原会话的标题，照旧可以被更新
	rec := Record{ID: newID(), Agent: o.Agent, Cwd: cwd, CreatedAt: now(), UpdatedAt: now(), Title: o.Title, CustomTitle: o.Title != "" && o.Import == "", TitleFixed: o.Title != "" && o.Import == "", Mode: o.Mode, Config: o.Config, Tags: tags, ReportTo: o.ReportTo, SkillDirs: o.SkillDirs, SystemFile: o.SystemFile, Parent: o.Parent, Project: o.Project, ArtifactsDir: o.ArtifactsDir, Muted: o.Muted, SkillUpdates: o.SkillUpdates, GerdrOnly: o.Import == ""}
	if err := h.preparePlugins(&rec, o.pluginsResolved); err != nil {
		return nil, err
	}
	if h.skillUpdatesOn(rec) {
		rec.SkillsSeen = rec.CreatedAt // it reads its skills from here on: an edit after this is news
	}
	s := newSession(h, rec)
	// An explicit model or effort from panel code still needs validation against the engine before Create succeeds.
	// A person's blank conversation only needs the defaults, which are applied before its first turn as usual.
	external := len(def.Command) > 0
	if o.PrepareInBackground && (base == "codex" || external) && o.Import == "" && len(o.Config) == 0 {
		if !h.hasLiveHost(o.Agent) {
			switch {
			case external:
				_, err = sysenv.FindBin(def.Command[0])
			case def.Bin != "":
				_, err = sysenv.FindBin(def.Bin)
			default:
				_, err = sysenv.FindCodex()
			}
			if err != nil {
				return nil, err
			}
		}
		if external {
			if cached, ok := h.opts.get(o.Agent); ok && cached.Modes != nil {
				if err := checkMode(o.Mode, cached.Modes); err != nil {
					if explicitMode {
						return nil, err
					}
					o.Mode = ""
				}
			}
			s.rec.Mode, s.rec.Config = o.Mode, maps.Clone(defConfig)
		} else {
			modes := codex.SessionModes(o.Mode)
			if err := checkMode(o.Mode, modes); err != nil {
				if explicitMode {
					return nil, err
				}
				modes = codex.SessionModes("")
			}
			s.modes, s.rec.Mode, s.rec.Config = modes, string(modes.CurrentModeId), maps.Clone(defConfig)
		}
		h.register(s)
		h.saveIndex()
		h.broadcastSession(s)
		go s.prepareAgent()
		return s, nil
	}
	c, err := h.host(ctx, o.Agent)
	if err != nil {
		return nil, err
	}
	h.extMeta(rec, meta)

	if o.Import != "" {
		rec.AgentSessionID = o.Import
		s.rec = rec
		// 先登记，LoadSession 重放的 update 才找得到主人。
		h.register(s)
		s.beginLoading()
		res, err := c.Conn.LoadSession(ctx, acp.LoadSessionRequest{SessionId: acp.SessionId(o.Import), Cwd: cwd, McpServers: h.mcpFor(rec), Meta: acpx.Meta(meta)})
		if err != nil && strings.Contains(errText(err), "active writer") {
			// Codex refuses a thread another process still holds (a Codex open in herdr or a terminal). Import a copy
			// (thread/fork, the same as a send to such a session does: Takeover) instead of asking the person to quit
			// it there first, a step people don't take; the one over there is left as it is.
			if f, ferr := agenthost.Call[acpx.TakeoverResponse](ctx, c, acpx.MethodTakeover, acpx.TakeoverRequest{SessionId: acp.SessionId(o.Import), Action: "fork"}); ferr == nil && f.SessionId != "" {
				h.rekey(s, string(f.SessionId))
				s.mu.Lock()
				s.rec.GerdrOnly = true
				s.mu.Unlock()
				res, err = c.Conn.LoadSession(ctx, acp.LoadSessionRequest{SessionId: f.SessionId, Cwd: cwd, McpServers: h.mcpFor(rec), Meta: acpx.Meta(meta)})
			}
		}
		s.endLoading()
		if err != nil {
			h.unregister(s)
			return nil, agentError{err}
		}
		s.mu.Lock()
		s.attached = true
		s.modes, s.config = h.withFullAccess(o.Agent, res.Modes), res.ConfigOptions
		h.learnOptions(o.Agent, s.modes, res.ConfigOptions, nil)
		s.mu.Unlock()
	} else {
		req := maps.Clone(meta)
		if o.lazyStart {
			req[acpx.MetaLazyStart] = true
		}
		res, err := c.Conn.NewSession(ctx, acp.NewSessionRequest{Cwd: cwd, McpServers: h.mcpFor(rec), Meta: acpx.Meta(req)})
		if err != nil {
			return nil, agentError{err}
		}
		// 各家适配器遇到不认识的模式都是悄悄按默认模式开（比如给 native 填了 codex 的 full-access），
		// 调用方（`gerdr session new --mode`）以为放开了权限、其实每步都要人批 —— 这里对着 agent 报的可选模式查，不对就报错。
		// 只查调用方点名的；设置里的默认模式 agent 不认就算了（它已经按自己的默认开了，记录跟着 agent 报的走）。
		if err := checkMode(o.Mode, h.withFullAccess(o.Agent, res.Modes)); explicitMode && err != nil {
			_, _ = c.Conn.CloseSession(ctx, acp.CloseSessionRequest{SessionId: res.SessionId})
			return nil, err
		}
		// Same for a model / effort named by code (a Work function, a panel): applyConfig skips a value the agent
		// doesn't offer, which for a stale default is right but here would quietly run the task on the wrong model.
		if o.FromCLI {
			if err := checkConfig(o.Config, res.ConfigOptions); err != nil {
				_, _ = c.Conn.CloseSession(ctx, acp.CloseSessionRequest{SessionId: res.SessionId})
				return nil, err
			}
		}
		s.rec.AgentSessionID = string(res.SessionId)
		s.attached = true
		s.modes, s.config = h.withFullAccess(o.Agent, res.Modes), res.ConfigOptions
		h.learnOptions(o.Agent, s.modes, res.ConfigOptions, meta)
		h.register(s)
		s.applyMode(ctx, c, o.Mode)
		s.applyConfig(ctx, c, mergeConfig(defConfig, o.Config))
	}
	s.syncRecFromState()
	h.saveIndex()
	h.broadcastSession(s)
	return s, nil
}

func mergeConfig(def, given map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range def {
		out[k] = v
	}
	for k, v := range given {
		out[k] = v
	}
	return out
}

// applyConfig：建会话时要的配置项，agent 在 session/new 里没接住的补设一遍。三家能在新建时就接的不一样
// （claude 接 model / effort，codex 只接 model，native 只接 model），统一在这儿对着它报回来的当前值补：
// 先 model（换模型会把思考强度重置成这个模型的默认），再别的；值不在可选项里的跳过（默认值里存的模型可能已经没了）。
func (s *Session) applyConfig(ctx context.Context, c *agenthost.Host, want map[string]string) {
	keys := make([]string, 0, len(want))
	for k := range want {
		keys = append(keys, k)
	}
	sortKeys(keys)
	changed := false
	for _, k := range keys {
		v := want[k]
		s.mu.Lock()
		cur, ok := selectOption(s.config, k)
		s.mu.Unlock()
		if !ok || v == "" || string(cur.CurrentValue) == v || !hasValue(cur, v) {
			continue
		}
		if err := s.setAgentConfig(ctx, c, k, v); err != nil {
			s.h.log.Warn("apply default config", "session", s.rec.ID, "key", k, "err", err)
		} else {
			changed = true
		}
	}
	if changed {
		go s.markSynced(2 * time.Second)
	}
}

// sortKeys：model 排最前，其余按名字。
func sortKeys(keys []string) {
	sort.Slice(keys, func(i, j int) bool {
		if (keys[i] == "model") != (keys[j] == "model") {
			return keys[i] == "model"
		}
		return keys[i] < keys[j]
	})
}

func selectOption(opts []acp.SessionConfigOption, id string) (*acp.SessionConfigOptionSelect, bool) {
	for _, o := range opts {
		if o.Select != nil && string(o.Select.Id) == id {
			return o.Select, true
		}
	}
	return nil, false
}

// checkConfig: every given option is one the agent has, with a value it offers (else an error listing them).
func checkConfig(given map[string]string, opts []acp.SessionConfigOption) error {
	for k, v := range given {
		sel, ok := selectOption(opts, k)
		if !ok {
			return fmt.Errorf(i18n.S("这个 agent 没有 %q 这一项", "this agent has no %q option"), k)
		}
		if !hasValue(sel, v) {
			return fmt.Errorf(i18n.S("%s 没有 %q，可选：%s", "%s has no %q; it offers: %s"), k, v, strings.Join(optionValues(sel), ", "))
		}
	}
	return nil
}

func optionValues(o *acp.SessionConfigOptionSelect) []string {
	var out []string
	for _, x := range selectValues(o) {
		out = append(out, string(x.Value))
	}
	return out
}

func hasValue(o *acp.SessionConfigOptionSelect, v string) bool {
	for _, x := range selectValues(o) {
		if string(x.Value) == v {
			return true
		}
	}
	return false
}

// FindByAgent：按 agent 自己的会话 id 找 gerdr 会话（agent 跑的 `gerdr session …` 靠
// CLAUDE_CODE_SESSION_ID / CODEX_THREAD_ID 认出「我是谁」）。
func (h *Hub) FindByAgent(agent, agentSessionID string) *Session {
	// agent 可以是变体 id，也可以是底子（claude / codex）：agent 跑的 `gerdr session current` 只知道自己是哪一种
	// （CLAUDE_CODE_SESSION_ID / CODEX_THREAD_ID），不知道自己是哪个变体 —— 底子相同的变体挨个试。
	ids := []string{agent}
	for _, d := range h.extra() {
		if d.Base == agent {
			ids = append(ids, d.ID)
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, id := range ids {
		if s := h.byAgent[id+":"+agentSessionID]; s != nil {
			return s
		}
	}
	return nil
}

func (h *Hub) register(s *Session) {
	h.mu.Lock()
	h.sessions[s.rec.ID] = s
	var q []earlyUpdate
	if s.rec.AgentSessionID != "" {
		key := s.rec.Agent + ":" + s.rec.AgentSessionID
		h.byAgent[key] = s
		q = h.claimEarly(key)
	}
	h.mu.Unlock()
	replayEarly(s, q)
}

func (h *Hub) unregister(s *Session) {
	h.mu.Lock()
	delete(h.sessions, s.rec.ID)
	delete(h.drafts, s.rec.ID)
	delete(h.byAgent, s.rec.Agent+":"+s.rec.AgentSessionID)
	h.mu.Unlock()
}

// rekey：回退后 agent 那边的会话 id 变了（claude 是分叉出一个新会话）。
func (h *Hub) rekey(s *Session, newAgentID string) {
	h.mu.Lock()
	delete(h.byAgent, s.rec.Agent+":"+s.rec.AgentSessionID)
	s.mu.Lock()
	// Auto-naming keys its stages by agent session id (title.go). A rewind / takeover forks the same conversation under
	// a new id, so carry the keys over: otherwise the next message re-titles the whole conversation (user report). A
	// /clear also comes through here; its branch in updates.go resets them, as it starts a new piece of work.
	oldID := s.rec.AgentSessionID
	if oldID != "" && strings.HasPrefix(s.rec.TitleKey, oldID+"#") {
		s.rec.TitleKey = newAgentID + strings.TrimPrefix(s.rec.TitleKey, oldID)
	}
	if oldID != "" && s.rec.PluginTitleFor == oldID {
		s.rec.PluginTitleFor = newAgentID
	}
	s.rec.AgentSessionID = newAgentID
	s.rec.Fork = nil // 换了 id，上一个「从哪儿分叉」作废（回退会在 rekey 之后重新填）
	s.mu.Unlock()
	key := s.rec.Agent + ":" + newAgentID
	h.byAgent[key] = s
	q := h.claimEarly(key)
	h.mu.Unlock()
	replayEarly(s, q)
	h.saveIndex()
}

func (h *Hub) hasLiveHost(agent string) bool {
	h.mu.Lock()
	c := h.hosts[agent]
	h.mu.Unlock()
	if c == nil {
		return false
	}
	select {
	case <-c.Conn.Done():
		return false
	default:
		return true
	}
}

// Shutdown 关掉 agent 那边的会话（claude 的进程当场收掉），gerdr 的记录留着：界面上关了 pane / tab 就调它，
// 不然 claude 进程要白挂到闲置超时（15 分钟）。之后再发话 ensureAttached 会 --resume 接回来，⌘⇧T 撤销关闭照样能用。
func (h *Hub) Shutdown(ctx context.Context, id string) error {
	s, err := h.Session(id)
	if err != nil {
		return err
	}
	s.cancelPrepare()
	s.attachMu.Lock() // 和 ensureAttached 错开：别刚接上就被这边标成没接
	s.mu.Lock()
	s.shut = true // 先标上再杀：杀掉后 runTurn 拿到「进程意外退出」时要认得出是我们关的
	s.mu.Unlock()
	s.close(ctx)
	s.mu.Lock()
	s.attached = false
	s.mu.Unlock()
	s.attachMu.Unlock()
	s.setStatus() // close 把等人处理的请求清掉了
	h.broadcastSession(s)
	h.ended(id, "closed")
	return nil
}

func (h *Hub) ended(id, why string) {
	if h.Ended != nil {
		h.Ended(id, why)
	}
}

// CloseUI 是 `gerdr session close`：广播给开着的界面把显示它的 pane 收掉（布局归界面管），agent 那边这里直接关
// （没开着界面也得关，不然 claude 进程白挂着）。
func (h *Hub) CloseUI(ctx context.Context, id string) error {
	h.Broadcast("close", map[string]any{"id": id})
	return h.Shutdown(ctx, id)
}

// CloseAfterTurn 是会话关自己：正在跑就等这一轮跑完（runTurn 收尾时看 closeAfter）再 CloseUI，闲着就当场关。
// 返回 true = 当场关了。
func (h *Hub) CloseAfterTurn(ctx context.Context, id string) (bool, error) {
	s, err := h.Session(id)
	if err != nil {
		return false, err
	}
	s.mu.Lock()
	running := s.running
	if running {
		s.closeAfter = true
	}
	s.mu.Unlock()
	if running {
		return false, nil
	}
	return true, h.CloseUI(ctx, id)
}

// Delete 关掉并删除一个会话（gerdr 这边的记录；agent 自己的会话记录不动）。
func (h *Hub) Delete(ctx context.Context, id string) error {
	s, err := h.Session(id)
	if err != nil {
		return err
	}
	s.cancelPrepare()
	s.attachMu.Lock()
	s.mu.Lock()
	s.shut = true
	s.mu.Unlock()
	s.close(ctx)
	h.unregister(s)
	s.attachMu.Unlock()
	_ = os.Remove(s.lf.Path)
	_ = os.RemoveAll(s.shellDir()) // `!命令` 的完整输出（shell.go）
	_ = os.Remove(s.handoffFile()) // the transcript handed to the agent (handoff.go)
	h.saveIndex()
	h.forgetSent(id)
	h.broadcast(Msg{T: "session_removed", ID: id})
	h.ended(id, "deleted")
	return nil
}

// ListImportable 列出某种 agent 在某个目录下已有的会话（给「接着之前的聊」用）。
func (h *Hub) ListImportable(ctx context.Context, agent, cwd string) ([]acp.SessionInfo, error) {
	c, err := h.host(ctx, agent)
	if err != nil {
		return nil, err
	}
	req := acp.ListSessionsRequest{}
	if cwd != "" {
		if n, err := normCwd(cwd); err == nil {
			req.Cwd = &n
		}
	}
	res, err := c.Conn.ListSessions(ctx, req)
	if err != nil {
		return nil, err
	}
	return h.importable(agent, res.Sessions), nil
}

// importable drops from an agent's session list the ones already in gerdr (that includes conversations a /clear split
// off: clear.go) and the ones a rewind left behind (Record.Rewound; Fork.From is one too, for records saved before
// Rewound existed), and fixes titles that are a handoff block.
func (h *Hub) importable(agent string, list []acp.SessionInfo) []acp.SessionInfo {
	h.mu.Lock()
	defer h.mu.Unlock()
	rewound := map[string]bool{}
	for _, s := range h.sessions {
		s.mu.Lock()
		if s.rec.Agent == agent {
			for _, id := range s.rec.Rewound {
				rewound[id] = true
			}
			if s.rec.Fork != nil && s.rec.Fork.From != "" {
				rewound[s.rec.Fork.From] = true
			}
		}
		s.mu.Unlock()
	}
	var out []acp.SessionInfo
	for _, si := range list {
		if h.byAgent[agent+":"+string(si.SessionId)] == nil && !rewound[string(si.SessionId)] {
			if si.Title != nil {
				t := handoffTitle(*si.Title)
				si.Title = &t
			}
			out = append(out, si)
		}
	}
	return out
}

func normCwd(p string) (string, error) {
	if p == "" {
		home, _ := os.UserHomeDir()
		return home, nil
	}
	if len(p) > 1 && p[0] == '~' {
		home, _ := os.UserHomeDir()
		p = filepath.Join(home, p[1:])
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		abs = real
	}
	st, err := os.Stat(abs)
	if err != nil {
		return "", fmt.Errorf(i18n.S("目录不存在：%s", "directory doesn't exist: %s"), abs)
	}
	if !st.IsDir() {
		return "", fmt.Errorf(i18n.S("不是目录：%s", "not a directory: %s"), abs)
	}
	return abs, nil
}

// Pending：所有会话里在等人处理的审批 / 提问（给手环、脚本这类外面的程序：一次看全，挑一个回 /answer）。
func (h *Hub) Pending() []PendingReq {
	h.mu.Lock()
	ss := make([]*Session, 0, len(h.sessions))
	for _, s := range h.sessions {
		ss = append(ss, s)
	}
	h.mu.Unlock()
	out := []PendingReq{}
	for _, s := range ss {
		out = append(out, s.Pending()...)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At < out[j].At })
	return out
}

// checkMode：新建会话时指定的模式得在 agent 报的可选模式里。agent 没报模式（有的外部 agent 不支持）就不查。
// applyMode: the mode a session should be in, set with session/set_mode when the agent didn't take it from _meta.
// Gerdr's own adapters read the mode from _meta at session/new and session/resume; an external ACP agent (Antigravity's
// `agy acp`) ignores _meta and opens in its own default, so the settings' default mode ("auto") showed in the picker's
// default but every command still asked. A mode the agent doesn't offer is skipped (checkMode decides explicit ones).
func (s *Session) applyMode(ctx context.Context, c *agenthost.Host, mode string) {
	s.mu.Lock()
	modes, sid := s.modes, s.rec.AgentSessionID
	s.mu.Unlock()
	if mode == "" || modes == nil || string(modes.CurrentModeId) == mode || checkMode(mode, modes) != nil {
		return
	}
	if gerdrFullAccess(s.h.Base(s.rec.Agent), mode) {
		s.mu.Lock()
		s.modes.CurrentModeId = acp.SessionModeId(mode)
		s.mu.Unlock()
		return
	}
	if _, err := c.Conn.SetSessionMode(ctx, acp.SetSessionModeRequest{SessionId: acp.SessionId(sid), ModeId: acp.SessionModeId(mode)}); err != nil {
		s.h.log.Warn("setting the session mode", "session", s.rec.ID, "mode", mode, "err", err)
		return
	}
	s.mu.Lock()
	if s.modes != nil {
		s.modes.CurrentModeId = acp.SessionModeId(mode)
	}
	s.mu.Unlock()
}

func checkMode(mode string, modes *acp.SessionModeState) error {
	if mode == "" || modes == nil || len(modes.AvailableModes) == 0 {
		return nil
	}
	ids := make([]string, 0, len(modes.AvailableModes))
	for _, m := range modes.AvailableModes {
		if string(m.Id) == mode {
			return nil
		}
		ids = append(ids, string(m.Id))
	}
	return fmt.Errorf(i18n.S("不支持的模式 %q，可选：%s", "unsupported mode %q; options: %s"), mode, strings.Join(ids, i18n.S("、", ", ")))
}

// LiveAgents: the agents whose process (host) is up right now, for Settings' "restart an agent" rows.
func (h *Hub) LiveAgents() []string {
	h.mu.Lock()
	ids := make([]string, 0, len(h.hosts))
	for id := range h.hosts {
		ids = append(ids, id)
	}
	h.mu.Unlock()
	out := ids[:0]
	for _, id := range ids {
		if h.hasLiveHost(id) {
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out
}

// RestartAgent closes agent's process so the next use starts a fresh one from what is on disk now; its sessions
// reattach then (host). For when the CLI was upgraded under a running Gerdr: a codex app-server lives as long as
// Gerdr and keeps offering the models of the version it started as. Turns running on it are cut off: the caller
// asks first. false = it wasn't running.
func (h *Hub) RestartAgent(agent string) bool {
	h.mu.Lock()
	c := h.hosts[agent]
	delete(h.hosts, agent)
	h.mu.Unlock()
	if c == nil {
		return false
	}
	h.log.Info("restarting agent on request", "agent", agent)
	c.Close()
	return true
}
