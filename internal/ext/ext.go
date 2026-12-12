// Package ext 管 skill 和 MCP 从哪来：用 agent 自己的、gerdr 自己的、还是两份都用。
//
// gerdr 自己的那份：skill 在 <GERDR_DIR>/skills/<名字>/SKILL.md，MCP 在 <GERDR_DIR>/ext.json。
// 两家 agent 吃它们的方式完全不同（实测，见 docs/dev/ARCHITECTURE.md「skill / MCP」）：
//
//   - claude：skill 走 `--add-dir`（那个目录下的 .claude/skills 会被加载，名字不带前缀；
//     `--plugin-dir` 也行但名字会变成 `gerdr:xxx`）；关掉 agent 自己的 skill 走设置里的
//     `skillOverrides: {名字: "off"}`，插件里的 skill 只能整个插件关（`enabledPlugins`）。
//     MCP 走 `--mcp-config <json>`，只用 gerdr 的再加 `--strict-mcp-config`。
//   - codex：thread/start / thread/resume 的 `config` 是按键覆盖、**合并**进用户配置的 ——
//     给 `mcp_servers = {}` 删不掉任何东西，只能逐个 `mcp_servers.<名>.enabled = false`；
//     skill 用 `skills.config = [{path, enabled:false}]` 按会话关，gerdr 的目录用
//     `skills/extraRoots/set` 加进去（那是整个 app-server 进程的设置）。
package ext

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Source：从哪儿取。
type Source string

const (
	SourceAgent Source = "agent" // 只用 agent 自己配的（默认，和在终端里用一样）
	SourceBoth  Source = "both"  // agent 自己的 + gerdr 的
	SourceGerdr Source = "gerdr" // 只用 gerdr 的，agent 自己配的一律关掉
)

func (s Source) valid() bool { return s == SourceAgent || s == SourceBoth || s == SourceGerdr }

// UsesGerdr：gerdr 那份要不要加进去。
func (s Source) UsesGerdr() bool { return s == SourceBoth || s == SourceGerdr }

type MCPServer struct {
	Name    string            `json:"name"`
	Type    string            `json:"type,omitempty"` // stdio（默认）| http | sse
	Command string            `json:"command,omitempty"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	URL     string            `json:"url,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	Enabled bool              `json:"enabled"`
}

func (s MCPServer) Remote() bool {
	return s.Type == "http" || s.Type == "sse" || (s.Command == "" && s.URL != "")
}

type Settings struct {
	MCPSource   Source      `json:"mcpSource"`
	SkillSource Source      `json:"skillSource"`
	MCP         []MCPServer `json:"mcp"`
	// DisabledSkills：gerdr 自己那份里关掉的（文件留着，只是不给 agent）。
	DisabledSkills []string `json:"disabledSkills"`
}

type Skill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Dir         string `json:"dir"`
	Enabled     bool   `json:"enabled"`
	// Origin: gerdr / claude (user level) / claude-project (OriginRepo) / claude-plugin:<id> / claude.ai (OriginClaudeAI) / codex
	Origin string `json:"origin"`
}

// OriginRepo is a Claude skill found in the working directory or a parent of it (<dir>/.claude/skills), not in ~.
const OriginRepo = "claude-project"

var nameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// ValidName：skill 和 MCP 的名字。codex 的覆盖键是 `mcp_servers.<名>.enabled`，带点就拆错了。
func ValidName(n string) bool { return nameRE.MatchString(n) }

type Manager struct {
	*core
	// only：角色（设置 → Agent 里配的）只给它挑的那几个；nil = 不限，全照全局设置。见 Scoped。
	only *Only
	// off: names the session's project and bot switched off (ForSession), taken out of whatever the rest gives. nil = none.
	off *Only
	// layerMCP: the MCP servers the session's project and bot add of their own (ForSession), given whatever the
	// source or the agent says, like their own skills. nil = none.
	layerMCP []MCPServer
}

