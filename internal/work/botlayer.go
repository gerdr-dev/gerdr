package work

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// A bot's own skills and MCP servers, and what it switches off of what its project gives: the last of the three layers
// a conversation's skills and MCP come from (global → project → bot; the person, 2026-12-11, choosing this over a
// bot copying the roles' pick-list: "I want the joke bot to have a skill of its own"). The same two things as a
// project's (ext.Layer), kept in the bot's panel as the person's (user/bots/<id>/), so a panel's own intake (the
// Superagent's secretary) has one too and a panel update leaves it alone:
//
//	user/bots/<id>/skills/<name>/SKILL.md   its own skills, a skill root of its conversations (tag bot=<key>)
//	user/bots/<id>/layer.json               { mcp: [...], disabledSkills: [...], disabledMcp: [...] }
//
// Applied before a conversation's next turn, as a project's are (ext.Manager.ForSession, agentwire.BotKey).
//
// A panel ships its bots' own too, beside their intakes (the person, 2026-12-12: a panel carrying a bot with skills
// of its own), updated with the panel:
//
//	bots/<id>/skills/<name>/SKILL.md        given to the bot's conversations after the person's own (same name: theirs)
//	bots/<id>/mcp.json                      { mcp: [...] }, under the person's own by name, switched off by disabledMcp
//
// Memory isn't shipped: it is what each person teaches the bot (user/bots/<id>/memory); what the panel's author wants
// every install to start with is a skill.

// BotLayer is a bot's layer.json.
type BotLayer struct {
	MCP            []ext.MCPServer `json:"mcp,omitempty"`
	DisabledSkills []string        `json:"disabledSkills,omitempty"`
	DisabledMCP    []string        `json:"disabledMcp,omitempty"`
}

// BotDir is the bot's own folder in its panel (user/bots/<id>), whether or not it exists yet.
func (r *Runner) BotDir(key string) (string, error) {
	panel, id, ok := SplitIntakeKey(key)
	if !ok || !scheduleIDRe.MatchString(id) {
		return "", fmt.Errorf(i18n.S("bot 要写成 <面板>:<id>，不是 %q", "a bot is <panel>:<id>, not %q"), key)
	}
	dir, err := r.Dir(r.Canon(panel))
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, UserDir, "bots", id), nil
}

// ShippedBotDir is the bot's folder in the panel itself (bots/<id>), what the panel ships for it.
func (r *Runner) ShippedBotDir(key string) (string, error) {
	d, err := r.BotDir(key)
	if err != nil {
		return "", err
	}
	panel := filepath.Dir(filepath.Dir(filepath.Dir(d))) // <panel>/user/bots/<id>
	return filepath.Join(panel, "bots", filepath.Base(d)), nil
}

// ShippedBotSkillsDir is where the skills its panel ships for the bot are.
func (r *Runner) ShippedBotSkillsDir(key string) (string, error) {
	d, err := r.ShippedBotDir(key)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "skills"), nil
}

// ShippedBotMCP is the MCP servers its panel ships for the bot (bots/<id>/mcp.json), the malformed ones left out.
func (r *Runner) ShippedBotMCP(key string) []ext.MCPServer {
	d, err := r.ShippedBotDir(key)
	if err != nil {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(d, "mcp.json"))
	if err != nil {
		return nil
	}
	var f struct {
		MCP []ext.MCPServer `json:"mcp"`
	}
	if json.Unmarshal(b, &f) != nil {
		return nil
	}
	var out []ext.MCPServer
	for _, s := range f.MCP {
		if ext.ValidName(s.Name) && (s.Command != "" || s.URL != "") {
			s.Enabled = true
			out = append(out, s)
		}
	}
	return out
}

// BotSkillsDir is where the bot's own skills are.
func (r *Runner) BotSkillsDir(key string) (string, error) {
	d, err := r.BotDir(key)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "skills"), nil
}

// ReadBotLayer is the bot's layer.json (empty when there is none).
func (r *Runner) ReadBotLayer(key string) (BotLayer, error) {
	var l BotLayer
	d, err := r.BotDir(key)
	if err != nil {
		return l, err
	}
	b, err := os.ReadFile(filepath.Join(d, "layer.json"))
	if errors.Is(err, os.ErrNotExist) {
		return l, nil
	}
	if err != nil {
		return l, err
	}
	if err := json.Unmarshal(b, &l); err != nil {
		return l, fmt.Errorf(i18n.S("%s 的 layer.json 格式不对：%w", "%s: layer.json is malformed: %w"), key, err)
	}
	return l, nil
}

