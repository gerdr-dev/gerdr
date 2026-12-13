package ext

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestSkillLinks(t *testing.T) {
	for _, u := range []string{
		"https://github.com/org/repo/tree/main/skills/music/",
		"https://github.com/org/repo/blob/main/skills/music/SKILL.md?plain=1#song",
		"https://raw.githubusercontent.com/org/repo/refs/heads/main/skills/music/SKILL.md",
		"https://raw.githubusercontent.com/org/repo/main/skills/music/SKILL.md",
	} {
		s, err := parseSkillSource(u)
		if err != nil || s.folder != "skills/music" || s.url != "https://codeload.github.com/org/repo/zip/main" {
			t.Errorf("%s: %+v %v", u, s, err)
		}
	}
	for _, u := range []string{"http://example.org/SKILL.md", "https://user:pass@example.org/SKILL.md", "https://example.org:8080/SKILL.md", "file:///tmp/SKILL.md", "https://github.com/a/b/issues/5", "https://github.com/a/b/tree/main/%2e%2e/foo", "https://skills.sh/org/repo", "https://example.org/index.html"} {
		if _, e := parseSkillSource(u); e == nil {
			t.Error(u)
		}
	}
	for _, addr := range []string{"127.0.0.1:443", "[::1]:443", "[::ffff:192.168.0.1]:443", "169.254.169.254:443", "10.0.0.1:443", "100.64.0.1:443", "[fd00::1]:443"} {
		if publicSkillAddress("tcp", addr, nil) == nil {
			t.Error(addr)
		}
	}
}

const skillTestMD = "---\nname: music\ndescription: >\n  Compose a tune\n  for the scene\n---\n\nRead references/notes.md"

func skillZip(t *testing.T, extra string) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	const dir = "repo-main/skills/music/"
	files := map[string]string{dir + "SKILL.md": skillTestMD, dir + "references/notes.md": "notes", "repo-main/skills/other/SKILL.md": skillTestMD, "repo-main/mcp.json": "{}"}
	if extra != "" {
		files[dir+extra] = "bad"
	}
	for name, content := range files {
		h := &zip.FileHeader{Name: name}
		if extra == "link" && name == dir+extra {
			h.SetMode(os.ModeSymlink | 0777)
		}
		w, err := z.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return &buf
}

func TestImportSingleSkill(t *testing.T) {
	m := New(t.TempDir())
	s, err := parseSkillSource("https://skills.sh/org/repo/music")
	if err != nil || s.slug != "music" || s.url != "https://codeload.github.com/org/repo/zip/HEAD" {
		t.Fatal(s, err)
	}
	p, err := m.importSkill(s, skillZip(t, ""), "")
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != "music" || p.Description != "Compose a tune for the scene" || !slices.Equal(p.Skills, []string{"music"}) || len(p.MCP) != 0 {
		t.Fatalf("%+v", p)
	}
	if b, e := os.ReadFile(filepath.Join(p.Dir, "skills/music/references/notes.md")); e != nil || string(b) != "notes" {
		t.Fatal(string(b), e)
	}
	if content, e := m.PluginFile("default", p.Name, "skill", "music", nil); e != nil || content != skillTestMD {
		t.Fatal(e, content)
	}
	if _, err := os.Stat(m.SkillsDir()); !os.IsNotExist(err) {
		t.Fatal("global skill directory changed")
	}
	if m.ResolvePluginTag(nil, "default", "", "") != "" || m.ResolvePluginTag(nil, "default", "", "music") != "music" {
		t.Fatal("selection not opt-in")
	}
	if _, err = m.importSkill(s, skillZip(t, ""), ""); err == nil {
		t.Fatal("duplicate import")
	}
}

func TestImportSkillRejectsInvalidBundles(t *testing.T) {
	m := New(t.TempDir())
	for _, extra := range []string{"link", "../escape", "nested/SKILL.md", "..\\escape"} {
		if _, err := m.importSkill(skillSource{github: true, folder: "skills/music"}, skillZip(t, extra), ""); err == nil {
			t.Error(extra)
		}
	}
	for _, body := range []string{"not a skill", "---\nname: ../bad\ndescription: test\n---", "---\nname: music\n---", skillTestMD + strings.Repeat("x", maxSkillFile)} {
		if _, err := m.importSkill(skillSource{}, strings.NewReader(body), ""); err == nil {
			t.Error("accepted invalid skill")
		}
	}
	if len(m.Plugins("default")) != 0 {
		t.Fatal("partial plugin left after failure")
	}
}

func TestImportSkillDoesNotInheritDefaults(t *testing.T) {
	dir := t.TempDir()
	m := New(dir)
	cfg := `{"agentPluginDefaults":{"project:first":["music"]}}`
	if e := os.WriteFile(filepath.Join(dir, "config.json"), []byte(cfg), 0600); e != nil {
		t.Fatal(e)
	}
	s, err := parseSkillSource("https://example.org/music/SKILL.md")
	if err != nil || s.github {
		t.Fatal(s, err)
	}
	if _, err = m.importSkill(s, strings.NewReader(skillTestMD), ""); err == nil {
		t.Fatal("inherited stale default")
	}
	p, err := m.importSkill(s, strings.NewReader(skillTestMD), "music-test")
	if err != nil || p.Name != "music-test" || !slices.Equal(p.Skills, []string{"music"}) {
		t.Fatal(p, err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "config.json")); err != nil || string(b) != cfg {
		t.Fatal("defaults changed")
	}
}
