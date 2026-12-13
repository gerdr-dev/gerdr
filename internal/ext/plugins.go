package ext

// Portable packages live outside the old plugins/ directory (now Add-ons).
// User data never goes into a package: replacing it cannot overwrite personal notes.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

const PluginTag = "agentPlugins"
const pluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
const mcpSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"

var pluginID = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,62}[a-z0-9])?$`)

func validPlugin(id string) bool {
	return pluginID.MatchString(id) && !strings.Contains(id, "..") && !strings.Contains(id, "--") && filepath.IsLocal(id)
}

type Plugin struct {
	DefaultEnabled bool `json:"defaultEnabled,omitempty"` // remote new-session preview

	Name        string      `json:"name"`
	Description string      `json:"description,omitempty"`
	Version     string      `json:"version,omitempty"`
	Dir         string      `json:"dir"`
	Skills      []string    `json:"skills"`
	Servers     []string    `json:"servers"`
	Warnings    []string    `json:"warnings,omitempty"`
	MCP         []MCPServer `json:"-"`
}

func manifest(dir string) (Plugin, error) {
	var meta struct {
		Schema                                                    string `json:"$schema"`
		Name, Description, Version, Homepage, Repository, License string
		Keywords                                                  []string
		Author                                                    map[string]string
		Extensions                                                map[string]json.RawMessage
	}
	var p Plugin
	if err := readJSON(filepath.Join(dir, "plugin.json"), &meta); err != nil {
		return p, err
	}
	if meta.Schema != pluginSchema || !validPlugin(meta.Name) {
		return p, fmt.Errorf(i18n.S("plugin.json 需要有效的 name 和 $schema %s", "plugin.json requires a valid name and $schema %s"), pluginSchema)
	}
	for k := range meta.Author {
		if k != "name" && k != "email" && k != "url" {
			return p, fmt.Errorf("plugin.json: author.%s", k)
		}
	}
	p = Plugin{Name: meta.Name, Description: meta.Description, Version: meta.Version, Dir: dir, Skills: []string{}, Servers: []string{}}
	return p, nil
}

func (m *Manager) pluginDir(id string) string { return filepath.Join(m.dir, "agent-plugins", id) }

func (m *Manager) PluginData(project, id string) (string, error) {
	d, err := m.projectDir(project)
	if err != nil {
		return "", err
	}
	if !validPlugin(id) {
		return "", fmt.Errorf("plugin: %q", id)
	}
	return filepath.Join(d, "plugin-data", id), nil
}

// Install copies a trusted local package. Snapshotting rather than linking it
// keeps later edits in an unchecked checkout out of already enabled sessions.
func (m *Manager) InstallPlugin(src string) (Plugin, error) {
	var zero Plugin
	if strings.HasPrefix(src, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return zero, err
		}
		src = filepath.Join(home, src[2:])
	}
	src, err := filepath.EvalSymlinks(src)
	if err != nil {
		return zero, err
	}
	src, err = filepath.Abs(src)
	if err != nil {
		return zero, err
	}
	if st, err := os.Lstat(filepath.Join(src, "plugin.json")); err != nil || !st.Mode().IsRegular() {
		return zero, errors.New(i18n.S("需要包含 plugin.json 的目录", "expected a directory containing plugin.json"))
	}
	p, err := manifest(src)
	if err != nil {
		return zero, err
	}
	base := m.pluginDir("")
	if err = os.MkdirAll(base, 0700); err != nil {
		return zero, err
	}
	resolved, err := filepath.EvalSymlinks(base)
	if err != nil {
		return zero, err
	}
	if rel, e := filepath.Rel(src, resolved); e == nil && (rel == "." || filepath.IsLocal(rel)) {
		return zero, errors.New("plugin: recursive install")
	}
	dest := m.pluginDir(p.Name)
	if _, err = os.Lstat(dest); !os.IsNotExist(err) {
		return zero, fmt.Errorf(i18n.S("插件 %s 已安装", "plugin %s already installed"), p.Name)
	}
	tmp, err := os.MkdirTemp(base, ".install-")
	if err != nil {
		return zero, err
	}
	defer os.RemoveAll(tmp)
	if err = os.CopyFS(tmp, os.DirFS(src)); err != nil {
		return zero, err
	}
	if err = fs.WalkDir(os.DirFS(tmp), ".", func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if !d.IsDir() && !d.Type().IsRegular() {
			return fmt.Errorf(i18n.S("不支持链接或特殊文件 %s", "unsupported link or special file %s"), path)
		}
		return nil
	}); err != nil {
		return zero, err
	}
	copied, e := manifest(tmp)
	if e != nil {
		return zero, e
	}
	if copied.Name != p.Name {
		return zero, errors.New("plugin.json changed during installation")
	}
	if err = os.Rename(tmp, dest); err != nil {
		return zero, err
	}
	return m.Plugin("default", p.Name)
}

func (m *Manager) CreatePlugin(id, description string) (Plugin, error) {
	return m.createPlugin(id, description, "", "")
}

func (m *Manager) createPlugin(id, description, skillDir, skillName string) (Plugin, error) {
	if !validPlugin(id) {
		return Plugin{}, errors.New(i18n.S("插件 ID 需用小写字母、数字、点或短横线，首尾为字母或数字，最多 64 个字符", "Use up to 64 lowercase letters, digits, dots or hyphens, starting and ending with a letter or digit"))
	}
	tmp, err := os.MkdirTemp("", "gerdr-plugin-")
	if err != nil {
		return Plugin{}, err
	}
	defer os.RemoveAll(tmp)
	b, _ := json.MarshalIndent(map[string]string{"$schema": pluginSchema, "name": id, "description": description}, "", "  ")
	if err = os.WriteFile(filepath.Join(tmp, "plugin.json"), b, 0600); err != nil {
		return Plugin{}, err
	}
	if skillDir != "" {
		root := filepath.Join(tmp, "skills")
		if err = os.Mkdir(root, 0700); err != nil {
			return Plugin{}, err
		}
		if err = os.Rename(skillDir, filepath.Join(root, skillName)); err != nil {
			return Plugin{}, err
		}
	}
	return m.InstallPlugin(tmp)
}

func (m *Manager) Plugin(project, id string) (Plugin, error) {
	data, err := m.PluginData(project, id)
	if err != nil {
		return Plugin{}, err
	}
	root := m.pluginDir(id)
	p, err := manifest(root)
	if err != nil {
		return Plugin{}, err
	}
	if p.Name != id {
		return Plugin{}, fmt.Errorf("plugin.json: %s != %s", id, p.Name)
	}
	for _, s := range scanSkills(filepath.Join(root, "skills"), "plugin") {
		p.Skills = append(p.Skills, s.Name)
	}
	if b, e := os.ReadFile(filepath.Join(root, "mcp.json")); e == nil {
		p.MCP, p.Warnings = parsePluginMCP(b, id, root, data)
		for _, s := range p.MCP {
			p.Servers = append(p.Servers, s.Name)
		}
	} else if !os.IsNotExist(e) {
		p.Warnings = append(p.Warnings, e.Error())
	}
	return p, nil
}

func (m *Manager) Plugins(project string) []Plugin {
	out := []Plugin{}
	ds, _ := os.ReadDir(m.pluginDir(""))
	for _, d := range ds {
		if d.IsDir() && validPlugin(d.Name()) {
			p, err := m.Plugin(project, d.Name())
			if err == nil {
				out = append(out, p)
			}
		}
	}
	return out
}

func (m *Manager) SelectedPlugins(project, tag string) ([]Plugin, error) {
	if tag == "" {
		return nil, nil
	}
	if project == "" {
		project = "default"
	}
	// New sessions reject invalid selections. On resume one removed package
	// must not disable the other plugins in a conversation.
	var out []Plugin
	var problems []error
	seen := map[string]string{}
	loaded := map[string]bool{}
next:
	for _, id := range strings.Split(tag, ",") {
		if loaded[id] {
			continue
		}
		p, err := m.Plugin(project, id)
		if err != nil {
			problems = append(problems, fmt.Errorf("plugin %q: %w", id, err))
			continue
		}
		names := append(slices.Clone(p.Skills), p.Servers...)
		for _, name := range names {
			if other := seen[name]; other != "" && other != id {
				problems = append(problems, fmt.Errorf(i18n.S("插件 %s 和 %s 同名冲突 %s", "plugins %s and %s conflict on %s"), other, id, name))
				continue next
			}
		}
		for _, name := range names {
			seen[name] = id
		}
		loaded[id] = true
		out = append(out, p)
	}
	return out, errors.Join(problems...)
}

// Only expose the three editable parts, never a path supplied by a caller.
func (m *Manager) PluginFile(project, id, part, skill string, content *string) (string, error) {
	p, err := m.Plugin(project, id)
	if err != nil {
		return "", err
	}
	data, _ := m.PluginData(project, id)
	var file string
	switch part {
	case "memory":
		file = filepath.Join(data, "MEMORY.md")
	case "mcp":
		file = filepath.Join(p.Dir, "mcp.json")
		if content != nil {
			if _, bad := parsePluginMCP([]byte(*content), id, p.Dir, data); len(bad) > 0 {
				return "", errors.New(strings.Join(bad, "\n"))
			}
		}
	case "skill":
		file, err = SkillFile(filepath.Join(p.Dir, "skills"), skill)
		if err != nil {
			return "", err
		}
		if content != nil {
			n, d := Frontmatter(*content)
			if n != skill || d == "" {
				return "", fmt.Errorf(i18n.S("SKILL.md 需要 name: %s 和 description", "SKILL.md needs name: %s and description"), skill)
			}
		}
	default:
		return "", fmt.Errorf("plugin: %q", part)
	}
	if content == nil {
		b, e := os.ReadFile(file)
		if os.IsNotExist(e) {
			if part == "mcp" {
				return "{\n  \"$schema\": \"" + mcpSchema + "\",\n  \"mcpServers\": {}\n}", nil
			}
			return "", nil
		}
		return string(b), e
	}
	if err = os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), ".edit-")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(*content)
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(tmp.Name(), file)
	}
	return *content, err
}

func strictJSON(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if !json.Valid(b) {
		return errors.New("invalid JSON")
	}
	return d.Decode(v)
}

// Uninstall keeps the user's copy recoverable, including edits made after install.
func (m *Manager) ArchivePlugin(id string) error {
	if !validPlugin(id) {
		return fmt.Errorf("plugin: %q", id)
	}
	base := filepath.Join(m.dir, "removed-agent-plugins")
	if err := os.MkdirAll(base, 0700); err != nil {
		return err
	}
	d, err := os.MkdirTemp(base, id+"-")
	if err != nil {
		return err
	}
	return os.Rename(m.pluginDir(id), filepath.Join(d, id))
}
