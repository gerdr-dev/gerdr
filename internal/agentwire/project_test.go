package agentwire

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/repomem"
)

func TestMemoryPrompt(t *testing.T) {
	dir := t.TempDir()
	f := MemoryPrompt(ext.New(dir))
	repo := t.TempDir()
	meta := map[string]any{acpx.MetaKey: map[string]any{ProjectKey: "lb"}}
	got := f("s", repo, meta)
	for _, want := range []string{"# Memory", "## Global", filepath.Join(dir, "memory"), `## Project "lb"`, "--project lb", filepath.Join(dir, "projects", "lb", "memory"), "## Repository " + repo, "gerdr memory add --scope"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in:\n%s", want, got)
		}
	}
	mem := filepath.Join(dir, "projects", "lb", "memory")
	_ = os.MkdirAll(mem, 0o755)
	_ = os.WriteFile(filepath.Join(mem, "MEMORY.md"), []byte("- [Deploy](deploy.md) — via drone\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, "memory"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "memory", "MEMORY.md"), []byte("- [Lang](lang.md) — 用中文\n"), 0o644)
	got = f("s", repo, meta)
	if !strings.Contains(got, "via drone") || !strings.Contains(got, "用中文") {
		t.Fatalf("index missing: %q", got)
	}
	if MemoryPrompt(nil)("s", repo, meta) != "" {
		t.Fatal("stand-alone adapter got memory")
	}
}

func TestSessionPromptArtifacts(t *testing.T) {
	p := SessionPrompt(nil)
	if got := p("s", "/repo", map[string]any{}); strings.Contains(got, "Task folder") {
		t.Fatal("no artifacts dir, but the section is there")
	}
	got := p("s", "/repo", map[string]any{acpx.MetaKey: map[string]any{acpx.ArtifactsKey: "/Users/me/Gerdr/my/weave"}})
	for _, want := range []string{"/Users/me/Gerdr/my/weave", "committed as usual", "gerdr artifacts link", "PRD"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in:\n%s", want, got)
		}
	}
}

func TestRepoMemoryText(t *testing.T) {
	root := t.TempDir()
	repo := t.TempDir()
	other := "/src/other-repo"
	if _, _, err := repomem.Add(root, repo, "ships straight to main"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repomem.Add(root, other, "release approved by Zhang"); err != nil {
		t.Fatal(err)
	}
	got := repoMemoryText(root, repo)
	for _, want := range []string{"## Repository ", "- ships straight to main", repomem.Path(root, repo), "- " + other + ": " + repomem.Path(root, other), "--scope repo"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "release approved by Zhang") {
		t.Error("another repository's notes went in whole")
	}
}

func TestLegacyMemory(t *testing.T) {
	root, home := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	repo := filepath.Join(t.TempDir(), "my.app")
	_ = os.MkdirAll(filepath.Join(repo, ".git"), 0o755)
	if legacyText(root, repo) != "" {
		t.Fatal("no old memory, but a section")
	}
	cl := filepath.Join(home, ".claude", "projects", legacySlug.ReplaceAllString(repo, "-"), "memory")
	_ = os.MkdirAll(cl, 0o755)
	_ = os.WriteFile(filepath.Join(cl, "MEMORY.md"), []byte("- [Tabs](tabs.md) — use tabs\n"), 0o644)
	if got := legacyText(root, filepath.Join(repo)); !strings.Contains(got, "use tabs") || !strings.Contains(got, "read-only") {
		t.Fatalf("got %q", got)
	}
	_ = os.Rename(cl, cl+".migrated")
	if legacyText(root, repo) != "" {
		t.Fatal("a moved folder still shown")
	}
}
