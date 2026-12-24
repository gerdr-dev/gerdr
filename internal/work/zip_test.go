package work

import (
	"archive/zip"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func makeZip(t *testing.T, name string, files map[string]string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for n, s := range files {
		w, err := z.Create(n)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(s))
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	f.Close()
	return p
}

func read(dir, rel string) string {
	b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(rel)))
	if err != nil {
		return "-"
	}
	return string(b)
}

func TestZipPanel(t *testing.T) {
	r := New(t.TempDir(), nil)
	// As GitHub / Finder make it: one folder, with things that aren't the panel
	v1 := makeZip(t, "board.v1.zip", map[string]string{
		"board-main/ui/package.json":      `{"name":"board"}`,
		"board-main/ui/ui.json":           `{"title":"Board"}`,
		"board-main/local/a.ts":           "a1",
		"board-main/local/b.ts":           "b1",
		"board-main/local/c.ts":           "c1",
		"board-main/local/old/gone.ts":    "gone",
		"board-main/user/data/tasks.json": "someone's",
		"board-main/ui/src/screen.tsx":    "someone's",
		"board-main/.git/config":          "x",
		"__MACOSX/board-main/._ui":        "x",
	})
	key, err := r.InstallZip("p", v1, "", "0.2.1")
	if err != nil || key != "p/board-v1" {
		t.Fatal(key, err)
	}
	dir, _ := r.Dir(key)
	if read(dir, "local/a.ts") != "a1" || read(dir, "local/ctx.d.ts") == "-" {
		t.Error("the panel or Gerdr's own files are missing")
	}
	if read(dir, "user/data/tasks.json") != "-" || read(dir, ".git/config") != "-" || read(dir, "ui/src/screen.tsx") == "someone's" {
		t.Error("someone's own files were installed")
	}
	if s, _ := r.Source(key); s.Zip != "board.v1.zip" || s.Git {
		t.Errorf("source %+v", s)
	}

	put := func(rel, s string) {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	put("user/data/tasks.json", "mine")
	put("local/mine.ts", "mine")
	put("local/b.ts", "b mine")
	v2files := map[string]string{
		"ui/package.json": `{"name":"board"}`,
		"ui/ui.json":      `{"title":"Board"}`,
		"local/a.ts":      "a2",
		"local/b.ts":      "b1", // unchanged: the person's edit stays
		"local/c.ts":      "c2",
		"local/new.ts":    "new",
		"AGENTS.md":       "theirs", // was Gerdr's own until now
	}
	res, err := r.UpdateZip(key, makeZip(t, "v2.zip", v2files), "0.2.1", false)
	if err != nil {
		t.Fatal(err)
	}
	for rel, want := range map[string]string{"local/a.ts": "a2", "local/b.ts": "b mine", "local/c.ts": "c2", "local/new.ts": "new",
		"local/old/gone.ts": "-", "local/mine.ts": "mine", "user/data/tasks.json": "mine", "AGENTS.md": "theirs"} {
		if got := read(dir, rel); got != want {
			t.Errorf("%s: %q, want %q", rel, got, want)
		}
	}
	if !slices.Equal(res.Removed, []string{"local/old/gone.ts"}) || !slices.Equal(res.Kept, []string{"local/b.ts"}) || read(res.Backup, "local/a.ts") != "a1" {
		t.Errorf("%+v", res)
	}
	if _, err := os.Stat(filepath.Join(dir, "local", "old")); err == nil {
		t.Error("an empty folder stayed")
	}

	// Gerdr upgraded a file of its own that the zip carries a copy of: the older copy doesn't come back
	put("CLAUDE.md", "by a newer Gerdr")
	marks := map[string]string{}
	json.Unmarshal([]byte(read(dir, ".builtin.json")), &marks)
	marks["CLAUDE.md"] = hash([]byte("by a newer Gerdr"))
	b, _ := json.Marshal(marks)
	put(".builtin.json", string(b))
	z := readZipOf(dir)
	z.Files["CLAUDE.md"] = hash([]byte("older"))
	writeZipOf(dir, z)
	v2files["CLAUDE.md"] = "older"
	if res, err := r.UpdateZip(key, makeZip(t, "v2.zip", v2files), "0.2.1", false); err != nil || len(res.Written) != 0 {
		t.Errorf("%+v %v", res, err)
	}
	delete(v2files, "CLAUDE.md")

	// Both sides changed b: nothing is applied, unless forced
	v2files["local/a.ts"], v2files["local/b.ts"] = "a3", "b3"
	v3 := makeZip(t, "v3.zip", v2files)
	if _, err := r.UpdateZip(key, v3, "0.2.1", false); err == nil || !strings.Contains(err.Error(), "local/b.ts") || strings.Contains(err.Error(), "local/a.ts") {
		t.Fatal(err)
	}
	if read(dir, "local/a.ts") != "a2" {
		t.Error("half applied")
	}
	res, err = r.UpdateZip(key, v3, "0.2.1", true)
	if err != nil || read(dir, "local/b.ts") != "b3" || read(dir, "local/a.ts") != "a3" || read(res.Backup, "local/b.ts") != "b mine" {
		t.Fatal(res, err)
	}
	if res, err = r.UpdateZip(key, v3, "0.2.1", false); err != nil || len(res.Written)+len(res.Removed) != 0 || res.Backup != "" {
		t.Errorf("the same zip again: %+v %v", res, err)
	}

	// Another panel's zip, one that needs a newer Gerdr
	v2files["ui/ui.json"] = `{"title":"Other"}`
	if _, err := r.UpdateZip(key, makeZip(t, "o.zip", v2files), "0.2.1", false); err == nil {
		t.Error("another panel's zip was taken")
	}
	v2files["ui/ui.json"] = `{"title":"Board","minGerdr":"0.3.0"}`
	if _, err := r.UpdateZip(key, makeZip(t, "n.zip", v2files), "0.2.1", false); err == nil {
		t.Error("a zip for a newer Gerdr was taken")
	}
	if read(dir, "ui/ui.json") != `{"title":"Board"}` {
		t.Error("a refused update changed ui.json")
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(dir), ".adding-*")); len(left) > 0 {
		t.Error("left behind", left)
	}
}

