package work

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// An official panel updates once per new Gerdr version, not past what its latest says it needs, and not on a
// downgrade or a dev build.
func TestSyncOfficial(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	run := func(dir string, args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=a"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s", args, out)
		}
	}
	src := filepath.Join(t.TempDir(), "superagent")
	page := filepath.Join(src, "ui", "src", "pages", "index.tsx")
	os.MkdirAll(filepath.Dir(page), 0o755)
	os.WriteFile(filepath.Join(src, "ui", "package.json"), []byte(`{"dependencies":{}}`), 0o644)
	os.WriteFile(filepath.Join(src, "ui", "ui.json"), []byte(`{"title":"S"}`), 0o644)
	os.WriteFile(page, []byte(`export default function P() { return "v1" }`), 0o644)
	run(src, "init", "-q", "-b", "main")
	run(src, "add", ".")
	run(src, "commit", "-qm", "v1")
	release := func(text, ui string) {
		os.WriteFile(page, []byte(`export default function P() { return "`+text+`" }`), 0o644)
		os.WriteFile(filepath.Join(src, "ui", "ui.json"), []byte(ui), 0o644)
		run(src, "commit", "-qam", text)
	}
	saved := officialRepos
	officialRepos = []string{"file://" + src}
	defer func() { officialRepos = saved }()

	r := New(t.TempDir(), nil)
	if _, err := r.Ensure("p"); err != nil {
		t.Fatal(err)
	}
	key, err := r.Install(context.Background(), "p", "file://"+src, "")
	if err != nil {
		t.Fatal(err)
	}
	pd, _ := r.Dir(key)
	os.WriteFile(filepath.Join(pd, "mine.md"), []byte("mine"), 0o644)
	run(pd, "add", "mine.md")
	run(pd, "commit", "-qm", "mine")
	at := func(want string) {
		t.Helper()
		if b, _ := os.ReadFile(filepath.Join(pd, "ui", "src", "pages", "index.tsx")); !strings.Contains(string(b), `"`+want+`"`) {
			t.Fatalf("panel at %s, want %s", b, want)
		}
	}
	ctx := context.Background()

	release("v2", `{"title":"S"}`)
	if l := r.SyncOfficial(ctx, "0.1.0-dev"); l != nil {
		t.Fatalf("a dev build updated: %+v", l)
	}
	at("v1")
	if l := r.SyncOfficial(ctx, "0.2.73"); len(l) != 1 || l[0].Commits != 1 || l[0].Err != "" {
		t.Fatalf("0.2.73: %+v", l)
	}
	at("v2")
	if b, _ := os.ReadFile(filepath.Join(pd, "mine.md")); string(b) != "mine" {
		t.Fatal("the person's own commit was lost")
	}

	release("v3", `{"title":"S"}`)
	if l := r.SyncOfficial(ctx, "0.2.73"); l != nil {
		t.Fatalf("the same version updated twice: %+v", l)
	}
	if l := r.SyncOfficial(ctx, "0.2.72"); l != nil {
		t.Fatalf("a downgrade updated: %+v", l)
	}
	at("v2")

	release("v4", `{"title":"S","minGerdr":"0.2.80"}`)
	if l := r.SyncOfficial(ctx, "0.2.74"); len(l) != 1 || l[0].Needs != "0.2.80" {
		t.Fatalf("0.2.74 with a panel needing 0.2.80: %+v", l)
	}
	at("v2")
	if l := r.SyncOfficial(ctx, "v0.2.80"); len(l) != 1 || l[0].Commits != 2 {
		t.Fatalf("0.2.80: %+v", l)
	}
	at("v4")
}

func TestCompareVersions(t *testing.T) {
	for _, c := range []struct {
		a, b string
		sign int
	}{{"0.2.10", "0.2.9", 1}, {"v0.2.73", "0.2.73", 0}, {"0.2.72-5-gabc", "0.2.72", 1}, {"0.2.72", "0.2.73", -1}} {
		got := compareVersions(c.a, c.b)
		if (got > 0) != (c.sign > 0) || (got < 0) != (c.sign < 0) {
			t.Errorf("compareVersions(%q, %q) = %d", c.a, c.b, got)
		}
	}
}
