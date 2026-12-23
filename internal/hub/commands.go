package hub

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"

	"github.com/coder/acp-go-sdk"
)

// 斜杠命令按 agent 记一份（最近一次报上来的），存在 <dir>/commands.json。
// claude 的命令列表是进程起来时才报的：导入的会话、gerdr 重启后还没说过话的会话，进程还没起，列表是空的 ——
// 输入框里打 / 什么都没有（用户报的）。命令是按 agent（和用户的配置）来的，不是按会话，所以拿别的会话报的顶上。
type cmdCache struct {
	mu   sync.Mutex
	path string
	m    map[string][]acp.AvailableCommand
}

func newCmdCache(dir string) *cmdCache {
	c := &cmdCache{path: filepath.Join(dir, "commands.json"), m: map[string][]acp.AvailableCommand{}}
	if b, err := os.ReadFile(c.path); err == nil {
		_ = json.Unmarshal(b, &c.m)
	}
	return c
}

func (c *cmdCache) get(agent string) []acp.AvailableCommand {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.m[agent]
}

func (c *cmdCache) set(agent string, cmds []acp.AvailableCommand) {
	if len(cmds) == 0 {
		return
	}
	c.mu.Lock()
	c.m[agent] = cmds
	b, _ := json.Marshal(c.m)
	c.mu.Unlock()
	_ = os.WriteFile(c.path, b, 0o600)
}

// 模式 / 模型 / effort 那几个下拉框同理（<dir>/options.json）：它们是接上 agent 之后才报的，gerdr 重启后
// 还没说过话的会话一律没接，输入框下面那一栏是空的、聊一句才冒出来（用户报的）。选项本身按 agent 来，
// 拿上次报的那份画出来；**当前值**用这个会话自己记下的（Record.Mode / Config），不借别的会话的。
// What is current in here is what the agent starts in when nothing is asked of it, as far as known (keepOwn): what the
// new-conversation page shows as picked, and a session with nothing in its record.
type agentOpts struct {
	Modes  *acp.SessionModeState     `json:"modes,omitempty"`
	Config []acp.SessionConfigOption `json:"config,omitempty"`
}

type optCache struct {
	mu   sync.Mutex
	path string
	m    map[string]json.RawMessage
	// dec is m decoded, kept so get doesn't decode: get runs for every not-yet-attached session in every Summary, and
	// every session list (page load, add-on bridge, panels' ctx.sessions.list, /api/busy) builds all ~400 of them.
	// Decoding there was 1.8 GB of garbage in 9 minutes, and the service sat at 150-210% CPU in GC (measured with pprof).
	dec map[string]agentOpts
}

func newOptCache(dir string) *optCache {
	c := &optCache{path: filepath.Join(dir, "options.json"), m: map[string]json.RawMessage{}, dec: map[string]agentOpts{}}
	if b, err := os.ReadFile(c.path); err == nil {
		_ = json.Unmarshal(b, &c.m)
	}
	for k, b := range c.m {
		var o agentOpts
		if json.Unmarshal(b, &o) == nil {
			c.dec[k] = o
		}
	}
	return c
}

// set keeps what an agent reported, and says whether any of it is news. asked: what a conversation just begun was
// started with (session/new's meta), nil when the report is from any other moment (see keepOwn).
func (c *optCache) set(agent string, modes *acp.SessionModeState, config []acp.SessionConfigOption, asked map[string]any) bool {
	if modes == nil && len(config) == 0 {
		return false
	}
	// 合并着写：claude 的会话刚接上、进程还没起时只报得出模式、报不出模型列表（config 是空的）——
	// 整份覆盖的话，存好的模型 / effort 被这一下冲掉，下拉框又只剩模式（用户报的）。
	c.mu.Lock()
	var old agentOpts
	_ = json.Unmarshal(c.m[agent], &old)
	if modes == nil {
		modes = old.Modes
	}
	if len(config) == 0 {
		config = old.Config
	}
	b, _ := json.Marshal(agentOpts{Modes: modes, Config: config})
	// Its own copy, decoded from what is stored: modes / config are the session's own (s.modes changes later)
	var d agentOpts
	_ = json.Unmarshal(b, &d)
	d.keepOwn(old, asked)
	b, _ = json.Marshal(d)
	if string(c.m[agent]) == string(b) {
		c.mu.Unlock()
		return false
	}
	c.m[agent] = b
	c.dec[agent] = d
	all, _ := json.Marshal(c.m)
	c.mu.Unlock()
	_ = os.WriteFile(c.path, all, 0o600)
	return true
}