// Zipping the folder of an installed panel: Gerdr's own untouched files in it aren't the panel's.
func TestZipOfInstalledPanel(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, _ := r.NewPanel("p", "a")
	dir, _ := r.Dir(key)
	files := map[string]string{"local/x.ts": "x"}
	filepath.WalkDir(dir, func(p string, d os.DirEntry, _ error) error {
		if !d.IsDir() {
			rel, _ := filepath.Rel(dir, p)
			files[filepath.ToSlash(rel)] = read(dir, filepath.ToSlash(rel))
		}
		return nil
	})
	key, err := r.InstallZip("p", makeZip(t, "b.zip", files), "", "")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ = r.Dir(key)
	if z := readZipOf(dir); len(z.Files) != 1 || read(dir, "ui/package.json") == "-" || read(dir, "AGENTS.md") == "-" {
		t.Errorf("%v", z.Files)
	}
}

func TestZipRefused(t *testing.T) {
	r := New(t.TempDir(), nil)
	for name, files := range map[string]map[string]string{
		"no panel":       {"a.txt": "x"},
		"two":            {"a/ui/package.json": "{}", "b/ui/package.json": "{}"},
		"climbs":         {"ui/package.json": "{}", "../x": "x"},
		"climbs in user": {"ui/package.json": "{}", "user/../../x": "x"},
	} {
		if key, err := r.InstallZip("p", makeZip(t, "x.zip", files), "", ""); err == nil {
			t.Errorf("%s: installed as %s", name, key)
		}
	}
	if l := r.Panels("p"); len(l) != 0 {
		t.Error("left behind", l)
	}
}