// core 是同一个 GERDR_DIR 下所有 Manager（全局的 + 各角色 Scoped 出来的）共用的：同一把锁、内置 skill 只装一次
// （各装各的会在别的 claude 正读着时把 builtin-skills 删了重写）。
type core struct {
	dir         string
	mu          sync.Mutex
	builtinOnce sync.Once
	// projectOff: what a project switches off (config.json projects.<id>.disabledSkills / disabledMcp), looked up
	// on every use so a change applies before the session's next turn. nil = projects switch nothing off. See ForProject.
	projectOff func(project string) Only
	// projectLayer / botLayer: what a project / a bot adds and switches off (Layer), looked up on every use. nil = nothing.
	projectLayer func(project string) Layer
	botLayer     func(bot string) Layer
	// botMemory / panelMemory: where a bot's / a panel's own memory is and what it is called (SetLayerMemory).
	// nil = none.
	botMemory   func(bot string) (dir, name string, ok bool)
	panelMemory func(panel string) (dir, name string, ok bool)
	// addonSkills: the skills the enabled add-ons bring (their skills/ folders; main wires it to internal/addons).
	// nil = none, as in the CLI, which lists what is installed without the backend's add-ons. See SetAddonSkills.
	addonSkills func() []Skill
}

func New(dir string) *Manager { return &Manager{core: &core{dir: dir}} }

// Only：一个角色限定的 skill / MCP（按名字）。某一项是 nil = 那一项不限，照全局的来源给；
// 非 nil（哪怕是空的）= 只给列出来的那些 —— 空列表就是一个都不给。
// 只在「全局设置下本来就会给的」里面挑：不会把来源里没有的东西加进来。
type Only struct {
	Skills []string
	MCP    []string
}

// Scoped：给一个角色用的 Manager —— 设置、目录和全局的同一份，只是 skill / MCP 按 o 再筛一遍。
// o 两项都是 nil 就原样返回。
func (m *Manager) Scoped(o Only) *Manager {
	if m == nil || (o.Skills == nil && o.MCP == nil) {
		return m
	}
	o.Skills = withSplit(o.Skills)
	return &Manager{core: m.core, only: &o, off: m.off, layerMCP: m.layerMCP}
}

// SetProjectOff installs where a project's switched-off skills / MCP servers come from (main: config.json projects).
// Set once at start-up, before any agent starts.
func (m *Manager) SetProjectOff(f func(project string) Only) { m.core.projectOff = f }

// Layer is what one layer below the global settings gives its sessions (the person, 2026-12-11: global → project →
// bot, each the same two things): MCP servers of its own, and names of what the layers above give switched off.
// Its own skills are a folder (the session's skill roots), not here.
type Layer struct {
	Off Only
	MCP []MCPServer
}

// SetLayers installs where a project's and a bot's layer come from (main: config.json projects, the bot's panel).
// Set once at start-up, before any agent starts. A project's switched-off names may also come from SetProjectOff.
func (m *Manager) SetLayers(project func(string) Layer, bot func(string) Layer) {
	m.core.projectLayer, m.core.botLayer = project, bot
}

// SetLayerMemory installs where a panel's and a bot's own memory are (main: work.Runner.PanelMemory / BotMemory): ok
// false = none from Gerdr (no such panel / bot, or the panel keeps its bot's). Set once at start-up.
func (m *Manager) SetLayerMemory(panel, bot func(string) (dir, name string, ok bool)) {
	m.core.panelMemory, m.core.botMemory = panel, bot
}

// PanelMemory is a panel's own memory folder and its title, for agentwire's prompt.
func (m *Manager) PanelMemory(panel string) (dir, name string, ok bool) {
	if m == nil || panel == "" || m.core.panelMemory == nil {
		return "", "", false
	}
	return m.core.panelMemory(panel)
}

// BotMemory is a bot's own memory folder and its name, for agentwire's prompt.
func (m *Manager) BotMemory(bot string) (dir, name string, ok bool) {
	if m == nil || bot == "" || m.core.botMemory == nil {
		return "", "", false
	}
	return m.core.botMemory(bot)
}

