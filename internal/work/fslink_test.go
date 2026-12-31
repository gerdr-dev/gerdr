package work

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const linkFn = `
export const link = ({ path, to }, ctx) => ctx.fs.link(path, to)
export const list = (_, ctx) => ctx.fs.list('user/notes').map((f) => f.path).sort().join(' ')
export const stat = (p, ctx) => ctx.fs.stat(p)?.real ?? ''
export const read = (p, ctx) => ctx.fs.read(p)
export const write = ({ path, text }, ctx) => { ctx.fs.write(path, text) }
export const move = ({ from, to }, ctx) => ctx.fs.move(from, to)
`

func TestLink(t *testing.T) {
	r, dir := newProject(t, map[string]string{"t.ts": linkFn})
	home := filepath.Join(t.TempDir(), "Gerdr", "my")
	r.Folder = func(string) string { return home }
	var got []string
	r.Changed = func(_, p string) { got = append(got, p) }
	put := func(p, s string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	put(filepath.Join(dir, "user", "notes", "n1.md"), "one")
	put(filepath.Join(dir, "user", "notes", ".images", "a.png"), "png")
	to := filepath.Join(home, "content", "pages")
	in := func(p, to string) map[string]any { return map[string]any{"path": p, "to": to} }
	refuse := func(p, to, want string) {
		t.Helper()
		if _, _, err := run(t, r, "t.link", in(p, to)); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("link %s → %s: %v, want %q", p, to, err, want)
		}
	}
	refuse("user/notes", filepath.Join(filepath.Dir(home), "other", "x"), "project's folder")
	refuse("user/notes", home, "project's folder")
	refuse("user/data/x", to, "right under user/")
	put(filepath.Join(to, "theirs.md"), "x")
	refuse("user/notes", to, "already has files")
	if err := os.Remove(filepath.Join(to, "theirs.md")); err != nil {
		t.Fatal(err)
	}

	mustRun(t, r, "t.link", in("user/notes", to))
	if b, _ := os.ReadFile(filepath.Join(to, ".images", "a.png")); string(b) != "png" {
		t.Fatal("the files didn't move, hidden ones included")
	}
	mustRun(t, r, "t.write", map[string]any{"path": "user/notes/n2.md", "text": "two"})
	mustRun(t, r, "t.move", map[string]any{"from": "user/notes/n2.md", "to": "user/notes/sub/n3.md"})
	if v, _ := mustRun(t, r, "t.list", nil); v != "user/notes/n1.md user/notes/sub user/notes/sub/n3.md" {
		t.Fatalf("list: %v", v)
	}
	if v, _ := mustRun(t, r, "t.read", "user/notes/n1.md"); v != "one" {
		t.Fatalf("read: %v", v)
	}
	if v, _ := mustRun(t, r, "t.stat", "user/notes/n1.md"); v != filepath.Join(to, "n1.md") {
		t.Fatalf("real: %v", v)
	}
	if s := strings.Join(got, " "); s != "user/notes user/notes/n2.md user/notes/n2.md user/notes/sub/n3.md" {
		t.Fatalf("changed: %s", s)
	}

	// Both ways between what the panel calls a file and where it is
	if p, ok := r.PanelPath("default", filepath.Join(to, "sub", "n3.md")); !ok || p != "user/notes/sub/n3.md" {
		t.Fatal(p, ok)
	}
	if p, ok := r.PanelPath("default", filepath.Join(home, "content", "n5", "a.md")); ok {
		t.Fatal("not a file of the panel's:", p)
	}
	if p, _ := r.RealPath("default", "user/notes/n1.md"); p != filepath.Join(to, "n1.md") {
		t.Fatal(p)
	}
	if p, _ := r.RealPath("default", "user/notes2/n1.md"); p != filepath.Join(dir, "user", "notes2", "n1.md") {
		t.Fatal(p)
	}

	// Moved in Finder: nothing is made in its place, and linking again finds it
	moved := filepath.Join(home, "elsewhere")
	if err := os.Rename(to, moved); err != nil {
		t.Fatal(err)
	}
	if v, _ := mustRun(t, r, "t.list", nil); v != "" {
		t.Fatalf("list: %v", v)
	}
	if _, _, err := run(t, r, "t.write", map[string]any{"path": "user/notes/n9.md", "text": "x"}); err == nil {
		t.Fatal("wrote through a dangling link")
	}
	mustRun(t, r, "t.link", in("user/notes", moved))
	if v, _ := mustRun(t, r, "t.read", "user/notes/n1.md"); v != "one" {
		t.Fatalf("read: %v", v)
	}

	// A link made by hand to anywhere else stays closed
	out := t.TempDir()
	put(filepath.Join(out, "secret"), "s")
	if err := os.Symlink(out, filepath.Join(dir, "user", "out")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := run(t, r, "t.read", "user/out/secret"); err == nil {
		t.Fatal("read outside")
	}
	if l := r.Links("default"); len(l) != 1 {
		t.Fatal(l)
	}
}
