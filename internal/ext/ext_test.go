package ext

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestFrontmatter(t *testing.T) {
	n, d := frontmatter("---\nname: a\ndescription: >\n  line one\n  line two\nother: x\n---\nbody")
	if n != "a" || d != "line one line two" {
		t.Fatalf("%q %q", n, d)
	}
	n, d = frontmatter("---\nname: \"b\"\ndescription: 'one line'\n---\n")
	if n != "b" || d != "one line" {
		t.Fatalf("%q %q", n, d)
	}
}

// claude 自己配的 MCP 变了（claude mcp add）指纹要变，~/.claude.json 里别的东西变了不能变（不然每轮都换进程）。
func TestClaudeMCPFingerprint(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	cwd := t.TempDir()
	write := func(s string) {
		if err := os.WriteFile(filepath.Join(h, ".claude.json"), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var m *Manager
	write(`{"numStartups":1,"mcpServers":{}}`)
	a := m.ClaudeMCPFingerprint(cwd)
	write(`{"numStartups":2,"mcpServers":{}}`)
	if b := m.ClaudeMCPFingerprint(cwd); b != a {
		t.Fatalf("无关字段变了指纹也变了：%s → %s", a, b)
	}
	write(`{"numStartups":2,"mcpServers":{},"projects":{"` + cwd + `":{"mcpServers":{"foxden":{"type":"http","url":"https://x/mcp"}}}}}`)
	if b := m.ClaudeMCPFingerprint(cwd); b == a {
		t.Fatal("项目里加了 MCP，指纹没变")
	}
}

// 角色只挑了几个 skill / MCP：claude 自己配的里没挑的要关掉，MCP 只剩挑中的而且 strict（别的一概不读），
// 内置 skill 没挑的也不链进壳目录。
func TestClaudeArgsScoped(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	cwd := t.TempDir()
	if err := os.WriteFile(filepath.Join(h, ".claude.json"), []byte(`{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"keep", "drop"} {
		d := filepath.Join(h, ".claude", "skills", n)
		_ = os.MkdirAll(d, 0o755)
		_ = os.WriteFile(filepath.Join(d, "SKILL.md"), []byte("---\nname: "+n+"\ndescription: d\n---\n"), 0o644)
	}
	m := New(t.TempDir()).Scoped(Only{Skills: []string{"keep", "gerdr"}, MCP: []string{"a"}})
	args := m.ClaudeArgs("s1", cwd, nil)
	get := func(flag string) string {
		for i, a := range args {
			if a == flag && i+1 < len(args) {
				return args[i+1]
			}
		}
		return ""
	}
	var mc struct {
		MCPServers map[string]any `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(get("--mcp-config")), &mc); err != nil || len(mc.MCPServers) != 1 || mc.MCPServers["a"] == nil {
		t.Fatalf("--mcp-config 应当只有 a：%v %v", mc.MCPServers, err)
	}
	if !slices.Contains(args, "--strict-mcp-config") {
		t.Fatal("限定了 MCP 要 --strict-mcp-config")
	}
	var st struct {
		SkillOverrides map[string]string `json:"skillOverrides"`
	}
	_ = json.Unmarshal([]byte(get("--settings")), &st)
	if st.SkillOverrides["drop"] != "off" || st.SkillOverrides["keep"] != "" {
		t.Fatalf("skillOverrides 不对：%v", st.SkillOverrides)
	}
	links, _ := os.ReadDir(filepath.Join(get("--add-dir"), ".claude", "skills"))
	var names []string
	for _, l := range links {
		names = append(names, l.Name())
	}
	// "gerdr" brings the skills it was split into (withSplit), still not gerdr-ui
	if !slices.Equal(names, []string{"gerdr", "gerdr-browser", "gerdr-events", "gerdr-image", "gerdr-secrets", "gerdr-setup", "gerdr-sync"}) {
		t.Fatalf("only the built-in skills picked belong in the shell dir: %v", names)
	}
	// 没限定的 Manager 不带这些
	if args := New(t.TempDir()).ClaudeArgs("s2", cwd, nil); slices.Contains(args, "--strict-mcp-config") {
		t.Fatalf("没限定不该 strict：%v", args)
	}
}

// 以前 Native 借着用的 Claude Code MCP，升级后导入到 Gerdr 那份一次；已有的同名不动，第二次不再导。
func TestMigrateNativeMCP(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	_ = os.WriteFile(filepath.Join(h, ".claude.json"), []byte(`{"mcpServers":{"okr":{"type":"http","url":"https://x/mcp"},"mine":{"command":"y"}}}`), 0o600)
	m := New(t.TempDir())
	st := m.Settings()
	st.MCP = []MCPServer{{Name: "mine", Command: "keep", Enabled: false}}
	_ = m.Save(st)
	added, err := m.MigrateNativeMCP()
	if err != nil || !slices.Equal(added, []string{"okr"}) {
		t.Fatalf("应当只导入 okr：%v %v", added, err)
	}
	got := m.Settings().MCP
	if len(got) != 2 || got[0].Command != "keep" || got[1].Name != "okr" || !got[1].Enabled || got[1].Type != "http" {
		t.Fatalf("导入结果不对：%+v", got)
	}
	_ = os.WriteFile(filepath.Join(h, ".claude.json"), []byte(`{"mcpServers":{"later":{"command":"z"}}}`), 0o600)
	if added, _ := m.MigrateNativeMCP(); len(added) != 0 {
		t.Fatalf("只做一次：%v", added)
	}
}

// A role that names its skills / MCP gets gerdr's pool even when the global source is "agent" (it used to be
// dropped silently), and the engine's own even when the source is "gerdr"; switched-off ones still aren't given.
func TestScopedOverridesSource(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	cwd := t.TempDir()
	if err := os.WriteFile(filepath.Join(h, ".claude.json"), []byte(`{"mcpServers":{"own":{"command":"x"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	d := filepath.Join(h, ".claude", "skills", "mine")
	_ = os.MkdirAll(d, 0o755)
	_ = os.WriteFile(filepath.Join(d, "SKILL.md"), []byte("---\nname: mine\ndescription: d\n---\n"), 0o644)
	g := New(t.TempDir())
	for _, n := range []string{"cr", "off"} {
		if err := g.WriteSkill(n, "---\nname: "+n+"\ndescription: d\n---\n"); err != nil {
			t.Fatal(err)
		}
	}
	mcp := []MCPServer{{Name: "gh", URL: "https://x", Type: "http", Enabled: true}, {Name: "dead", Command: "y", Enabled: false}}
	parse := func(args []string) (servers map[string]any, links []string, overrides map[string]string) {
		get := func(flag string) string {
			for i, a := range args {
				if a == flag && i+1 < len(args) {
					return args[i+1]
				}
			}
			return ""
		}
		var mc struct {
			MCPServers map[string]any `json:"mcpServers"`
		}
		_ = json.Unmarshal([]byte(get("--mcp-config")), &mc)
		ents, _ := os.ReadDir(filepath.Join(get("--add-dir"), ".claude", "skills"))
		for _, e := range ents {
			links = append(links, e.Name())
		}
		var st struct {
			SkillOverrides map[string]string `json:"skillOverrides"`
		}
		_ = json.Unmarshal([]byte(get("--settings")), &st)
		return mc.MCPServers, links, st.SkillOverrides
	}
	role := g.Scoped(Only{Skills: []string{"cr", "off", "mine"}, MCP: []string{"gh", "dead", "own"}})

	if err := g.Save(Settings{MCPSource: SourceAgent, SkillSource: SourceAgent, MCP: mcp, DisabledSkills: []string{"off"}}); err != nil {
		t.Fatal(err)
	}
	servers, links, overrides := parse(role.ClaudeArgs("s1", cwd, nil))
	if servers["gh"] == nil || servers["own"] == nil || servers["dead"] != nil {
		t.Fatalf("source agent: want gh + own, not the switched-off dead: %v", servers)
	}
	if !slices.Equal(links, []string{"cr"}) || overrides["mine"] != "" {
		t.Fatalf("source agent: want gerdr's cr linked (not the switched-off one) and claude's mine kept: %v %v", links, overrides)
	}
	if o := role.CodexMCPOverrides(); o["mcp_servers.gh"] == nil || o["mcp_servers.dead"] != nil {
		t.Fatalf("codex overrides: %v", o)
	}

	if err := g.Save(Settings{MCPSource: SourceGerdr, SkillSource: SourceGerdr, MCP: mcp}); err != nil {
		t.Fatal(err)
	}
	servers, _, overrides = parse(role.ClaudeArgs("s2", cwd, nil))
	if servers["own"] == nil || overrides["mine"] == "off" {
		t.Fatalf("source gerdr: a named own server / skill should stay: %v %v", servers, overrides)
	}
	// without a role the source still rules
	if _, links, _ := parse(New(g.dir).ClaudeArgs("s3", cwd, nil)); !slices.Contains(links, "cr") {
		t.Fatalf("source gerdr, no role: gerdr's skills linked: %v", links)
	}
}

// A session's own skill folders (a Work project's skills/) are linked even for a role that names its skills: the
// session was started to work by them.
func TestClaudeAddDirExtra(t *testing.T) {
	m := New(t.TempDir()).Scoped(Only{Skills: []string{}})
	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "my-workflow"), 0o755)
	_ = os.WriteFile(filepath.Join(root, "my-workflow", "SKILL.md"), []byte("---\nname: my-workflow\ndescription: x\n---\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(root, "not-a-skill"), 0o755)
	dir, err := m.ClaudeAddDir("s9", false, root)
	if err != nil || dir == "" {
		t.Fatalf("dir %q err %v", dir, err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".claude", "skills", "my-workflow", "SKILL.md")); err != nil {
		t.Errorf("my-workflow not linked: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(dir, ".claude", "skills", "not-a-skill")); err == nil {
		t.Error("a folder without SKILL.md must not be linked")
	}
}

// A project switches names off on top of the global settings and a role's list, and only in that project.
func TestForProject(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	g := New(t.TempDir())
	g.SetProjectOff(func(p string) Only {
		if p == "default" {
			return Only{Skills: []string{"lb-cli"}, MCP: []string{"okr", "claude.ai Longbridge"}}
		}
		return Only{}
	})
	if g.ForProject("lb") != g || g.ForProject("") != g {
		t.Fatal("a project switching nothing off must change nothing")
	}
	d := g.ForProject("default")
	if d.AllowSkill("lb-cli") || !d.AllowSkill("anything-else") || d.AllowMCP("okr") || !d.AllowMCP("github") {
		t.Fatalf("default: %+v", d.off)
	}
	if d.LimitsSkills() || d.LimitsMCP() {
		t.Fatal("switching off isn't a whitelist: the source settings still decide the rest")
	}
	role := g.Scoped(Only{Skills: []string{"gerdr", "lb-cli"}}).ForProject("default")
	if !role.AllowSkill("gerdr") || role.AllowSkill("lb-cli") || role.AllowSkill("review") {
		t.Fatalf("role in default: %+v %+v", role.only, role.off)
	}
	if g.Fingerprint() == d.Fingerprint() {
		t.Fatal("switching off must change the fingerprint, so sessions pick it up")
	}
	// Claude: by name, no --strict-mcp-config (that would drop the claude.ai connectors too)
	args := strings.Join(d.ClaudeArgs("x", t.TempDir(), nil), " ")
	if !strings.Contains(args, `"deniedMcpServers":[{"serverName":"okr"},{"serverName":"claude.ai Longbridge"}]`) ||
		!strings.Contains(args, `"lb-cli":"off"`) || strings.Contains(args, "--strict-mcp-config") {
		t.Fatalf("claude args: %s", args)
	}
}

// Global → project → bot: each layer switches names off and brings MCP servers of its own; the bot's are the last word.
func TestForSessionLayers(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	g := New(t.TempDir())
	g.SetLayers(func(p string) Layer {
		if p == "default" {
			return Layer{Off: Only{Skills: []string{"lark-im"}}, MCP: []MCPServer{{Name: "okr", Command: "okr-mcp"}, {Name: "wiki", URL: "https://w/mcp", Type: "http"}}}
		}
		return Layer{}
	}, func(b string) Layer {
		if b == "default/s:jokes" {
			return Layer{Off: Only{MCP: []string{"okr"}}, MCP: []MCPServer{{Name: "jokes", Command: "jokes-mcp"}, {Name: "wiki", Command: "my-wiki"}}}
		}
		return Layer{}
	})
	if g.ForSession("lb", "") != g {
		t.Fatal("a layer giving nothing must change nothing")
	}
	p := g.ForSession("default", "")
	if p.AllowSkill("lark-im") || len(p.LayerMCP()) != 2 {
		t.Fatalf("project: off %+v mcp %+v", p.off, p.LayerMCP())
	}
	b := g.ForSession("default", "default/s:jokes")
	names := map[string]string{}
	for _, s := range b.LayerMCP() {
		names[s.Name] = s.Command
	}
	if _, ok := names["okr"]; ok || names["jokes"] != "jokes-mcp" || names["wiki"] != "my-wiki" || b.AllowSkill("lark-im") || b.AllowMCP("okr") {
		t.Fatalf("bot: off %+v mcp %+v", b.off, b.LayerMCP())
	}
	if b.Fingerprint() == p.Fingerprint() {
		t.Fatal("a bot's own servers must change the fingerprint")
	}
	// Given whatever the source: the source is "agent" here, yet claude and codex get the layer's servers
	args := strings.Join(b.ClaudeArgs("x", t.TempDir(), nil), " ")
	if !strings.Contains(args, "jokes-mcp") || strings.Contains(args, "--strict-mcp-config") {
		t.Fatalf("claude args: %s", args)
	}
	if o := b.CodexMCPOverrides(); o["mcp_servers.jokes"] == nil {
		t.Fatalf("codex: %v", o)
	}
}

// A role's list leaves the repository's own skills alone (no picker can name them); the project can still drop one.
func TestRepoSkillsOutsideRoleList(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	cwd := t.TempDir()
	for _, sk := range []struct{ root, name string }{{h, "global"}, {cwd, "deploy-check"}, {cwd, "old-check"}} {
		d := filepath.Join(sk.root, ".claude", "skills", sk.name)
		_ = os.MkdirAll(d, 0o755)
		_ = os.WriteFile(filepath.Join(d, "SKILL.md"), []byte("---\nname: "+sk.name+"\ndescription: d\n---\n"), 0o644)
	}
	g := New(t.TempDir())
	g.SetProjectOff(func(string) Only { return Only{Skills: []string{"old-check"}} })
	m := g.Scoped(Only{Skills: []string{"gerdr"}}).ForProject("p")
	var st struct {
		SkillOverrides map[string]string `json:"skillOverrides"`
	}
	args := m.ClaudeArgs("s", cwd, nil)
	for i, a := range args {
		if a == "--settings" {
			_ = json.Unmarshal([]byte(args[i+1]), &st)
		}
	}
	if st.SkillOverrides["global"] != "off" || st.SkillOverrides["deploy-check"] != "" || st.SkillOverrides["old-check"] != "off" {
		t.Fatalf("skillOverrides: %v", st.SkillOverrides)
	}
	var names []string
	for _, s := range m.FilterSkills(ClaudeSkills(cwd)) {
		names = append(names, s.Name)
	}
	if !slices.Equal(names, []string{"deploy-check"}) {
		t.Fatalf("FilterSkills (native): %v", names)
	}
}

// Skills synced from the claude.ai account are listed under the name Claude Code gives them, so a project can switch
// them off; the same skill in two accounts' folders is listed once.
func TestClaudeSyncedSkills(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	for _, acct := range []string{"a_1", "b_2"} {
		d := filepath.Join(h, ".claude", "skills", "synced", acct, "docx")
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(d, "SKILL.md"), []byte("---\nname: docx\ndescription: Word\n---\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var got []string
	for _, s := range ClaudeSkills("") {
		got = append(got, s.Name+"|"+s.Origin)
	}
	if len(got) != 1 || got[0] != "anthropic-skills:docx|"+OriginClaudeAI {
		t.Fatalf("got %v", got)
	}
}

// A built-in skill's description is all an agent sees when deciding whether to open it, and every agent cuts it:
// the Agent Skills format caps it at 1024 characters, Claude Code's skill list at about 1536, the native agent
// where Claude Code does. The gerdr skill once grew to 2809 and agents never learnt it covers web pages, because
// that part came last; it was split by topic (splitInto). Over the limit, split again or move detail into the body.
func TestBuiltinSkillDescriptionLength(t *testing.T) {
	const max = 1024
	ents, err := builtinFS.ReadDir("builtin")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		b, err := builtinFS.ReadFile("builtin/" + e.Name() + "/SKILL.md")
		if err != nil {
			t.Fatal(err)
		}
		_, d := frontmatter(string(b))
		if d == "" {
			t.Errorf("%s: no description", e.Name())
		}
		if n := len([]rune(d)); n > max {
			t.Errorf("%s: description is %d characters, over %d", e.Name(), n, max)
		}
	}
}

// "gerdr" in a list written before the split covers its parts: a role naming it keeps the browser part, switching it
// off keeps all of it off.
func TestSplitSkillNames(t *testing.T) {
	if got := withSplit(nil); got != nil {
		t.Fatalf("nil must stay nil (no limit): %v", got)
	}
	in := []string{"gerdr", "pdf", "gerdr-setup"}
	got := withSplit(in)
	want := []string{"gerdr", "pdf", "gerdr-setup", "gerdr-browser", "gerdr-events", "gerdr-image", "gerdr-secrets", "gerdr-sync"}
	if !slices.Equal(got, want) {
		t.Fatalf("%v, want %v", got, want)
	}
	if !slices.Equal(in, []string{"gerdr", "pdf", "gerdr-setup"}) {
		t.Fatalf("input changed: %v", in)
	}
	m := New(t.TempDir())
	if r := m.Scoped(Only{Skills: []string{"gerdr"}}); !r.AllowSkill("gerdr-browser") || r.AllowSkill("gerdr-ui") {
		t.Fatal("a role naming gerdr should get gerdr-browser and nothing it didn't name")
	}
	if err := m.Save(Settings{SkillSource: SourceAgent, MCPSource: SourceAgent, DisabledSkills: []string{"gerdr"}}); err != nil {
		t.Fatal(err)
	}
	if d := m.Settings().DisabledSkills; !slices.Contains(d, "gerdr-events") {
		t.Fatalf("switching gerdr off should switch its parts off: %v", d)
	}
	for _, p := range splitInto["gerdr"] {
		if _, err := builtinFS.ReadFile("builtin/" + p + "/SKILL.md"); err != nil {
			t.Errorf("split part %s isn't a built-in skill", p)
		}
	}
}

// An enabled add-on's skills come with the built-in ones, whatever the skill source; a built-in name stays gerdr's,
// and switching one off in Settings works as for a built-in skill.
func TestAddonSkillsComeWithBuiltin(t *testing.T) {
	m := New(t.TempDir())
	addon := t.TempDir()
	for _, name := range []string{"voice-calls", "gerdr"} {
		_ = os.MkdirAll(filepath.Join(addon, name), 0o755)
		_ = os.WriteFile(filepath.Join(addon, name, "SKILL.md"), []byte("---\nname: "+name+"\ndescription: from the add-on\n---\n"), 0o644)
	}
	m.SetAddonSkills(func() []Skill { return ScanSkills(addon, OriginAddon+"live-voice") })
	find := func() *Skill {
		for _, sk := range m.Builtin() {
			if sk.Name == "voice-calls" {
				return &sk
			}
		}
		return nil
	}
	sk := find()
	if sk == nil || sk.Origin != "addon:live-voice" || !sk.Enabled {
		t.Fatalf("add-on skill: %+v", sk)
	}
	for _, sk := range m.Builtin() {
		if sk.Name == "gerdr" && sk.Origin != "builtin" {
			t.Fatalf("an add-on took over a built-in name: %+v", sk)
		}
	}
	if err := m.Save(Settings{SkillSource: SourceAgent, MCPSource: SourceAgent, DisabledSkills: []string{"voice-calls"}}); err != nil {
		t.Fatal(err)
	}
	if sk := find(); sk == nil || sk.Enabled {
		t.Fatalf("switched off: %+v", sk)
	}
}