// SetAddonSkills installs where the add-ons' skills come from (main: every enabled add-on's skills/ folder). They are
// given like the built-in ones, whatever the skill source: an add-on's skill is how its agent side works (what the
// live voice add-on's transcripts are and how to keep its call briefing), so a person who turned the add-on on needs
// no other step for its agents to know. Switched off one by one in Settings like the built-in ones.
func (m *Manager) SetAddonSkills(f func() []Skill) { m.core.addonSkills = f }

// OriginAddon is the origin prefix of an add-on's skill: "addon:<id>".
const OriginAddon = "addon:"

// ForProject is m (the global settings or a role's) without what the project switched off. A list of what to drop,
// not of what to give: a project only needs to lose what doesn't belong there (the company's tools in a personal
// project), and a whitelist also dropped what nobody could pick, the skills inside the repository being worked on and
// whatever got installed later. One agent then serves every project, instead of one role per project (all of them
// offered everywhere, easy to pick the wrong one). "" or a project switching nothing off returns m. m may be nil.
func (m *Manager) ForProject(project string) *Manager { return m.ForSession(project, "") }

// ForSession is m for a session of project working for bot (its key; "" for none): what both switched off taken out,
// their own MCP servers added. A bot's switching off applies to its project's MCP servers too; its own are the last
// word. m may be nil.
func (m *Manager) ForSession(project, bot string, pluginTags ...string) *Manager {
	if m == nil {
		return m
	}
	var off Only
	var mcp []MCPServer
	if project != "" {
		if m.core.projectOff != nil {
			o := m.core.projectOff(project)
			off.Skills, off.MCP = append(off.Skills, o.Skills...), append(off.MCP, o.MCP...)
		}
		if m.core.projectLayer != nil {
			l := m.core.projectLayer(project)
			off.Skills, off.MCP = append(off.Skills, l.Off.Skills...), append(off.MCP, l.Off.MCP...)
			mcp = append(mcp, l.MCP...)
		}
	}
	if bot != "" && m.core.botLayer != nil {
		l := m.core.botLayer(bot)
		off.Skills, off.MCP = append(off.Skills, l.Off.Skills...), append(off.MCP, l.Off.MCP...)
		var kept []MCPServer
		for _, s := range mcp {
			if !contains(l.Off.MCP, s.Name) {
				kept = append(kept, s)
			}
		}
		mcp = append(kept, l.MCP...)
	}
	for _, ids := range pluginTags {
		plugins, _ := m.SelectedPlugins(project, ids)
		for _, p := range plugins {
			mcp = append(mcp, p.MCP...)
		}
	}
	if len(off.Skills) == 0 && len(off.MCP) == 0 && len(mcp) == 0 {
		return m
	}
	// Later wins by name: the bot's own over the project's
	byName := map[string]int{}
	var own []MCPServer
	for _, s := range mcp {
		if s.Command == "" && s.URL == "" {
			continue
		}
		s.Enabled = true // a layer's own are on while they are there: removing one is how it goes
		if i, ok := byName[s.Name]; ok {
			own[i] = s
			continue
		}
		byName[s.Name] = len(own)
		own = append(own, s)
	}
	out := &Manager{core: m.core, only: m.only, layerMCP: own}
	if len(off.Skills) > 0 || len(off.MCP) > 0 {
		off.Skills = withSplit(off.Skills)
		out.off = &off
	}
	return out
}

// LayerMCP: the session's project's and bot's own MCP servers (ForSession). Given whatever the MCP source or the
// agent's list says: the layer was set up to work with them.
func (m *Manager) LayerMCP() []MCPServer {
	if m == nil {
		return nil
	}
	return m.layerMCP
}

// layerNames: the names of LayerMCP, which win over a server of the same name from elsewhere.
func (m *Manager) layerNames() map[string]bool {
	out := map[string]bool{}
	for _, s := range m.LayerMCP() {
		out[s.Name] = true
	}
	return out
}

// DropsSkills / DropsMCP: the session's project switched some off. m may be nil.
func (m *Manager) DropsSkills() bool { return m != nil && m.off != nil && len(m.off.Skills) > 0 }
func (m *Manager) DropsMCP() bool    { return m != nil && m.off != nil && len(m.off.MCP) > 0 }