// keepOwn makes what is current in o what the agent starts in by itself. A report has the values of the conversation
// it is about, so those from before stay; only what a conversation just begun did not ask for is the agent's own. Taken
// as they came, a model or full access picked for one conversation was offered as the next one's.
func (o *agentOpts) keepOwn(old agentOpts, asked map[string]any) {
	own := func(id string) bool {
		_, said := asked[id]
		return asked != nil && !said
	}
	if o.Modes != nil && old.Modes != nil && !own("mode") && checkMode(string(old.Modes.CurrentModeId), o.Modes) == nil {
		o.Modes.CurrentModeId = old.Modes.CurrentModeId
	}
	for _, c := range o.Config {
		if c.Select == nil || own(string(c.Select.Id)) {
			continue
		}
		if was, ok := selectOption(old.Config, string(c.Select.Id)); ok && hasValue(c.Select, string(was.CurrentValue)) {
			c.Select.CurrentValue = was.CurrentValue
		}
	}
}

// learnOptions keeps the modes and options an agent just reported (optCache.set, asked too) and tells the open pages
// when they are news: the new-conversation page offers them (Agents) before there is a conversation. Without it an
// agent's first list showed only after a reload, and a new model did not show there while every chat had it.
// Asynchronous, as callers hold a session's lock.
func (h *Hub) learnOptions(agent string, modes *acp.SessionModeState, config []acp.SessionConfigOption, asked map[string]any) {
	if h.opts.set(agent, modes, config, asked) {
		go func() { h.Broadcast("agents", h.Agents()) }()
	}
}

// get returns a copy of what callers change (CurrentModeId, each option's CurrentValue): the modes, the option list
// and each option's Select / Boolean. The lists of choices inside are shared and must be left alone.
func (c *optCache) get(agent string) (o agentOpts, ok bool) {
	c.mu.Lock()
	d, ok := c.dec[agent]
	c.mu.Unlock()
	if !ok {
		return o, false
	}
	if d.Modes != nil {
		m := *d.Modes
		o.Modes = &m
	}
	if d.Config != nil {
		o.Config = make([]acp.SessionConfigOption, len(d.Config))
		for i, opt := range d.Config {
			if opt.Select != nil {
				x := *opt.Select
				opt.Select = &x
			}
			if opt.Boolean != nil {
				x := *opt.Boolean
				opt.Boolean = &x
			}
			o.Config[i] = opt
		}
	}
	return o, true
}

// shared returns the cached options themselves, not a copy: for readers that change nothing (Summary). Each set
// stores a fresh value, so what is handed out is never edited afterwards.
func (c *optCache) shared(agent string) (agentOpts, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	d, ok := c.dec[agent]
	return d, ok
}

// optSets hands a session's mode and option lists (the choices, not the current values) out by content, like cmdSets
// for commands: every Summary carried both inline, ~2.6 KB for a claude session, the same for all of an agent's
// sessions. With 468 sessions that was 920 KB of the 1.07 MB /api/hello, which the page, every `gerdr session` command
// and the add-on bridge fetch, and a running turn's every chunk sent its Summary with them. Now a Summary carries
// OptsKey, ModeID and OptValues, and the page fetches /api/options/<key> once and puts them back together.
type optSets struct {
	mu    sync.Mutex
	byKey map[string]OptionSet
	// last: the key of lists already hashed, by where they live. Lists are replaced, never edited in place, except
	// for current values, which a set doesn't hold; byKey keeps the memory from being reused while remembered.
	last map[optListsID]string
}

// OptionSet: what /api/options/<key> serves. Current values are cleared: they come with each Summary (OptValues).
type OptionSet struct {
	Modes  []acp.SessionMode         `json:"modes,omitempty"`
	Config []acp.SessionConfigOption `json:"config,omitempty"`
}

type optListsID struct {
	modes  *acp.SessionMode
	nModes int
	config *acp.SessionConfigOption
	nCfg   int
}

