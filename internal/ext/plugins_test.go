package ext

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentPluginLifecycle(t *testing.T) {
	m := New(t.TempDir())
	for _, id := range []string{"", "..", "a--b", "A", "../bad", "a/b", "test..test"} {
		if _, err := m.CreatePlugin(id, ""); err == nil {
			t.Fatal(id)
		}
	}
	p, err := m.CreatePlugin("video.edit", "Video")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.CreatePlugin(p.Name, "overwrite"); err == nil {
		t.Fatal("overwrote existing package")
	}
	write := func(part, skill, body string) {
		t.Helper()
		if _, e := m.PluginFile("first", p.Name, part, skill, &body); e != nil {
			t.Fatal(e)
		}
	}
	write("memory", "", "draft first")
	write("skill", "storyboard", "---\nname: storyboard\ndescription: Plan the shots\n---\n")
	write("mcp", "", `{"$schema":"`+mcpSchema+`","mcpServers":{"frames":{"type":"stdio","command":"node","args":["${PLUGIN_ROOT}/index.js"],"env":{"CACHE":"${PLUGIN_DATA}/cache"}},"files":{"type":"streamable-http","url":"https://example.com/mcp"}}}`)
	if _, err = m.PluginFile("first", p.Name, "skill", "../foo", nil); err == nil {
		t.Fatal("unsafe path")
	}
	if v, e := m.PluginFile("second", p.Name, "memory", "", nil); v != "" || e != nil {
		t.Fatal(v, e)
	}
	if len(m.ForSession("first", "").LayerMCP()) != 0 {
		t.Fatal("plugins must be opt in")
	}
	scoped := m.ForSession("first", "", p.Name)
	servers := scoped.LayerMCP()
	if len(servers) != 2 || servers[0].Type != "http" || servers[1].Args[1] != p.Dir || servers[1].Args[3] != p.Dir+"/index.js" || !strings.Contains(servers[1].Env["CACHE"], "first") {
		t.Fatalf("%+v", servers)
	}
	if _, ok := scoped.CodexMCPOverrides()["mcp_servers."+servers[1].Name]; !ok {
		t.Fatal("no Codex server")
	}
	if !strings.Contains(strings.Join(scoped.ClaudeArgs("test", t.TempDir(), nil), " "), servers[1].Name) {
		t.Fatal("no Claude server")
	}
	other, err := m.CreatePlugin("game", "")
	if err != nil {
		t.Fatal(err)
	}
	if ps, e := m.SelectedPlugins("first", p.Name+",game"); len(ps) != 2 || e != nil || len(ps[0].Skills) != 1 {
		t.Fatal(ps, e)
	}
	skill := "---\nname: storyboard\ndescription: Something else\n---\n"
	if _, e := m.PluginFile("first", other.Name, "skill", "storyboard", &skill); e != nil {
		t.Fatal(e)
	}
	if _, e := m.SelectedPlugins("first", p.Name+",game"); e == nil {
		t.Fatal("skill collision")
	}
	if err := m.ArchivePlugin(p.Name); err != nil {
		t.Fatal(err)
	}
	if len(m.Plugins("first")) != 1 {
		t.Fatal("not archived")
	}
	if _, err := m.CreatePlugin(p.Name, ""); err != nil {
		t.Fatal(err)
	}
	if v, e := m.PluginFile("first", p.Name, "memory", "", nil); e != nil || v != "draft first" {
		t.Fatal(v, e)
	}
}
func TestPluginValidation(t *testing.T) {
	src := t.TempDir()
	m := New(t.TempDir())
	file := filepath.Join(src, "plugin.json")
	if e := os.WriteFile(file, []byte(`{"name":"test"}`), 0600); e != nil {
		t.Fatal(e)
	}
	if _, err := m.InstallPlugin(src); err == nil {
		t.Fatal("missing schema")
	}
	if e := os.WriteFile(file, []byte(`{"name":"test","$schema":"`+pluginSchema+`"}`), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.Symlink(t.TempDir(), filepath.Join(src, "skills")); e == nil {
		if _, err := m.InstallPlugin(src); err == nil {
			t.Fatal("symlink")
		}
	}
	list, w := parsePluginMCP([]byte(`{"$schema":"`+mcpSchema+`","mcpServers":{
 "a":{"type":"stdio","command":"./../escape"},
 "b":{"type":"stdio","command":"node","cwd":"${PLUGIN_ROOT}/../escape"},
 "c":{"type":"streamable-http","url":"http://example.com/mcp"},
 "d":{"type":"stdio","command":"node","url":"oops"},
 "e":{"type":"streamable-http","url":"http://localhost:3000/mcp"}}}`), "test", src, t.TempDir())
	if len(list) != 1 || len(w) != 4 {
		t.Fatal(list, w)
	}
}
