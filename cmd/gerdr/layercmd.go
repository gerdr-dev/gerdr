package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/work"
	"github.com/spf13/cobra"
)

// layer is the --project / --bot of `gerdr skill` and `gerdr mcp`: which layer below the global settings a command
// works on (global → project → bot, each with its own skills / MCP servers and what it switches off of the layers
// above; ext.Layer, work/botlayer.go). Neither: the global settings, as before.
type layer struct{ project, bot string }

func (l *layer) flags(c *cobra.Command) {
	c.Flags().StringVar(&l.project, "project", "", "a Gerdr project's id: that project's own (its sessions only)")
	c.Flags().StringVar(&l.bot, "bot", "", "a bot's key (<panel>:<id>, gerdr bot list): that bot's own (its conversations only)")
}

func (l layer) set() bool { return l.project != "" || l.bot != "" }

func (l layer) check() error {
	if l.project != "" && l.bot != "" {
		return fmt.Errorf("either --project or --bot")
	}
	return nil
}

// label is what the output says the layer is.
func (l layer) label() map[string]any {
	if l.bot != "" {
		return map[string]any{"bot": l.bot}
	}
	return map[string]any{"project": l.project}
}

// skillsRoot is the layer's own skills folder.
func (l layer) skillsRoot(m *ext.Manager) (string, error) {
	if err := l.check(); err != nil {
		return "", err
	}
	if l.bot != "" {
		return work.New(config.FromEnv().Dir, nil).BotSkillsDir(l.bot)
	}
	return m.ProjectSkillsDir(l.project)
}

// projectConf reads config.json projects.<id>.
func projectConf(project string) (off ext.Only, mcp []ext.MCPServer) {
	st, _ := openConfig()
	var c struct {
		Projects map[string]struct {
			Skills []string        `json:"disabledSkills"`
			MCP    []string        `json:"disabledMcp"`
			Own    []ext.MCPServer `json:"mcp"`
		} `json:"projects"`
	}
	_ = json.Unmarshal(st.Get(), &c)
	p := c.Projects[project]
	return ext.Only{Skills: p.Skills, MCP: p.MCP}, p.Own
}

// switchOff takes name out of (off) or back into (on) what the layer gets of the layers above; kind is skill / mcp.
func (l layer) switchOff(kind, name string, on bool) error {
	if err := l.check(); err != nil {
		return err
	}
	edit := func(list []string) []string {
		list = slices.DeleteFunc(list, func(n string) bool { return n == name })
		if !on {
			list = append(list, name)
		}
		return list
	}
	if l.bot != "" {
		r := work.New(config.FromEnv().Dir, nil)
		bl, err := r.ReadBotLayer(l.bot)
		if err != nil {
			return err
		}
		if kind == "skill" {
			bl.DisabledSkills = edit(bl.DisabledSkills)
		} else {
			bl.DisabledMCP = edit(bl.DisabledMCP)
		}
		return r.SaveBotLayer(l.bot, bl)
	}
	if !ext.ValidProject(l.project) {
		return fmt.Errorf("invalid project %q", l.project)
	}
	off, _ := projectConf(l.project)
	field, list := "disabledSkills", off.Skills
	if kind != "skill" {
		field, list = "disabledMcp", off.MCP
	}
	list = edit(list)
	path := "projects." + l.project + "." + field
	if len(list) == 0 {
		return editConfig(path, nil, true, false)
	}
	return editConfig(path, list, false, false)
}

// ownMCP reads the layer's own MCP servers; saveMCP writes them.
func (l layer) ownMCP() ([]ext.MCPServer, error) {
	if err := l.check(); err != nil {
		return nil, err
	}
	if l.bot != "" {
		bl, err := work.New(config.FromEnv().Dir, nil).ReadBotLayer(l.bot)
		return bl.MCP, err
	}
	if !ext.ValidProject(l.project) {
		return nil, fmt.Errorf("invalid project %q", l.project)
	}
	_, own := projectConf(l.project)
	return own, nil
}

// givenMCP is the gerdr servers the layer's sessions get: the global ones that are on and it doesn't switch off, then
// its own (which replace a global one of the same name). No layer: the global ones.
func (l layer) givenMCP() ([]ext.MCPServer, error) {
	var own []ext.MCPServer
	var off []string
	if l.set() {
		var err error
		if own, err = l.ownMCP(); err != nil {
			return nil, err
		}
		if l.bot != "" { // with what its panel ships for it
			own = work.New(config.FromEnv().Dir, nil).BotExtLayer(l.bot).MCP
		}
		off = l.offNames("mcp")
	}
	out := []ext.MCPServer{}
	for _, s := range openExt().Settings().MCP {
		if s.Enabled && !slices.Contains(off, s.Name) && findMCP(own, s.Name) < 0 {
			out = append(out, s)
		}
	}
	return append(out, own...), nil
}

func (l layer) saveMCP(list []ext.MCPServer) error {
	if l.bot != "" {
		r := work.New(config.FromEnv().Dir, nil)
		bl, err := r.ReadBotLayer(l.bot)
		if err != nil {
			return err
		}
		bl.MCP = list
		return r.SaveBotLayer(l.bot, bl)
	}
	path := "projects." + l.project + ".mcp"
	if len(list) == 0 {
		return editConfig(path, nil, true, false)
	}
	var v any
	b, _ := json.Marshal(list)
	_ = json.Unmarshal(b, &v)
	return editConfig(path, v, false, false)
}

func (l layer) printSkill(root, name string) error {
	out := l.label()
	out["ok"], out["name"], out["dir"] = true, name, filepath.Join(root, name)
	printJSON(out)
	return nil
}

// offNames: what the layer switches off of kind (skill / mcp).
func (l layer) offNames(kind string) []string {
	var off ext.Only
	if l.bot != "" {
		bl, _ := work.New(config.FromEnv().Dir, nil).ReadBotLayer(l.bot)
		off = ext.Only{Skills: bl.DisabledSkills, MCP: bl.DisabledMCP}
	} else {
		off, _ = projectConf(l.project)
	}
	out := off.MCP
	if kind == "skill" {
		out = off.Skills
	}
	if out == nil {
		out = []string{}
	}
	return out
}

func (l layer) addMCP(s ext.MCPServer, replace bool) error {
	list, err := l.ownMCP()
	if err != nil {
		return err
	}
	s.Enabled = true
	if i := findMCP(list, s.Name); i >= 0 {
		if !replace {
			return fmt.Errorf("it already has an MCP server named %s (--replace to overwrite it)", s.Name)
		}
		list[i] = s
	} else {
		list = append(list, s)
	}
	if err := l.saveMCP(list); err != nil {
		return err
	}
	out := l.label()
	out["ok"], out["server"] = true, viewMCP([]ext.MCPServer{s})[0]
	printJSON(out)
	return nil
}

func (l layer) rmMCP(name string) error {
	list, err := l.ownMCP()
	if err != nil {
		return err
	}
	i := findMCP(list, name)
	if i < 0 {
		return fmt.Errorf("it has no MCP server of its own named %q (gerdr mcp list with the same --project / --bot)", name)
	}
	if err := l.saveMCP(slices.Delete(list, i, i+1)); err != nil {
		return err
	}
	out := l.label()
	out["ok"], out["removed"] = true, name
	printJSON(out)
	return nil
}
