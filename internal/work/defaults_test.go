package work

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/gerdr-dev/gerdr/sysenv"
)

// A default panel is offered once per computer: not again after it was removed, and not where it is already, a
// renamed clone in another project included.
func TestPendingDefaults(t *testing.T) {
	r := New(t.TempDir(), nil)
	if l := r.PendingDefaults(); len(l) != 1 || l[0].Key() != "default/superagent" {
		t.Fatalf("new computer: %+v", l)
	}
	// A folder holding only a saved layout isn't the panel: cleared away, the panel still comes
	stub, _ := r.Dir("default/superagent")
	os.MkdirAll(filepath.Join(stub, "user"), 0o755)
	if l := r.PendingDefaults(); len(l) != 1 {
		t.Fatalf("with an empty folder: %+v", l)
	}
	if _, err := os.Stat(stub); err == nil {
		t.Fatal("the empty folder still takes the name")
	}
	if err := r.MarkOffered("superagent"); err != nil {
		t.Fatal(err)
	}
	if l := r.PendingDefaults(); len(l) != 0 {
		t.Fatalf("offered twice: %+v", l)
	}

	for _, where := range []string{"projects/lb/panels/board", "trash/panels/default-board-20261103-230218"} {
		r = New(t.TempDir(), nil)
		dir := filepath.Join(r.Root, filepath.FromSlash(where))
		os.MkdirAll(filepath.Join(dir, "ui"), 0o755)
		os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
		os.WriteFile(filepath.Join(dir, ".git", "config"), []byte("[remote \"origin\"]\n\turl = https://github.com/me/gerdr-panel-taskboard.git\n"), 0o644)
		if l := r.PendingDefaults(); len(l) != 0 {
			t.Fatalf("offered with one in %s: %+v", where, l)
		}
	}
}

// A panel installed from a tarball becomes a clone at the commit it was made from: the person's edit stays an edit,
// and an update brings what is new.
func TestAdoptArchive(t *testing.T) {
	if !sysenv.GitReady() {
		t.Skip("no git")
	}
	run := func(dir string, args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=a"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s", args, out)
		}
	}
	src := t.TempDir()
	put := func(dir, name, text string) {
		os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755)
		os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644)
	}
	put(src, "ui/package.json", `{"dependencies":{}}`)
	put(src, "a.txt", "v1")
	put(src, "b.txt", "v1")
	run(src, "init", "-q", "-b", "main")
	run(src, "add", ".")
	run(src, "commit", "-qm", "v1")
	commit, _ := git(src, "rev-parse", "HEAD")

	r := New(t.TempDir(), nil)
	dir, _ := r.Dir("default/superagent")
	put(dir, "ui/package.json", `{"dependencies":{}}`)
	put(dir, "a.txt", "v1")
	put(dir, "b.txt", "mine")
	put(dir, archiveFile, `{"url":"file://`+src+`","commit":"`+commit+`"}`)
	put(src, "a.txt", "v2")
	run(src, "commit", "-qam", "v2")

	// Known as that repository's before git takes it over, too: the Add panel dialog goes by it
	if s, err := r.Source("default/superagent"); err != nil || s.Git || s.Remote != "file://"+src {
		t.Fatalf("source of an archive %+v %v", s, err)
	}
	r.adoptArchives(context.Background())
	if _, err := os.Stat(filepath.Join(dir, archiveFile)); err == nil {
		t.Fatal("not turned into a clone")
	}
	if s, err := r.Source("default/superagent"); err != nil || s.Behind != 1 {
		t.Fatalf("source %+v %v", s, err)
	}
	if _, n, err := r.Update(context.Background(), "default/superagent"); err != nil {
		t.Fatalf("update: %d %v", n, err)
	}
	a, _ := os.ReadFile(filepath.Join(dir, "a.txt"))
	b, _ := os.ReadFile(filepath.Join(dir, "b.txt"))
	if string(a) != "v2" || string(b) != "mine" {
		t.Fatalf("a %q, b %q", a, b)
	}
}

// A default panel goes before Code on the rail, and after that stays where the person puts it.
func TestDefaultPanelFirst(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewPanel("", "superagent")
	if err != nil {
		t.Fatal(err)
	}
	if err := r.MovePanel(key, 0); err != nil {
		t.Fatal(err)
	}
	if l := r.RailOrder(DefaultProject); len(l) != 3 || l[0] != "superagent" || l[1] != CodeName {
		t.Fatalf("order %q", l)
	}
}
