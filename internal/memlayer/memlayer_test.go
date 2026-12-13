package memlayer

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAdd(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "memory")
	p, added, err := Add(dir, "用中文回复", "")
	if err != nil || !added {
		t.Fatal(p, added, err)
	}
	b, _ := os.ReadFile(p)
	if !strings.Contains(string(b), "description: 用中文回复\ntype: feedback\n") {
		t.Fatalf("entry:\n%s", b)
	}
	// The same fact again: not added
	if p2, added, _ := Add(dir, " 用中文回复 ", ""); added || p2 != p {
		t.Fatal("added twice")
	}
	// Another one whose name would clash
	p3, added, _ := Add(dir, "用中文回复!", "user")
	if !added || p3 == p {
		t.Fatal("clash", p3)
	}
	idx, _ := os.ReadFile(filepath.Join(dir, Index))
	if n := strings.Count(string(idx), "\n"); n != 2 {
		t.Fatalf("index:\n%s", idx)
	}
	if _, _, err := Add(dir, "x", "bogus"); err == nil {
		t.Fatal("bad type accepted")
	}
}

func TestImport(t *testing.T) {
	base := t.TempDir()
	src, dst := filepath.Join(base, "old"), filepath.Join(base, "memory")
	os.MkdirAll(src, 0o755)
	os.MkdirAll(dst, 0o755)
	os.WriteFile(filepath.Join(src, "lang.md"), []byte("---\nname: lang\ndescription: zh\n---\nx"), 0o644)
	os.WriteFile(filepath.Join(src, "same.md"), []byte("same"), 0o644)
	os.WriteFile(filepath.Join(src, Index), []byte("- [Lang](lang.md) — zh\n- [Same](same.md) — s\n"), 0o644)
	os.WriteFile(filepath.Join(dst, "same.md"), []byte("same"), 0o644)
	os.WriteFile(filepath.Join(dst, "lang.md"), []byte("other"), 0o644)
	os.WriteFile(filepath.Join(dst, Index), []byte("- [Same](same.md) — s"), 0o644)
	if err := Import(src, dst); err != nil {
		t.Fatal(err)
	}
	idx, _ := os.ReadFile(filepath.Join(dst, Index))
	if string(idx) != "- [Same](same.md) — s\n- [Lang](lang-2.md) — zh\n" {
		t.Fatalf("index %q", idx)
	}
	if _, err := os.Stat(src + ".migrated"); err != nil {
		t.Fatal("src not renamed")
	}
	if err := Import(src, dst); err != nil {
		t.Fatal("second run", err)
	}
}

func TestListRemove(t *testing.T) {
	dir := t.TempDir()
	p, _, _ := Add(dir, "a fact", "")
	Add(dir, "another", "")
	l := List(dir)
	if len(l) != 2 || l[0].Text != "a fact" || l[0].File != filepath.Base(p) {
		t.Fatalf("%+v", l)
	}
	if err := Remove(dir, l[0].File); err != nil {
		t.Fatal(err)
	}
	if l := List(dir); len(l) != 1 || l[0].Text != "another" {
		t.Fatalf("%+v", l)
	}
	if Remove(dir, "../x.md") == nil || Remove(dir, Index) == nil {
		t.Fatal("bad names accepted")
	}
}