func (o *optSets) key(modes []acp.SessionMode, config []acp.SessionConfigOption) string {
	if len(modes) == 0 && len(config) == 0 {
		return ""
	}
	id := optListsID{nModes: len(modes), nCfg: len(config)}
	if len(modes) > 0 {
		id.modes = &modes[0]
	}
	if len(config) > 0 {
		id.config = &config[0]
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.byKey == nil || len(o.byKey) >= cmdSetsMax {
		o.byKey, o.last = map[string]OptionSet{}, map[optListsID]string{}
	}
	if k, ok := o.last[id]; ok {
		return k
	}
	config = withoutModeOption(modes, config)
	set := OptionSet{Modes: modes, Config: make([]acp.SessionConfigOption, len(config))}
	for i, opt := range config {
		if opt.Select != nil {
			x := *opt.Select
			x.CurrentValue = ""
			opt.Select = &x
		}
		if opt.Boolean != nil {
			x := *opt.Boolean
			x.CurrentValue = false
			opt.Boolean = &x
		}
		set.Config[i] = opt
	}
	b, _ := json.Marshal(set)
	sum := sha256.Sum256(b)
	k := hex.EncodeToString(sum[:8])
	if _, ok := o.byKey[k]; !ok {
		o.byKey[k] = set
	}
	o.last[id] = k
	return k
}

// withoutModeOption drops a config option of category "mode" when the agent also reports modes the old way: ACP
// lets an agent offer both for older clients (Antigravity's `agy acp` does), and showing both drew the same choice
// twice ("模式" and "Mode"). Gerdr keeps the modes list: the mode default, `--mode` checks and the permissive-mode
// guard all work on it.
func withoutModeOption(modes []acp.SessionMode, config []acp.SessionConfigOption) []acp.SessionConfigOption {
	if len(modes) == 0 {
		return config
	}
	for i, c := range config {
		if c.Select != nil && c.Select.Category != nil && *c.Select.Category == acp.SessionConfigOptionCategoryMode {
			out := append(append(make([]acp.SessionConfigOption, 0, len(config)-1), config[:i]...), config[i+1:]...)
			return withoutModeOption(modes, out)
		}
	}
	return config
}

// OptionSet: the lists a Summary's OptsKey stands for (false if unknown: the page asks again after the next Summary).
func (h *Hub) OptionSet(key string) (OptionSet, bool) {
	h.optSets.mu.Lock()
	defer h.optSets.mu.Unlock()
	o, ok := h.optSets.byKey[key]
	return o, ok
}

// cmdSets hands command lists out by content instead of inside every Summary. A list runs to ~60 KB (claude with
// many skills), the same few lists are shared by every session of an agent, and a Summary goes out with the session
// list on every page load and with every streamed chunk of a running turn: 181 sessions made /api/hello 8.7 MB
// (3.3 MB gzipped: the copies sit further apart than gzip's 32 KB window), which took 5-10 s to open over the relay.
// Now a Summary carries the list's key and the page fetches /api/commands/<key> once, only for the sessions it shows.
type cmdSets struct {
	mu    sync.Mutex
	byKey map[string][]acp.AvailableCommand
	// last remembers the key of a slice already hashed, by its first element: Summary runs on every chunk, and the
	// lists are replaced, never edited in place. Holding the slice in byKey keeps its memory from being reused for
	// another list while the pointer is remembered.
	last map[*acp.AvailableCommand]string
}

// cmdSetsMax: distinct lists kept; past it everything is dropped and rebuilt from what Summary sees next. A page that
// asks for a dropped key gets a 404 and asks again once the next Summary brings the key back.
const cmdSetsMax = 64

func (c *cmdSets) key(cmds []acp.AvailableCommand) string {
	if len(cmds) == 0 {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.byKey == nil || len(c.byKey) >= cmdSetsMax {
		c.byKey, c.last = map[string][]acp.AvailableCommand{}, map[*acp.AvailableCommand]string{}
	}
	p := &cmds[0]
	if k, ok := c.last[p]; ok && len(c.byKey[k]) == len(cmds) {
		return k
	}
	b, _ := json.Marshal(cmds)
	sum := sha256.Sum256(b)
	k := hex.EncodeToString(sum[:8])
	if _, ok := c.byKey[k]; !ok {
		c.byKey[k] = cmds
	}
	c.last[p] = k
	return k
}

// CommandSet: the command list a Summary's CommandsKey stands for (nil if unknown).
func (h *Hub) CommandSet(key string) []acp.AvailableCommand {
	h.cmdSets.mu.Lock()
	defer h.cmdSets.mu.Unlock()
	return h.cmdSets.byKey[key]
}
