package agentwire

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/agents/claude"
	"github.com/gerdr-dev/gerdr/agents/codex"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/rpcline"
)

// ClaudeExt hands the claude adapter gerdr's skill / MCP settings (m nil = claude's own config only).
func ClaudeExt(m *ext.Manager) claude.Ext { return claudeExt{m} }

type claudeExt struct{ m *ext.Manager }

// ProjectKey is the _meta key the hub puts a session's project in (hub.Options.Project): the project's skill / MCP
// limit applies on top of the agent's (ext.Manager.ForProject).
const ProjectKey = "project"

// BotKey is the _meta key the hub puts the bot a session works for in (its tag bot): the bot's own MCP servers and
// what it switches off apply on top of its project's (ext.Manager.ForSession).
const BotKey = "bot"

// PanelKey is the _meta key of the panel a session works for (its panel tag, its bot's panel, or that of the
// conversation it reports to).
const PanelKey = "panel"

// forSession is m narrowed to the session's project and bot.
func forSession(m *ext.Manager, meta map[string]any) *ext.Manager {
	p, _ := acpx.GetMeta(meta, ProjectKey)
	s, _ := p.(string)
	b, _ := acpx.GetMeta(meta, BotKey)
	bot, _ := b.(string)
	ids, _ := acpx.GetMeta(meta, ext.PluginTag)
	selected, _ := ids.(string)
	return m.ForSession(s, bot, selected)
}

func (x claudeExt) Fingerprint(meta map[string]any) string {
	if x.m == nil {
		return ""
	}
	return forSession(x.m, meta).Fingerprint() + ext.RootsFingerprint(acpx.SkillRoots(meta))
}

func (x claudeExt) Args(sessionID, cwd string, meta map[string]any) []string {
	if x.m == nil {
		return nil
	}
	args := forSession(x.m, meta).ClaudeArgs(sessionID, cwd, acpx.SkillRoots(meta))
	// The artifacts folder is outside the repository: --add-dir lets claude write there without asking each time.
	// Only once it exists (claude refuses a missing --add-dir); the first write asks, the next process doesn't.
	if d := acpx.ArtifactsDir(meta); d != "" {
		if st, err := os.Stat(d); err == nil && st.IsDir() {
			args = append(args, "--add-dir", d)
		}
	}
	return args
}

func (x claudeExt) MCPFingerprint(cwd string) string { return x.m.ClaudeMCPFingerprint(cwd) }

// CodexExt hands the codex adapter gerdr's skill / MCP settings (m nil = codex's own config only).
func CodexExt(m *ext.Manager) codex.Ext {
	if m == nil {
		return nil // a nil interface, not a wrapped nil pointer: the adapter checks for nil
	}
	return codexExt{m}
}

type codexExt struct{ m *ext.Manager }

func (x codexExt) Fingerprint(meta map[string]any) string {
	return forSession(x.m, meta).Fingerprint() + ext.RootsFingerprint(acpx.SkillRoots(meta))
}