// OffSkills / OffMCP: the names the project switched off (nil when none).
func (m *Manager) OffSkills() []string {
	if !m.DropsSkills() {
		return nil
	}
	return m.off.Skills
}

func (m *Manager) OffMCP() []string {
	if !m.DropsMCP() {
		return nil
	}
	return m.off.MCP
}

// LimitsSkills / LimitsMCP：这个角色有没有限定。m 可以是 nil。
func (m *Manager) LimitsSkills() bool { return m != nil && m.only != nil && m.only.Skills != nil }
func (m *Manager) LimitsMCP() bool    { return m != nil && m.only != nil && m.only.MCP != nil }

// AllowSkill / AllowMCP: on the role's list (true without one) and not switched off by the project.
func (m *Manager) AllowSkill(name string) bool {
	return (!m.LimitsSkills() || contains(m.only.Skills, name)) && !contains(m.OffSkills(), name)
}

func (m *Manager) AllowMCP(name string) bool {
	return (!m.LimitsMCP() || contains(m.only.MCP, name)) && !contains(m.OffMCP(), name)
}

// GerdrSkillsOn / OwnSkillsOn / GerdrMCPOn / OwnMCPOn: does this agent get gerdr's pool / the engine's own
// skills (MCP servers). The global source only decides for an agent that doesn't name its skills (MCP); one that
// does gets exactly the names it lists, from either side, so a role can use a gerdr skill without switching the
// source for every session (it used to be filtered out silently). Switched-off ones (Enabled false) are never
// given either way: off stays a global kill switch. m may be nil.
func (m *Manager) GerdrSkillsOn(s Settings) bool {
	return m.LimitsSkills() || s.SkillSource.UsesGerdr()
}
func (m *Manager) OwnSkillsOn(s Settings) bool {
	return m.LimitsSkills() || s.SkillSource != SourceGerdr
}
func (m *Manager) GerdrMCPOn(s Settings) bool { return m.LimitsMCP() || s.MCPSource.UsesGerdr() }
func (m *Manager) OwnMCPOn(s Settings) bool   { return m.LimitsMCP() || s.MCPSource != SourceGerdr }

// AllowRepoSkill: for a skill that comes with the repository being worked on (Claude's .claude/skills in it, Codex's
// "repo" scope). A role's list doesn't apply: it picks among the skills installed for everything, and couldn't name
// these (the picker lists no repository), so a role with a list used to lose every repository skill. Only the
// project switching the name off drops one.
func (m *Manager) AllowRepoSkill(name string) bool { return !contains(m.OffSkills(), name) }

// FilterSkills / FilterMCP: what the role's list and the project leave (a repository's skill: AllowRepoSkill).
func (m *Manager) FilterSkills(in []Skill) []Skill {
	if !m.LimitsSkills() && !m.DropsSkills() {
		return in
	}
	var out []Skill
	for _, s := range in {
		if s.Origin == OriginRepo && m.AllowRepoSkill(s.Name) || s.Origin != OriginRepo && m.AllowSkill(s.Name) {
			out = append(out, s)
		}
	}
	return out
}

