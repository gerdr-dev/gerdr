package agentwire

import (
	"fmt"
	"path/filepath"
	"strings"

	acp "github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

// ExternalPrompt is what gerdr tells an external ACP agent (a config.json "command", e.g. Antigravity's `agy acp`):
// the same things claude / codex / native get in their system prompt — the GUI hint, gerdr's skills, the project's
// memory, the repository's notes, the task folder, the system file — plus the role's prompt.
//
// The "keep the user posted" line (acpx.ProgressHint) isn't added here: an external agent gets it as its default
// prompt instead (hub.presetAgents, Settings → Agent fills it in for a new one), where the person can see, change or
// delete it — a line forced on an agent we don't control is one they can't take back if it reads badly there.
//
// claude / codex / native are gerdr's own adapters, so the hub hands them SessionPrompt directly and they put it in
// their system prompt. An external agent speaks ACP itself, and ACP has no system prompt (session/new takes cwd,
// mcpServers and _meta, and agy ignores _meta), so none of this reached it: an agy session didn't know the project's
// memory or the `gerdr` CLI. The hub puts this text in front of the first message of each agent session instead
// (hub/context.go).
func ExternalPrompt(em *ext.Manager, sessionID, cwd string, meta map[string]any, role string) string {
	parts := []string{acpx.GUIHint}
	if em != nil {
		if s := skillsText(skillsFor(forSession(em, meta), cwd, acpx.SkillRoots(meta))); s != "" {
			parts = append(parts, s)
		}
	}
	if p := strings.TrimSpace(SessionPrompt(em)(sessionID, cwd, meta)); p != "" {
		parts = append(parts, p)
	}
	if r := strings.TrimSpace(role); r != "" {
		parts = append(parts, r)
	}
	return strings.Join(parts, "\n\n")
}

// skillsText lists skills the way native's system prompt does (agents/native/prompt.go): the description is all the
// agent sees when deciding whether to open one, so it is cut where Claude Code cuts it (1536), not shorter.
func skillsText(skills []native.Skill) string {
	if len(skills) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("# Skills\nSkills are packaged instructions for specific tasks. When a task matches a skill's description, read its SKILL.md first and follow it (paths inside are relative to the skill's directory).\n")
	for _, s := range skills {
		fmt.Fprintf(&b, "- %s: %s (%s)\n", s.Name, cutLine(s.Description, 1536), filepath.Join(s.Dir, "SKILL.md"))
	}
	return strings.TrimRight(b.String(), "\n")
}

// cutLine squeezes t onto one line and cuts it at n runes.
func cutLine(t string, n int) string {
	t = strings.Join(strings.Fields(t), " ")
	if r := []rune(t); len(r) > n {
		return string(r[:n]) + "…"
	}
	return t
}

// ExternalMCP is gerdr's MCP servers (Settings → Agent → MCP) for an external ACP agent, as session/new's
// mcpServers. claude / codex / native get them through gerdr's adapters (their own config, native's client); an external
// agent only through ACP. Same rule as claude / codex: given when the MCP source includes gerdr's (or a role / project
// limits MCP); the agent's own config (agy's mcp_config.json) is its business. ACP only allows http / sse servers when
// the agent says it takes them (mcpCapabilities), so those are left out otherwise rather than failing session/new.
func ExternalMCP(em *ext.Manager, meta map[string]any, caps acp.McpCapabilities) []acp.McpServer {
	if em == nil {
		return nil
	}
	m := forSession(em, meta)
	list := m.LayerMCP()
	if m.GerdrMCPOn(m.Settings()) {
		list = resolveMCP(m)
	}
	var out []acp.McpServer
	for _, s := range list {
		headers := []acp.HttpHeader{}
		for k, v := range s.Headers {
			headers = append(headers, acp.HttpHeader{Name: k, Value: v})
		}
		switch {
		case !s.Remote():
			env := []acp.EnvVariable{}
			for k, v := range s.Env {
				env = append(env, acp.EnvVariable{Name: k, Value: v})
			}
			args := s.Args
			if args == nil {
				args = []string{}
			}
			out = append(out, acp.McpServer{Stdio: &acp.McpServerStdio{Name: s.Name, Command: s.Command, Args: args, Env: env}})
		case s.Type == "sse" && caps.Sse:
			out = append(out, acp.McpServer{Sse: &acp.McpServerSseInline{Name: s.Name, Type: "sse", Url: s.URL, Headers: headers}})
		case s.Type != "sse" && caps.Http:
			out = append(out, acp.McpServer{Http: &acp.McpServerHttpInline{Name: s.Name, Type: "http", Url: s.URL, Headers: headers}})
		}
	}
	return out
}
