package webui

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func w(t *testing.T, dir, rel, s string) {
	p := filepath.Join(dir, rel)
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

func r(t *testing.T, dir, rel string) string {
	b, _ := os.ReadFile(filepath.Join(dir, rel))
	return string(b)
}

// 三方合并：人改的保留、gerdr 改的合进来、两边改同一处 → 冲突时不合（照旧用现在的），merge 才摆出冲突。
func TestGitMerge(t *testing.T) {
	if !hasGit() {
		t.Skip("no git")
	}
	src, dst := t.TempDir(), t.TempDir()
	w(t, src, "package.json", "{}")
	w(t, src, "src/a.tsx", "line1\nline2\nline3\n")
	w(t, src, "src/b.tsx", "b1\n")
	w(t, src, "node_modules/x.js", "skip")
	if res, err := SyncFrom(src, dst); err != nil || res.Status != "installed" {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := os.Stat(filepath.Join(dst, "node_modules")); err == nil {
		t.Fatal("node_modules copied")
	}
	// 人改 a 的第一行（不提交），gerdr 改 a 的第三行、改 b
	w(t, dst, "src/a.tsx", "LOCAL\nline2\nline3\n")
	w(t, src, "src/a.tsx", "line1\nline2\nUPSTREAM\n")
	w(t, src, "src/b.tsx", "b2\n")
	res, err := SyncFrom(src, dst)
	if err != nil || res.Status != "merged" {
		t.Fatalf("%+v %v", res, err)
	}
	if got := r(t, dst, "src/a.tsx"); got != "LOCAL\nline2\nUPSTREAM\n" {
		t.Fatalf("a: %q", got)
	}
	if r(t, dst, "src/b.tsx") != "b2\n" {
		t.Fatal("b not updated")
	}
	// 同一版再来一次：什么都不做
	if res, _ := SyncFrom(src, dst); res.Status != "up_to_date" {
		t.Fatalf("%+v", res)
	}
	// 两边都改 b：冲突，不合，目录照旧
	w(t, dst, "src/b.tsx", "mine\n")
	w(t, src, "src/b.tsx", "theirs\n")
	res, err = SyncFrom(src, dst)
	if err != nil || res.Status != "conflict" || r(t, dst, "src/b.tsx") != "mine\n" {
		t.Fatalf("%+v %v %q", res, err, r(t, dst, "src/b.tsx"))
	}
	if st := Status(dst); !st.Pending || st.Merging || len(st.PendingConflicts) != 1 || st.PendingConflicts[0] != "src/b.tsx" {
		t.Fatalf("%+v", st)
	}
	// merge：冲突摆出来
	res, err = Merge(dst)
	if err != nil || res.Status != "conflict" || !strings.Contains(r(t, dst, "src/b.tsx"), "<<<<<<<") {
		t.Fatalf("%+v %v", res, err)
	}
	if st := Status(dst); !st.Merging || len(st.Conflicts) != 1 {
		t.Fatalf("%+v", st)
	}
}

// A sync cut off after the snapshot landed on upstream but before the merge: the next sync of the same version has to
// merge it, not report up_to_date because upstream already carries that version (happened: the live UI kept old code).
func TestSyncResumesInterruptedMerge(t *testing.T) {
	if !hasGit() {
		t.Skip("no git")
	}
	src, dst := t.TempDir(), t.TempDir()
	w(t, src, "package.json", "{}")
	w(t, src, "src/a.tsx", "old\n")
	if res, err := SyncFrom(src, dst); err != nil || res.Status != "installed" {
		t.Fatalf("%+v %v", res, err)
	}
	w(t, src, "src/a.tsx", "new\n")
	files, err := ReadDir(src)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := commitSnapshot(dst, files, manifestOf(files).Version, "test"); err != nil {
		t.Fatal(err)
	}
	if r(t, dst, "src/a.tsx") != "old\n" {
		t.Fatal("snapshot alone should not touch the working tree")
	}
	res, err := SyncFrom(src, dst)
	if err != nil || res.Status != "merged" || r(t, dst, "src/a.tsx") != "new\n" {
		t.Fatalf("%+v %v %q", res, err, r(t, dst, "src/a.tsx"))
	}
	if res, _ := SyncFrom(src, dst); res.Status != "up_to_date" {
		t.Fatalf("%+v", res)
	}
}

// The backend merges its built-in UI on every start. Restarting on the same binary must not undo a `gerdr ui sync` made
// since (happened: the service restarted and the synced fix was rolled back to the shipped copy).
func TestRestartKeepsSync(t *testing.T) {
	if !hasGit() {
		t.Skip("no git")
	}
	// Not the real embedded snapshot's stamp: after a `make install` it is older than the sync below, and the shipped
	// version at the end was then (rightly) held back, failing this test on the machine that built it
	defer func(f func() int64) { builtAt = f }(builtAt)
	builtAt = func() int64 { return 0 }
	shipped, dev, dst := t.TempDir(), t.TempDir(), t.TempDir()
	w(t, shipped, "package.json", "{}")
	w(t, shipped, "src/a.tsx", "shipped\n")
	w(t, dev, "package.json", "{}")
	w(t, dev, "src/a.tsx", "synced\n")
	files, err := ReadDir(shipped)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := installFiles(dst, files); err != nil {
		t.Fatal(err)
	}
	if res, err := SyncFrom(dev, dst); err != nil || res.Status != "merged" {
		t.Fatalf("%+v %v", res, err)
	}
	if msg, err := installFiles(dst, files); err != nil || msg != "" || r(t, dst, "src/a.tsx") != "synced\n" {
		t.Fatalf("%q %v %q", msg, err, r(t, dst, "src/a.tsx"))
	}
	// A new shipped version still comes in
	w(t, shipped, "src/b.tsx", "b\n")
	files, _ = ReadDir(shipped)
	if _, err := installFiles(dst, files); err != nil || r(t, dst, "src/b.tsx") != "b\n" {
		t.Fatalf("%v %q", err, r(t, dst, "src/b.tsx"))
	}
}

// An App built before a `gerdr ui sync` must not merge its older snapshot over the synced UI when its backend starts
// (happened: make install, then a fix synced, then the service restarted on the new binary and rolled the fix back).
// An App built after the sync merges as usual.
func TestOlderAppKeepsNewerSync(t *testing.T) {
	if !hasGit() {
		t.Skip("no git")
	}
	defer func(f func() int64) { builtAt = f }(builtAt)
	shipped, dev, dst := t.TempDir(), t.TempDir(), t.TempDir()
	w(t, shipped, "package.json", "{}")
	w(t, shipped, "src/a.tsx", "old\n")
	w(t, dev, "package.json", "{}")
	w(t, dev, "src/a.tsx", "synced\n")
	builtAt = func() int64 { return time.Now().Unix() - 3600 }
	files, _ := ReadDir(shipped)
	if _, err := installFiles(dst, files); err != nil {
		t.Fatal(err)
	}
	if res, err := SyncFrom(dev, dst); err != nil || res.Status != "merged" {
		t.Fatalf("%+v %v", res, err)
	}
	// The App's copy changed too (another older build), still taken before the sync
	w(t, shipped, "src/a.tsx", "older build\n")
	files, _ = ReadDir(shipped)
	if _, err := installFiles(dst, files); err != nil || r(t, dst, "src/a.tsx") != "synced\n" {
		t.Fatalf("%v %q", err, r(t, dst, "src/a.tsx"))
	}
	// Built after the sync: comes in
	builtAt = func() int64 { return time.Now().Unix() + 60 }
	w(t, shipped, "src/a.tsx", "synced\n")
	w(t, shipped, "src/b.tsx", "b\n")
	files, _ = ReadDir(shipped)
	if _, err := installFiles(dst, files); err != nil || r(t, dst, "src/b.tsx") != "b\n" || r(t, dst, "src/a.tsx") != "synced\n" {
		t.Fatalf("%v %q %q", err, r(t, dst, "src/a.tsx"), r(t, dst, "src/b.tsx"))
	}
}

// 老版本（按哈希管、没改过）换成 git：直接换成新的
func TestLegacyToGit(t *testing.T) {
	if !hasGit() {
		t.Skip("no git")
	}
	dst := t.TempDir()
	old := map[string][]byte{"package.json": []byte("{}"), "src/old.tsx": []byte("x")}
	if err := write(dst, old, manifestOf(old)); err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	w(t, src, "package.json", "{}")
	w(t, src, "src/new.tsx", "y")
	res, err := SyncFrom(src, dst)
	if err != nil || res.Status != "installed" {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := os.Stat(filepath.Join(dst, "src/old.tsx")); err == nil {
		t.Fatal("old file left")
	}
}