func (m *Manager) FilterMCP(in []MCPServer) []MCPServer {
	if !m.LimitsMCP() && !m.DropsMCP() {
		return in
	}
	var out []MCPServer
	for _, s := range in {
		if m.AllowMCP(s.Name) {
			out = append(out, s)
		}
	}
	return out
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func (m *Manager) file() string      { return filepath.Join(m.dir, "ext.json") }
func (m *Manager) SkillsDir() string { return filepath.Join(m.dir, "skills") }

func (m *Manager) Settings() Settings {
	m.mu.Lock()
	defer m.mu.Unlock()
	var s Settings
	if b, err := os.ReadFile(m.file()); err == nil {
		_ = json.Unmarshal(b, &s)
	}
	if !s.MCPSource.valid() {
		s.MCPSource = SourceAgent
	}
	if !s.SkillSource.valid() {
		s.SkillSource = SourceAgent
	}
	if s.MCP == nil {
		s.MCP = []MCPServer{}
	}
	if s.DisabledSkills == nil {
		s.DisabledSkills = []string{}
	}
	s.DisabledSkills = withSplit(s.DisabledSkills)
	return s
}

// splitInto: built-in skills that used to be one. The gerdr skill's description outgrew what agents show of it
// (everything past the first part was cut, so the browser part was never seen), so it was split by topic. Every
// list of skill names written before then (switched off, a role's skills, a project's switched-off) means the parts
// too: a role that named "gerdr" keeps getting all of it, a "gerdr" switched off keeps all of it off.
var splitInto = map[string][]string{"gerdr": {"gerdr-browser", "gerdr-setup", "gerdr-events", "gerdr-image"}}

// withSplit is names plus the parts of any split skill it names, each once. nil stays nil (Only: "no limit").
func withSplit(names []string) []string {
	out := names
	for _, n := range names {
		for _, part := range splitInto[n] {
			if !contains(out, part) {
				if len(out) == len(names) {
					out = append([]string(nil), names...)
				}
				out = append(out, part)
			}
		}
	}
	return out
}

func (m *Manager) Save(s Settings) error {
	if err := s.Validate(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.MarshalIndent(s, "", "  ")
	if err := os.MkdirAll(m.dir, 0o700); err != nil {
		return err
	}
	tmp := m.file() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.file())
}

// Validate: what Save refuses (bad source, bad / duplicate MCP names, a server with neither command nor URL).
func (s Settings) Validate() error {
	if !s.MCPSource.valid() || !s.SkillSource.valid() {
		return errors.New(i18n.S("来源只能是 agent / both / gerdr", "source must be agent, both or gerdr"))
	}
	seen := map[string]bool{}
	for _, v := range s.MCP {
		if !ValidName(v.Name) {
			return fmt.Errorf(i18n.S("MCP 名字 %q 不合法：只能用字母、数字、- 和 _", "invalid MCP name %q: use only letters, digits, - and _"), v.Name)
		}
		if seen[v.Name] {
			return fmt.Errorf(i18n.S("MCP 名字 %q 重复了", "duplicate MCP name %q"), v.Name)
		}
		seen[v.Name] = true
		if v.Remote() {
			if v.URL == "" {
				return fmt.Errorf(i18n.S("MCP %q 缺 URL", "MCP %q has no URL"), v.Name)
			}
		} else if v.Command == "" {
			return fmt.Errorf(i18n.S("MCP %q 缺命令", "MCP %q has no command"), v.Name)
		}
	}
	return nil
}

// Fingerprint：设置 + gerdr skill 目录的样子。claude 的进程拿它判断要不要换（参数只能启动时给）。
func (m *Manager) Fingerprint() string {
	s := m.Settings()
	h := sha256.New()
	_ = json.NewEncoder(h).Encode(s)
	for _, sk := range m.Builtin() {
		fmt.Fprintln(h, "builtin", sk.Name, sk.Enabled)
	}
	if m.GerdrSkillsOn(s) {
		for _, sk := range m.Skills() {
			fmt.Fprintln(h, sk.Name, sk.Enabled)
		}
	}
	if m.only != nil {
		_ = json.NewEncoder(h).Encode(m.only)
	}
	if m.off != nil {
		_ = json.NewEncoder(h).Encode(m.off)
	}
	if len(m.layerMCP) > 0 {
		_ = json.NewEncoder(h).Encode(m.layerMCP)
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// MigrateNativeMCP：以前 Native 引擎在来源不是「只用 Gerdr 的」时借 Claude Code 配的 MCP（~/.claude.json 用户级那些），
// 现在它只用 Gerdr 那份。升级后头一回启动把它借着用的那几个拷进 Gerdr 那份（名字已有的不动），不然升级完它的 MCP 一下子全没了。
// 只做一次（<dir>/native-mcp-migrated 记着）；当时来源是「只用 Gerdr 的」就没借过，什么都不拷。
// 拷进来不影响 Claude Code / Codex：来源是「只用 Agent 自己的」时它们不读 Gerdr 那份；是「两者都用」时同名的本来就有。
func (m *Manager) MigrateNativeMCP() (added []string, err error) {
	mark := filepath.Join(m.dir, "native-mcp-migrated")
	if _, err := os.Stat(mark); err == nil {
		return nil, nil
	}
	s := m.Settings()
	if s.MCPSource != SourceGerdr {
		have := map[string]bool{}
		for _, v := range s.MCP {
			have[v.Name] = true
		}
		for _, v := range ClaudeMCP("") {
			if have[v.Name] || !ValidName(v.Name) {
				continue
			}
			if v.Remote() && v.Type == "" {
				v.Type = "http"
			} else if !v.Remote() {
				v.Type = "stdio"
			}
			v.Enabled = true
			s.MCP = append(s.MCP, v)
			added = append(added, v.Name)
		}
		if len(added) > 0 {
			if err := m.Save(s); err != nil {
				return nil, err
			}
		}
	}
	if err := os.MkdirAll(m.dir, 0o700); err != nil {
		return added, err
	}
	return added, os.WriteFile(mark, []byte("1\n"), 0o600)
}

// ---- gerdr 自己的 skill ----

func (m *Manager) Skills() []Skill {
	dis := map[string]bool{}
	for _, n := range m.Settings().DisabledSkills {
		dis[n] = true
	}
	out := scanSkills(m.SkillsDir(), "gerdr")
	for i := range out {
		out[i].Enabled = !dis[out[i].Name]
	}
	return out
}

func (m *Manager) skillPath(name string) (string, error) {
	if !ValidName(name) {
		return "", fmt.Errorf(i18n.S("skill 名字 %q 不合法：只能用字母、数字、- 和 _", "invalid skill name %q: use only letters, digits, - and _"), name)
	}
	return filepath.Join(m.SkillsDir(), name, "SKILL.md"), nil
}

func (m *Manager) ReadSkill(name string) (string, error) {
	p, err := m.skillPath(name)
	if err != nil {
		return "", err
	}
	b, err := os.ReadFile(p)
	return string(b), err
}

func (m *Manager) WriteSkill(name, content string) error {
	p, err := m.skillPath(name)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return os.WriteFile(p, []byte(content), 0o644)
}

func (m *Manager) DeleteSkill(name string) error {
	p, err := m.skillPath(name)
	if err != nil {
		return err
	}
	return os.RemoveAll(filepath.Dir(p))
}

// ImportSkill 把 agent 那边的一个 skill（整个目录，脚本和参考文件一起）拷进 gerdr。
// src 必须是 AgentSkills 列出来的某一个 —— 调用方核过，这里不信任意路径。
func (m *Manager) ImportSkill(src Skill) error {
	if !ValidName(src.Name) {
		return fmt.Errorf(i18n.S("skill 名字 %q 不合法", "invalid skill name %q"), src.Name)
	}
	dst := filepath.Join(m.SkillsDir(), src.Name)
	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf(i18n.S("Gerdr 里已经有一个叫 %s 的 skill 了", "Gerdr already has a skill named %s"), src.Name)
	}
	return copyDir(src.Dir, dst)
}

// AddSkillDir copies a whole skill folder (SKILL.md plus its scripts / references) into gerdr's skills as name.
// Any local path: only the CLI calls it, as the user; the HTTP API keeps to ImportSkill's listed folders.
func (m *Manager) AddSkillDir(name, src string, replace bool) error {
	if _, err := m.skillPath(name); err != nil {
		return err
	}
	return addSkillDir(m.SkillsDir(), name, src, replace)
}

func addSkillDir(root, name, src string, replace bool) error {
	if _, err := os.Stat(filepath.Join(src, "SKILL.md")); err != nil {
		return fmt.Errorf("%s has no SKILL.md", src)
	}
	dst := filepath.Join(root, name)
	if _, err := os.Stat(dst); err == nil {
		if !replace {
			return fmt.Errorf("there is already a skill named %s (--replace to overwrite it)", name)
		}
		if err := os.RemoveAll(dst); err != nil {
			return err
		}
	}
	return copyDir(src, dst)
}

// Signature changes whenever ext.json, gerdr's skills folder or a project's does (a skill added, removed or edited), so the
// backend can tell open Settings pages to reload after `gerdr skill` / `gerdr mcp` or a hand edit.
func (m *Manager) Signature() string {
	h := sha256.New()
	b, _ := os.ReadFile(m.file())
	h.Write(b)
	ents, _ := os.ReadDir(m.SkillsDir())
	for _, e := range ents {
		if st, err := os.Stat(filepath.Join(m.SkillsDir(), e.Name(), "SKILL.md")); err == nil {
			fmt.Fprintln(h, e.Name(), st.Size(), st.ModTime().UnixNano())
		}
	}
	fmt.Fprintln(h, m.projectsSignature())
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// Watch polls Signature and calls onChange when it moves. Polling, like config.Store.Watch: a handful of stats a
// second, and no fsnotify dependency or per-OS quirks.
func (m *Manager) Watch(onChange func()) {
	go func() {
		last := m.Signature()
		for {
			time.Sleep(1500 * time.Millisecond)
			if sig := m.Signature(); sig != last {
				last = sig
				onChange()
			}
		}
	}()
}

// ClaudeAddDir：给 claude `--add-dir` 的目录。它要的布局是 <dir>/.claude/skills/<名>/SKILL.md，
// 所以做一个壳：.claude/skills 下只放这次要给它的那几个 skill 的符号链接（内置的 + 用得上 gerdr 的时候
// gerdr 自己那份里开着的）。关掉的不链进来，用不着 skillOverrides。
// --add-dir 同时会放开这个目录的文件权限，所以别直接给 GERDR_DIR —— 那里有令牌。
// 每个会话一个壳（id）：同时起的两个 claude 别互相改对方正在读的目录。
//
// extra: this session's own skill folders (its panel's skills/, its project's), linked whatever the source or the
// role says, and first.
func (m *Manager) ClaudeAddDir(id string, includeGerdr bool, extra ...string) (string, error) {
	shell := filepath.Join(m.dir, "run", "claude-skills", id)
	skills := filepath.Join(shell, ".claude", "skills")
	_ = os.RemoveAll(skills)
	if err := os.MkdirAll(skills, 0o755); err != nil {
		return "", err
	}
	list := m.Builtin()
	if includeGerdr {
		list = append(list, m.Skills()...)
	}
	list = m.FilterSkills(list)
	n := 0
	for _, root := range extra {
		ents, _ := os.ReadDir(root)
		for _, e := range ents {
			dir := filepath.Join(root, e.Name())
			if _, err := os.Stat(filepath.Join(dir, "SKILL.md")); err != nil {
				continue
			}
			// The session's own folders go first, so their skill wins over a same-named one of gerdr's (Symlink fails
			// on an existing name): the closer one is the one meant, as a repository's skill wins over a user one
			if err := os.Symlink(dir, filepath.Join(skills, e.Name())); err == nil {
				n++
			}
		}
	}
	for _, sk := range list {
		if !sk.Enabled {
			continue
		}
		if err := os.Symlink(sk.Dir, filepath.Join(skills, filepath.Base(sk.Dir))); err == nil {
			n++
		}
	}
	if n == 0 {
		return "", nil
	}
	return shell, nil
}

// ---- 内置 skill ----

//go:embed all:builtin
var builtinFS embed.FS

func (m *Manager) BuiltinDir() string { return filepath.Join(m.dir, "builtin-skills") }

// installBuiltin 把内置 skill 写到 <dir>/builtin-skills（每次启动覆盖：内容是 gerdr 的，不是用户的；
// 想改就导入到 gerdr 自己那份里改、把内置的关掉）。
func (m *Manager) installBuiltin() {
	m.builtinOnce.Do(func() {
		dst := m.BuiltinDir()
		_ = os.RemoveAll(dst)
		_ = fs.WalkDir(builtinFS, "builtin", func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			b, err := builtinFS.ReadFile(p)
			if err != nil {
				return err
			}
			t := filepath.Join(dst, filepath.FromSlash(strings.TrimPrefix(p, "builtin/")))
			_ = os.MkdirAll(filepath.Dir(t), 0o755)
			return os.WriteFile(t, b, 0o644)
		})
	})
}

// Builtin: gerdr's built-in skills (sessions working together, changing the UI) and the enabled add-ons' (SetAddonSkills).
// Given to every agent whatever the skill source, unless switched off in Settings.
func (m *Manager) Builtin() []Skill {
	m.installBuiltin()
	return m.InstalledBuiltin()
}

// InstalledBuiltin lists the built-in skills as they are on disk, without (re)installing them. For the CLI
// (`gerdr skill`): installing deletes and rewrites builtin-skills, which would pull the files out from under the
// running backend's claude processes, and would write this binary's copy over the backend's.
func (m *Manager) InstalledBuiltin() []Skill {
	dis := map[string]bool{}
	for _, n := range m.Settings().DisabledSkills {
		dis[n] = true
	}
	out := scanSkills(m.BuiltinDir(), "builtin")
	// The enabled add-ons' own: after gerdr's, so a built-in name is never taken over by an add-on
	if m.core.addonSkills != nil {
		have := map[string]bool{}
		for _, sk := range out {
			have[sk.Name] = true
		}
		for _, sk := range m.core.addonSkills() {
			if !have[sk.Name] {
				have[sk.Name] = true
				out = append(out, sk)
			}
		}
	}
	for i := range out {
		out[i].Enabled = !dis[out[i].Name]
	}
	return out
}

// ---- 扫 skill ----

func scanSkills(root, origin string) []Skill {
	var out []Skill
	ents, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	for _, e := range ents {
		dir := filepath.Join(root, e.Name())
		if st, err := os.Stat(dir); err != nil || !st.IsDir() { // 跟符号链接
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, "SKILL.md"))
		if err != nil {
			continue
		}
		name, desc := frontmatter(string(b))
		if name == "" {
			name = e.Name()
		}
		out = append(out, Skill{Name: name, Description: desc, Dir: dir, Enabled: true, Origin: origin})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Frontmatter is frontmatter for the CLI (`gerdr skill add` checks a SKILL.md before storing it).
func Frontmatter(s string) (name, desc string) { return frontmatter(s) }

// frontmatter 读 SKILL.md 开头 --- 之间的 name / description。description 可以是多行的
// （`description: >` / `|` 后面跟缩进的几行，或者直接换行接着写），拼成一行。
func frontmatter(s string) (name, desc string) {
	s = strings.TrimPrefix(s, "\ufeff")
	if !strings.HasPrefix(s, "---") {
		return "", ""
	}
	rest := s[3:]
	end := strings.Index(rest, "\n---")
	if end < 0 {
		return "", ""
	}
	lines := strings.Split(rest[:end], "\n")
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		k, v, ok := strings.Cut(line, ":")
		if !ok || strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			continue
		}
		v = strings.TrimSpace(v)
		switch strings.TrimSpace(k) {
		case "name":
			name = strings.Trim(v, `"'`)
		case "description":
			if v == "" || v == "|" || v == ">" || v == ">-" || v == "|-" {
				var parts []string
				for i+1 < len(lines) && (strings.HasPrefix(lines[i+1], " ") || strings.HasPrefix(lines[i+1], "\t")) {
					i++
					parts = append(parts, strings.TrimSpace(lines[i]))
				}
				desc = strings.Join(parts, " ")
			} else {
				desc = strings.Trim(v, `"'`)
			}
		}
	}
	return name, desc
}

func copyDir(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		t := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(t, 0o755)
		}
		if d.Type()&fs.ModeSymlink != 0 {
			target, err := os.Readlink(p)
			if err != nil {
				return err
			}
			return os.Symlink(target, t)
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		info, _ := d.Info()
		mode := fs.FileMode(0o644)
		if info != nil {
			mode = info.Mode().Perm()
		}
		return os.WriteFile(t, b, mode)
	})
}
