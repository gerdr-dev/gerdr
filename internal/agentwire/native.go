// Package agentwire wires the public agents (github.com/gerdr-dev/gerdr/agents/...) into gerdr. For native: skills and
// MCP servers from gerdr's settings (internal/ext), MCP sign-in (internal/mcpauth), the login shell's PATH and the
// child environment (sysenv), and API keys kept in secrets.json (internal/config); for claude / codex, gerdr's
// skill / MCP settings (cli.go). The agents import none of gerdr's internal packages, so other programs can embed
// them; everything gerdr-specific comes in through their Options here.
package agentwire

import (
	"context"

	"github.com/gerdr-dev/gerdr/acpx"

	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/mcpauth"
	"github.com/gerdr-dev/gerdr/internal/memstore"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// SessionEnvKey: bash commands see which session they run in (`gerdr session current` asks /api/resolve with it).
const SessionEnvKey = "GERDR_NATIVE_SESSION_ID"

// Options is native.Options as gerdr runs it. em nil = only Claude Code's skills and no MCP servers (the
// stand-alone `gerdr acp native`).
func NativeOptions(dir string, em *ext.Manager, cfg func() native.Config, prompt string) native.Options {
	return native.Options{
		Dir: dir, Config: cfg, Prompt: prompt, AppendPrompt: SessionPrompt(em), ModelLists: true,
		MemoryFile: memoryFile(em),
		Skills: func(cwd string, meta map[string]any) []native.Skill {
			return skillsFor(forSession(em, meta), cwd, acpx.SkillRoots(meta))
		},
		MCP: func(cwd string, meta map[string]any) []native.MCPServer {
			var out []native.MCPServer
			for _, s := range resolveMCP(forSession(em, meta)) {
				out = append(out, MCPServer(s))
			}
			return out
		},
		MCPAuth: Auth{},
		Env:     ChildEnv,
		BashEnv: func(sessionID string, _ map[string]any) []string {
			return []string{SessionEnvKey + "=" + sessionID}
		},
		SafeCommand: sysenv.SafeGerdrCLI,
		Images:      ImageLimits,
	}
}

// ImageLimits are Claude Code's (2.1.316): every edge within 2000 px whatever the model allows (Anthropic rejects
// a request with many images if any edge is over 2000-3000 px, and the image then fails every later turn since it
// stays in the history), at most 4784 tiles of 28×28 (the newer models' image_limits.maxImageTokens; older ones
// scale bigger images down server-side anyway), and 3.75 MB raw, which is the API's 5 MB once base64-encoded.
//
// Tools' images: JPEG at the browser's own quality for screenshots, and 8 to 15 of them in a request. Looking at a page
// again takes a step or two, a comparison rarely more than a few pictures.
var ImageLimits = native.ImageLimits{MaxEdge: 2000, MaxTokens: 4784, MaxBytes: 3932160, ToolJPEG: 80, ToolKeep: 8}

// ChildEnv is the environment for the agent's child processes: the login shell's PATH, minus the variables that
// would make them mistake who they are (sysenv.ChildEnv).
func ChildEnv(extra ...string) []string {
	sysenv.AdoptLoginPath()
	return sysenv.ChildEnv(extra...)
}

// Auth hands native the tokens from mcpauth.Default (Claude Code's login, else gerdr's own), looked up per call
// since main sets Default at startup.
type Auth struct{}

func (Auth) Token(ctx context.Context, name, url string, headers map[string]string) string {
	if st := mcpauth.Default; st != nil {
		return st.Token(ctx, name, url, headers)
	}
	return ""
}

func (Auth) Invalidate(name, url string) {
	if st := mcpauth.Default; st != nil {
		st.Invalidate(name, url)
	}
}

// MCPServer converts gerdr's MCP setting to native's.
func MCPServer(s ext.MCPServer) native.MCPServer {
	return native.MCPServer{Name: s.Name, Type: s.Type, Command: s.Command, Args: s.Args, Env: s.Env, URL: s.URL, Headers: s.Headers}
}

// resolveMCP：Native 引擎要用的服务器 = Gerdr 那份里开着的（角色限定了的再筛）。不看设置里的来源 ——
// 来源只管 Claude Code / Codex。以前「Agent 自己的」对 Native 来说就是借 Claude Code 配的（~/.claude.json），
// 分出「引擎」之后用户看不懂一个引擎为什么跟着另一个引擎的配置走，改成只用 Gerdr 的（升级时 ext.MigrateNativeMCP 把借着用的导入过来一次）。
func resolveMCP(m *ext.Manager) []ext.MCPServer {
	if m == nil {
		return nil
	}
	var out []ext.MCPServer
	layer := map[string]bool{}
	for _, s := range m.LayerMCP() {
		layer[s.Name] = true
	}
	for _, s := range m.Settings().MCP {
		if s.Enabled && m.AllowMCP(s.Name) && !layer[s.Name] {
			out = append(out, s)
		}
	}
	// The project's / bot's own MCP servers, whatever the rest says
	return append(out, m.LayerMCP()...)
}

// skillsFor：给这个 agent 的 skill —— 内置的（gerdr、gerdr-ui）总是给；「agent 自己的」当成 Claude Code 的那份
// （用户级、项目级：这个 agent 没有自己的 skill 目录，用户的 skill 基本都在 ~/.claude/skills 里）；
// 设置里的来源（只用 agent 的 / 两者 / 只用 gerdr 的）照常生效。同名的先到先得。
func skillsFor(m *ext.Manager, cwd string, roots []string) []native.Skill {
	var all []ext.Skill
	// The session's own skill folders (its project's, a panel's) first: given whatever the source or a role says, as
	// for claude / codex, and a name here wins over the same name elsewhere.
	var own []ext.Skill
	for _, r := range roots {
		own = append(own, ext.ScanSkills(r, ext.OriginProject)...)
	}
	var st ext.Settings // zero source = agent, for m == nil
	if m != nil {
		all = append(all, m.Builtin()...)
		st = m.Settings()
		if m.GerdrSkillsOn(st) {
			all = append(all, m.Skills()...)
		}
	}
	if m.OwnSkillsOn(st) {
		all = append(all, ext.ClaudeSkills(cwd)...)
	}
	seen := map[string]bool{}
	var kept []ext.Skill
	for _, s := range all {
		if !s.Enabled || seen[s.Name] {
			continue
		}
		seen[s.Name] = true
		kept = append(kept, s)
	}
	var out []native.Skill
	ownNames := map[string]bool{}
	for _, s := range own {
		if !ownNames[s.Name] && m.AllowRepoSkill(s.Name) { // only the project switching the name off drops one
			ownNames[s.Name] = true
			out = append(out, native.Skill{Name: s.Name, Description: s.Description, Dir: s.Dir})
		}
	}
	for _, s := range m.FilterSkills(kept) {
		if ownNames[s.Name] {
			continue
		} // 角色限定了 skill 的话只留挑中的（m 是 nil 也行）
		out = append(out, native.Skill{Name: s.Name, Description: s.Description, Dir: s.Dir})
	}
	return out
}

// WithKeys swaps config.Hidden for the real keys from secrets.json.
func WithKeys(c native.Config, sec *config.Secrets) native.Config {
	ps := make([]native.Provider, len(c.Providers))
	for i, p := range c.Providers {
		ps[i] = WithKey(p, sec)
	}
	c.Providers = ps
	return c
}

func WithKey(p native.Provider, sec *config.Secrets) native.Provider {
	if p.APIKey == config.Hidden {
		p.APIKey = sec.Get(config.LLMKeyName(p.ID))
	}
	return p
}

// memoryFile is native.Options.MemoryFile: the files of the person's memory (memstore's three layers), nil without
// a manager (the stand-alone adapter keeps none).
func memoryFile(em *ext.Manager) func(string) (string, bool) {
	if em == nil {
		return nil
	}
	r := memstore.DefaultRoots(em.Root())
	return func(p string) (string, bool) {
		l := memstore.LayerOf(r, p)
		return l, l != ""
	}
}