// Config 把 skill / MCP 设置翻成 thread/start、thread/resume 的 config 覆盖。
// 覆盖是**合并**进用户配置的，所以「关掉 codex 自己的」只能逐个列出来关（见 ext 包注释）。
func (x codexExt) Config(ctx context.Context, rpc *rpcline.Conn, cwd string, meta map[string]any, log *slog.Logger) map[string]any {
	x.m = forSession(x.m, meta)
	skillRoots := acpx.SkillRoots(meta)
	st := x.m.Settings()
	cfg := x.m.CodexMCPOverrides()
	if st.MCPSource == ext.SourceGerdr || x.m.LimitsMCP() {
		mine := map[string]bool{}
		if x.m.GerdrMCPOn(st) {
			for _, v := range st.MCP {
				mine[v.Name] = true
			}
		}
		// 只用 gerdr 的：codex 自己的全关；角色限定了 MCP：codex 自己的里没挑的关（gerdr 那份已经在 CodexMCPOverrides 里筛过）
		for _, v := range ext.CodexMCP() {
			if !mine[v.Name] && (!x.m.OwnMCPOn(st) || !x.m.AllowMCP(v.Name)) {
				cfg["mcp_servers."+v.Name+".enabled"] = false
			}
		}
	}
	// What the project switched off (ext.ForProject) of codex's own: gerdr's are already left out of CodexMCPOverrides.
	// Only servers that exist: setting enabled on an unknown name would make a server entry with no command.
	for _, v := range ext.CodexMCP() {
		if x.m.DropsMCP() && !x.m.AllowMCP(v.Name) {
			cfg["mcp_servers."+v.Name+".enabled"] = false
		}
	}
	// gerdr 的 skill 目录是整个 app-server 的设置：每次接 thread 前按当前设置摆一遍。
	// 内置 skill（多会话协作、改界面）不管来源选什么都给；gerdr 自己那份要选了才给。
	x.m.Builtin() // 确保已经装到磁盘上
	// This thread's own (its panel's skills/, its project's): given whatever the source or the role says, like the
	// built-in ones, since the session was started to work by them. First, as claude links them first.
	roots := append(append([]string(nil), skillRoots...), x.m.BuiltinDir())
	if x.m.GerdrSkillsOn(st) {
		roots = append(roots, x.m.SkillsDir())
	}
	if err := rpc.Call(ctx, "skills/extraRoots/set", map[string]any{"extraRoots": roots}, nil); err != nil {
		log.Warn("skills/extraRoots/set failed", "err", err)
	}
	if st.SkillSource != ext.SourceAgent || len(st.DisabledSkills) > 0 || x.m.LimitsSkills() || x.m.DropsSkills() {
		var res struct {
			Data []struct {
				Skills []struct {
					Name    string `json:"name"`
					Path    string `json:"path"`
					Scope   string `json:"scope"`
					Enabled bool   `json:"enabled"`
				} `json:"skills"`
			} `json:"data"`
		}
		params := map[string]any{"forceReload": true}
		if cwd != "" {
			params["cwds"] = []string{cwd}
		}
		if err := rpc.Call(ctx, "skills/list", params, &res); err != nil {
			log.Warn("skills/list failed", "err", err)
		}
		dis := map[string]bool{}
		for _, n := range st.DisabledSkills {
			dis[n] = true
		}
		// codex 报回来的路径是解开过符号链接的（/var → /private/var），比前缀前这边也解一遍。
		under := func(p, dir string) bool {
			if real, err := filepath.EvalSymlinks(dir); err == nil && strings.HasPrefix(p, real+string(filepath.Separator)) {
				return true
			}
			return strings.HasPrefix(p, dir+string(filepath.Separator))
		}
		// skills.config 整个被覆盖掉，所以用户自己在 config.toml 里关掉的也要照抄一遍。
		off := []map[string]any{}
		for _, e := range res.Data {
			for _, sk := range e.Skills {
				var disable bool
				switch {
				case !sk.Enabled:
					disable = true
				case under(sk.Path, x.m.BuiltinDir()):
					disable = dis[sk.Name]
				case underAny(sk.Path, skillRoots, under):
					disable = false
				case under(sk.Path, x.m.SkillsDir()):
					disable = dis[sk.Name] || !x.m.GerdrSkillsOn(st)
				default:
					disable = !x.m.OwnSkillsOn(st) && sk.Scope != "system"
				}
				// 角色限定了 skill：没挑的也关。codex 自带的（system）界面上列不出来、挑不了，不动它们。
				// The repository's own ("repo") aren't on any role's list either: only the project switches them off.
				allow := x.m.AllowSkill(sk.Name)
				if sk.Scope == "repo" {
					allow = x.m.AllowRepoSkill(sk.Name)
				}
				if !disable && sk.Scope != "system" && !underAny(sk.Path, skillRoots, under) && !allow {
					disable = true
				}
				if disable {
					off = append(off, map[string]any{"path": sk.Path, "enabled": false})
				}
			}
		}
		cfg["skills.config"] = off
	}
	return cfg
}

func underAny(p string, dirs []string, under func(p, dir string) bool) bool {
	for _, d := range dirs {
		if under(p, d) {
			return true
		}
	}
	return false
}

// The agents' own memories are off inside Gerdr: the person's memory is Gerdr's three layers (internal/memlayer), given
// to every agent, and what one agent kept to itself would be lost to the others (2026-12-14, docs/dev/MEMORY.md).
// Claude Code's auto memory has an environment switch; Codex's memories are config keys of its [memories] table,
// passed to app-server as -c overrides (a person's config.toml doesn't win over them).
var (
	ClaudeNoMemoryEnv = []string{"CLAUDE_CODE_DISABLE_AUTO_MEMORY=1"}
	CodexNoMemoryArgs = []string{"-c", "memories.generate_memories=false", "-c", "memories.use_memories=false"}
)