// SaveBotLayer writes the bot's layer.json, checked as Gerdr's own MCP list is (names, command or URL).
func (r *Runner) SaveBotLayer(key string, l BotLayer) error {
	if _, err := r.intake(key); err != nil {
		return err
	}
	seen := map[string]bool{}
	for i, s := range l.MCP {
		s.Name = strings.TrimSpace(s.Name)
		if !ext.ValidName(s.Name) || seen[s.Name] {
			return fmt.Errorf(i18n.S("MCP 名字 %q 不合法或重复", "MCP name %q is invalid or taken twice"), s.Name)
		}
		if s.Command == "" && s.URL == "" {
			return fmt.Errorf(i18n.S("MCP %s 要有命令或 URL", "MCP %s needs a command or a URL"), s.Name)
		}
		seen[s.Name] = true
		s.Enabled = true
		l.MCP[i] = s
	}
	l.DisabledSkills, l.DisabledMCP = cleanNames(l.DisabledSkills), cleanNames(l.DisabledMCP)
	d, err := r.BotDir(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(d, 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(l, "", "  ")
	return os.WriteFile(filepath.Join(d, "layer.json"), append(b, '\n'), 0o644)
}

// BotExtLayer is the bot's layer for ext.Manager.ForSession (empty for a key that isn't a bot here).
func (r *Runner) BotExtLayer(key string) ext.Layer {
	l, err := r.ReadBotLayer(key)
	if err != nil {
		return ext.Layer{}
	}
	// What the panel ships, unless the person switched it off or has one of the same name
	mcp := l.MCP
	for _, s := range r.ShippedBotMCP(key) {
		if !slices.Contains(l.DisabledMCP, s.Name) && !slices.ContainsFunc(l.MCP, func(o ext.MCPServer) bool { return o.Name == s.Name }) {
			mcp = append(mcp, s)
		}
	}
	return ext.Layer{Off: ext.Only{Skills: l.DisabledSkills, MCP: l.DisabledMCP}, MCP: mcp}
}

// intake finds one intake by key, switched-off ones too.
func (r *Runner) intake(key string) (Intake, error) {
	list, _ := r.intakes(true)
	for _, in := range list {
		if in.Key == key {
			return in, nil
		}
	}
	return Intake{}, fmt.Errorf(i18n.S("没有 bot %s", "no bot %s"), key)
}

func cleanNames(in []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, n := range in {
		n = strings.TrimSpace(n)
		if n != "" && !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}

// BotMemory is the bot's own memory: user/bots/<id>/memory, the project memory's format (one fact per .md, MEMORY.md
// the index), its index put into every conversation of the bot (agentwire.botMemoryText). ok false when there is no
// such bot or its panel keeps its memory itself (Intake.OwnMemory). The person, 2026-12-12: every bot gets one.
func (r *Runner) BotMemory(key string) (dir, name string, ok bool) {
	in, err := r.intake(key)
	if err != nil || in.OwnMemory {
		return "", "", false
	}
	d, err := r.BotDir(key)
	if err != nil {
		return "", "", false
	}
	return filepath.Join(d, "memory"), in.Name, true
}

// PanelMemoryDir is where a panel's own memory is (user/panel-memory): the middle of the three memory layers by whose
// conversations (project → panel → bot; the person, 2026-12-12). Not user/memory: a panel may keep files of its own
// there (the Superagent's mid-term memory), which aren't entries.
func (r *Runner) PanelMemoryDir(key string) (string, error) {
	dir, err := r.Dir(r.Canon(key))
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, UserDir, "panel-memory"), nil
}

// PanelMemory is the panel's own memory and its title, its index put into every conversation the panel started and
// their helpers (agentwire.panelMemoryText). ok false when there is no such panel.
func (r *Runner) PanelMemory(key string) (dir, name string, ok bool) {
	d, err := r.PanelMemoryDir(key)
	if err != nil {
		return "", "", false
	}
	if st, err := os.Stat(filepath.Dir(filepath.Dir(d))); err != nil || !st.IsDir() {
		return "", "", false
	}
	return d, r.PanelTitle(key), true
}

// PanelTitle is the panel's title from its ui.json, its key when it has none.
func (r *Runner) PanelTitle(key string) string {
	if c, err := r.UIConfig(key); err == nil {
		if t, _ := c["title"].(string); strings.TrimSpace(t) != "" {
			return t
		}
	}
	return key
}
