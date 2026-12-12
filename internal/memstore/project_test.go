package memstore

import (
	"path/filepath"
	"testing"
)

func TestProjectMemory(t *testing.T) {
	dir := t.TempDir()
	r := Roots{Projects: filepath.Join(dir, "projects")}
	ok := filepath.Join(dir, "projects", "lb", "memory", "deploy.md")
	if err := Write(r, ok, "---\nname: deploy\ndescription: how\ntype: project\n---\nx"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		filepath.Join(dir, "projects", "lb", "layout.md"),
		filepath.Join(dir, "projects", "lb", "panels", "x", "a.md"),
		filepath.Join(dir, "projects", "lb", "memory", "..", "a.md"),
	} {
		if _, err := Allowed(r, bad); err == nil {
			t.Errorf("%s allowed", bad)
		}
	}
	got := ListProjects(r, map[string]string{"default": "my", "lb": "lb"})
	if len(got) != 2 || got[0].Label != "lb" || len(got[0].Entries) != 1 || got[0].Project != "lb" || got[1].Label != "my" || len(got[1].Entries) != 0 {
		t.Fatalf("ListProjects = %+v", got)
	}
}

func TestBotMemory(t *testing.T) {
	dir := t.TempDir()
	bots := filepath.Join(dir, "panels", "s", "user", "bots")
	r := Roots{Bots: []LayerRoot{
		{Key: "default/s:jokes", Name: "jokes", Dir: filepath.Join(bots, "jokes", "memory")},
		{Key: "default/s:news", Name: "news", Dir: filepath.Join(bots, "news", "memory")},
	}}
	if err := Write(r, filepath.Join(bots, "jokes", "memory", "puns.md"), "x"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		filepath.Join(bots, "jokes", "layer.md"),
		filepath.Join(bots, "other", "memory", "a.md"),
	} {
		if _, err := Allowed(r, bad); err == nil {
			t.Errorf("%s allowed", bad)
		}
	}
	// Only the bots with a memory, and the one asked for
	if got := ListBots(r, ""); len(got) != 1 || got[0].Bot != "default/s:jokes" || len(got[0].Entries) != 1 {
		t.Fatalf("ListBots = %+v", got)
	}
	if got := ListBots(r, "default/s:news"); len(got) != 2 || got[1].Bot != "default/s:news" {
		t.Fatalf("ListBots(news) = %+v", got)
	}
}

func TestPanelMemory(t *testing.T) {
	dir := t.TempDir()
	mem := filepath.Join(dir, "panels", "s", "user", "panel-memory")
	r := Roots{Panels: []LayerRoot{{Key: "default/s", Name: "Superagent", Dir: mem}}}
	if _, err := Allowed(r, filepath.Join(dir, "panels", "s", "user", "memory", "_mid.md")); err == nil {
		t.Error("a panel's own files allowed")
	}
	if got := ListPanels(r, ""); len(got) != 0 {
		t.Fatalf("an empty panel memory listed: %+v", got)
	}
	if err := Write(r, filepath.Join(mem, "push.md"), "x"); err != nil {
		t.Fatal(err)
	}
	if got := ListPanels(r, ""); len(got) != 1 || got[0].Panel != "default/s" || got[0].Agent != "panel" || len(got[0].Entries) != 1 {
		t.Fatalf("ListPanels = %+v", got)
	}
}
