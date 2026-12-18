package work

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A rename that older Gerdr wrote into an installed panel's ui/ui.json moves to user/ui.json, so an update that also
// changes ui/ui.json neither stashes it nor loses it; a new rename goes straight to user/.
func TestUIPrefs(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	git := func(dir string, args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=a"}, args...)...).CombinedOutput(); err != nil {
			t.Fatal(string(out))
		}
	}
	src := filepath.Join(t.TempDir(), "board")
	os.MkdirAll(filepath.Join(src, "ui"), 0o755)
	os.WriteFile(filepath.Join(src, "ui", "ui.json"), []byte("{\n  \"title\": \"Board\",\n  \"icon\": \"orbit\",\n  \"chat\": false\n}\n"), 0o644)
	os.WriteFile(filepath.Join(src, "ui", "package.json"), []byte(`{"dependencies":{}}`), 0o644)
	git(src, "init", "-q")
	git(src, "add", ".")
	git(src, "commit", "-qm", "x")

	r := New(t.TempDir(), nil)
	key, err := r.Install(context.Background(), "p", "file://"+src, "")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := r.Dir(key)
	// What older Gerdr did: the rename and icon written into the shared file
	os.WriteFile(filepath.Join(dir, "ui", "ui.json"), []byte("{\n  \"title\": \"团队\",\n  \"icon\": \"users\",\n  \"chat\": false\n}\n"), 0o644)
	// Upstream changes the same file
	os.WriteFile(filepath.Join(src, "ui", "ui.json"), []byte("{\n  \"title\": \"Board\",\n  \"icon\": \"orbit\"\n}\n"), 0o644)
	git(src, "commit", "-qam", "y")
	if _, _, err := r.Update(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	cfg, err := r.UIConfig(key)
	if err != nil {
		t.Fatal(err)
	}
	if cfg["title"] != "团队" || cfg["icon"] != "users" || cfg["chat"] != nil {
		t.Errorf("after update: %v", cfg)
	}
	uiChanged := func() bool {
		out, _ := exec.Command("git", "-C", dir, "status", "--porcelain", "ui/ui.json").Output()
		return len(out) > 0
	}
	if uiChanged() {
		t.Error("ui/ui.json still changed after lifting the rename out")
	}

	if err := r.SetUIPrefs(key, map[string]string{"title": "Mine", "color": ""}); err != nil {
		t.Fatal(err)
	}
	cfg, _ = r.UIConfig(key)
	if cfg["title"] != "Mine" || cfg["icon"] != "users" || cfg["color"] != "" {
		t.Errorf("after rename: %v", cfg)
	}
	if uiChanged() {
		t.Error("a rename changed the panel's own files")
	}

	// Anything else changed in ui/ui.json is someone working on the panel: left alone
	own := []byte("{\n  \"title\": \"New\",\n  \"favicon\": \"x.png\"\n}\n")
	os.WriteFile(filepath.Join(dir, "ui", "ui.json"), own, 0o644)
	liftUIPrefs(dir)
	if b, _ := os.ReadFile(filepath.Join(dir, "ui", "ui.json")); string(b) != string(own) {
		t.Error("an author's ui.json edit was taken back")
	}
}

// A panel's parts are its files: pages in ui/src/pages/part/ and the person's own in user/ui/parts/, each shown by the
// comment heading it. A path ui.json still lists keeps its entry (an older panel); a comment after the first export
// is about something in the file, not the part.
func TestFileParts(t *testing.T) {
	dir := t.TempDir()
	write := func(rel, s string) {
		t.Helper()
		p := filepath.Join(dir, rel)
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("ui/src/pages/part/log.tsx", "import x from \"y\";\n/**\n * Where messages went\n * @title 去向\n * @en Log — where messages went\n * @icon route\n * @order 1\n */\nexport default function Log() {}\n")
	write("ui/src/pages/part/home.tsx", "/**\n * @page\n * @order 2\n */\nexport { default } from \"../index\";\n")
	write("ui/src/pages/part/plain.tsx", "export default function P() {}\n/** not about the part */\n")
	write("ui/src/pages/part/[id].tsx", "export default function X() {}\n")
	write("ui/src/pages/part/old.tsx", "/** from the file */\nexport default function O() {}\n")
	write("user/ui/parts/状态统计.tsx", "/** 页数和最近改过的页面 */\nexport default function S() {}\n")
	write("user/ui/parts/note.md", "x")

	byPath := map[string]map[string]any{}
	for _, p := range fileParts(dir) {
		byPath[p["path"].(string)] = p
	}
	if len(byPath) != 5 {
		t.Fatalf("parts: %v", byPath)
	}
	log := byPath["/part/log"]
	if log["title"] != "去向" || log["description"] != "Where messages went" || log["icon"] != "route" ||
		log["titles"].(map[string]any)["en"] != "Log" || log["descriptions"].(map[string]any)["en"] != "where messages went" {
		t.Errorf("log: %v", log)
	}
	if h := byPath["/part/home"]; h["page"] != true || h["title"] != "home" || h["description"] != nil {
		t.Errorf("home: %v", h)
	}
	if p := byPath["/part/plain"]; p["description"] != nil {
		t.Errorf("plain: %v", p)
	}
	// @order first, then by name; the person's own after the panel's
	var paths []string
	for _, p := range fileParts(dir) {
		paths = append(paths, p["path"].(string))
		if _, ok := p["order"]; ok {
			t.Errorf("order left in: %v", p)
		}
	}
	if want := "/part/log /part/home /part/old /part/plain /_user/parts/状态统计.tsx"; strings.Join(paths, " ") != want {
		t.Errorf("order: %v, want %s", paths, want)
	}
	if u := byPath["/_user/parts/状态统计.tsx"]; u["title"] != "状态统计" || u["description"] != "页数和最近改过的页面" {
		t.Errorf("user part: %v", u)
	}
}
