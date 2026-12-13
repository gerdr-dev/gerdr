package memstore

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/repomem"
)

func roots(t *testing.T) (Roots, string) {
	base := t.TempDir()
	r := DefaultRoots(base)
	os.MkdirAll(r.Global, 0o755)
	return r, base
}

func TestAllowed(t *testing.T) {
	r, _ := roots(t)
	outside := t.TempDir()
	os.Symlink(outside, filepath.Join(r.Global, "escape"))
	for p, ok := range map[string]bool{
		filepath.Join(r.Global, "a.md"):                   true,
		filepath.Join(r.Global, "sub", "a.md"):            false,
		filepath.Join(r.Repos, "gerdr-1234.md"):           true,
		filepath.Join(r.Repos, "x", "a.md"):               false,
		filepath.Join(r.Projects, "lb", "memory", "a.md"): true,
		filepath.Join(r.Global, "a.txt"):                  false,
		filepath.Join(r.Global, "..", "..", "x.md"):       false,
		filepath.Join(r.Global, "escape", "x.md"):         false, // a symlink out
		"relative/a.md": false,
	} {
		_, err := Allowed(r, p)
		if (err == nil) != ok {
			t.Errorf("Allowed(%s) = %v, want ok=%v", p, err, ok)
		}
	}
}

func TestListAndDelete(t *testing.T) {
	r, base := roots(t)
	g := r.Global
	os.WriteFile(filepath.Join(g, "lang.md"), []byte("---\nname: lang\ndescription: reply in Chinese\ntype: user\n---\nbody"), 0o644)
	os.WriteFile(filepath.Join(g, "old.md"), []byte("x"), 0o644)
	os.WriteFile(filepath.Join(g, Index), []byte("- [Lang](lang.md) — zh\n- [Old](old.md) — stale\n"), 0o644)
	if _, _, err := repomem.Add(base, "/src/app", "ships straight to main"); err != nil {
		t.Fatal(err)
	}
	ss := ListAll(r, map[string]string{"default": "default"})
	if len(ss) != 3 || ss[0].Agent != "global" || len(ss[0].Entries) != 2 || ss[1].Agent != "project" || ss[2].Agent != "repo" {
		t.Fatalf("stores: %+v", ss)
	}
	if rp := ss[2]; rp.Label != "/src/app" || len(rp.Entries) != 1 || rp.Entries[0].Name != "ships straight to main" || rp.File == "" {
		t.Fatalf("repo store: %+v", rp)
	}
	if err := Delete(r, filepath.Join(g, "old.md")); err != nil {
		t.Fatal(err)
	}
	idx, _ := os.ReadFile(filepath.Join(g, Index))
	if strings.Contains(string(idx), "old.md") || !strings.Contains(string(idx), "lang.md") {
		t.Fatalf("index after delete: %q", idx)
	}
	if err := Delete(r, filepath.Join(g, Index)); err == nil {
		t.Fatal("deleting the index should be refused")
	}
}
