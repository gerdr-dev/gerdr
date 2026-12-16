package work

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// A panel on another's screen: its ui.json names the base and its title, its screen.tsx starts with nothing added,
// and the usual panel files that go in after them leave both as they are (its layout.tsx is the template's).
func TestBasedPanel(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewBasedPanel("p", "kaikou", "Kaikou 运营", "superagent")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := r.UIConfig(key)
	if err != nil {
		t.Fatal(err)
	}
	if cfg["title"] != "Kaikou 运营" || cfg["base"] != "superagent" {
		t.Fatalf("made: %v", cfg)
	}
	dir, _ := r.Dir(key)
	if _, err := os.Stat(filepath.Join(dir, "AGENTS.md")); err != nil {
		t.Fatal("the usual panel files didn't go in")
	}
	screen, _ := os.ReadFile(filepath.Join(dir, filepath.FromSlash(ScreenFile)))
	if !strings.Contains(string(screen), "<UnderList>") {
		t.Fatalf("no starting screen.tsx: %s", screen)
	}
	layout, _ := os.ReadFile(filepath.Join(dir, "ui", "src", "layout.tsx"))
	if want := bundled(false)["ui/src/layout.tsx"]; string(layout) != string(want) {
		t.Fatalf("its layout isn't the template's: %s", layout)
	}
	if key, _ = r.NewBasedPanel("p", "plain", "", ""); key != "" {
		if cfg, _ = r.UIConfig(key); cfg["base"] != "code" {
			t.Fatalf("no base given: %v", cfg)
		}
	}
}

// A panel's screen.tsx is the person's: kept out of the panel's git repository, once, whatever was in the clone's
// exclude file before.
func TestExcludeScreen(t *testing.T) {
	dir := t.TempDir()
	excludeScreen(dir) // not a repository: nothing written
	if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
		t.Fatal("made a .git in a folder that isn't a repository")
	}
	p := filepath.Join(dir, ".git", "info", "exclude")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("*.log"), 0o644); err != nil {
		t.Fatal(err)
	}
	excludeScreen(dir)
	excludeScreen(dir)
	got, _ := os.ReadFile(p)
	if !strings.HasPrefix(string(got), "*.log\n") || strings.Count(string(got), "/"+ScreenFile+"\n") != 1 {
		t.Fatalf("exclude:\n%s", got)
	}
}

// Writes of a panel's settings come one per change without waiting for the last (the screen saves as the person
// clicks), so they overlap. Written in place (truncate, then write), a read in between found the file empty, took it
// for broken and went on without its keys: the person's 内容看板 lost its title and icon twice on 2026-12-10.
func TestUIPrefsOverlappingSaves(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewBasedPanel("p", "neirong", "内容看板", "content")
	if err != nil {
		t.Fatal(err)
	}
	if err := r.SetUIPrefs(key, map[string]string{"color": "blue"}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range 200 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = r.SetUIPrefs(key, map[string]string{"icon": fmt.Sprintf("i%d", i)})
		}()
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = r.UIConfig(key)
		}()
	}
	wg.Wait()
	cfg, err := r.UIConfig(key)
	if err != nil {
		t.Fatal(err)
	}
	if cfg["title"] != "内容看板" || cfg["base"] != "content" || cfg["color"] != "blue" {
		t.Fatalf("lost keys: %v", cfg)
	}
}

// Gerdr writes a panel's screen.tsx only over what it read: a change someone made in between (the panel's agent) is
// reported, not lost. The first write makes the file and keeps it out of the panel's repository.
func TestSetScreen(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewBasedPanel("p", "kaikou", "", "superagent")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := r.Dir(key)
	p := filepath.Join(dir, filepath.FromSlash(ScreenFile))
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, ".git", "info"), 0o755); err != nil {
		t.Fatal(err)
	}
	if text, ok, err := r.Screen(key); err != nil || ok || text != "" {
		t.Fatalf("missing file: %q %v %v", text, ok, err)
	}
	if _, err := r.SetScreen(key, "one", ""); err != nil {
		t.Fatal(err)
	}
	if text, ok, _ := r.Screen(key); !ok || text != "one" {
		t.Fatalf("after the write: %q %v", text, ok)
	}
	if ex, _ := os.ReadFile(filepath.Join(dir, ".git", "info", "exclude")); !strings.Contains(string(ex), "/"+ScreenFile) {
		t.Fatalf("not excluded: %s", ex)
	}
	if cur, err := r.SetScreen(key, "two", "stale"); err != ErrScreenChanged || cur != "one" {
		t.Fatalf("over a changed file: %q %v", cur, err)
	}
	if text, _, _ := r.Screen(key); text != "one" {
		t.Fatalf("written over a changed file: %q", text)
	}
	if _, err := r.SetScreen("p/nosuch", "x", ""); err == nil {
		t.Fatal("wrote a screen for a panel that doesn't exist")
	}
}
