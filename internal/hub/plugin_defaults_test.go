package hub

import (
	"testing"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

func TestPluginDefaultsAtStart(t *testing.T) {
	dir := t.TempDir()
	m := ext.New(dir)
	for _, id := range []string{"global-tool", "video", "game", "temporary"} {
		if _, err := m.CreatePlugin(id, ""); err != nil {
			t.Fatal(err)
		}
	}
	defaults := ext.ReadPluginDefaults([]byte(`{"agentPluginDefaults":{"global":["global-tool","removed"],"project:first":["video","global-tool"],"panel:first/board":["game","-global-tool"],"panel:first":["-video"]}}`))
	h, err := New(Options{Dir: dir, Ext: m, PluginDefaults: func() ext.PluginDefaults { return defaults }})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ project, panel, change, want string }{
		{"first", "", "", "global-tool,video"},
		{"first", "first/board", "", "video,game"},
		{"first", "first/board", "-video,temporary", "game,temporary"},
		{"first", "first/board", "-game,-video", ""},
		{"first", "first", "", "global-tool"},
		{"other", "other/board", "", "global-tool"},
		{"first", "first/other", "-global-tool,game,game", "video,game"},
	} {
		r := Record{Project: tc.project, Tags: map[string]string{"panel": tc.panel, "task": "retained", ext.PluginTag: tc.change}}
		if err := h.preparePlugins(&r, false); err != nil {
			t.Fatal(err)
		}
		if got := r.Tags[ext.PluginTag]; got != tc.want || r.Tags["task"] != "retained" {
			t.Errorf("%+v: got %v", tc, r.Tags)
		}
		if err := h.preparePlugins(&r, true); err != nil || r.Tags[ext.PluginTag] != tc.want {
			t.Fatalf("handoff changed selection: %v %v", r.Tags, err)
		}
	}
	parent := newSession(h, Record{ID: "parent", Project: "first", Tags: map[string]string{"panel": "first/board", ext.PluginTag: "temporary"}})
	h.register(parent)
	helper := Record{ReportTo: "parent", Project: "first"}
	if err := h.preparePlugins(&helper, false); err != nil || helper.Tags[ext.PluginTag] != "video,game" {
		t.Fatalf("helper: %v, %v", helper.Tags, err)
	}
	if err := h.preparePlugins(&Record{Tags: map[string]string{ext.PluginTag: "missing"}}, false); err == nil {
		t.Fatal("explicit missing plugin ignored")
	}
	defaults = nil
	r := Record{Project: "first"}
	if err := h.preparePlugins(&r, false); err != nil || r.Tags != nil {
		t.Fatalf("no defaults: %v %v", r.Tags, err)
	}
}

func TestChangePluginsBetweenTurns(t *testing.T) {
	s, f := startFake(t, false)
	m := ext.New(t.TempDir())
	if _, err := m.CreatePlugin("video", ""); err != nil {
		t.Fatal(err)
	}
	s.h.opt.Ext = m
	change := func(id string) error { return s.SetTags(map[string]string{ext.PluginTag: id}) }
	send(t, s, "before")
	waitAnswer(t, s)
	if err := change("missing"); err == nil {
		t.Fatal("accepted unknown plugin")
	}
	if err := change("video"); err != nil {
		t.Fatal(err)
	}
	if a := s.Summary().ActivePlugins; a == nil || *a != "" {
		t.Fatal("adding a plugin should show a pending change")
	}
	if r := send(t, s, "steer"); !r.Steered {
		t.Fatal("plugin change interrupted the running turn")
	}
	f.mu.Lock()
	if len(f.closes) != 0 || len(f.resumes) != 1 {
		t.Error("reloaded during steer")
	}
	f.mu.Unlock()
	close(f.release)
	waitPrompt(t, f)
	waitIdle(t, s)
	for _, id := range []string{"video", "video", ""} {
		if err := change(id); err != nil {
			t.Fatal(err)
		}
		if id == "" {
			if a := s.Summary().ActivePlugins; a == nil || *a != "video" {
				t.Fatal("disabling the last plugin must show a pending change")
			}
		}
		send(t, s, "next")
		waitPrompt(t, f)
		waitIdle(t, s)
		if s.Summary().ActivePlugins != nil {
			t.Fatal("change still pending after resume")
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.resumes) != 3 || len(f.closes) != 2 {
		t.Fatalf("resumes=%d closes=%d", len(f.resumes), len(f.closes))
	}
	for i, r := range f.resumes {
		v, _ := acpx.GetMeta(r.Meta, ext.PluginTag)
		if r.SessionId != "a1" || (i == 1 && v != "video") || (i != 1 && v != nil) {
			t.Fatalf("resume %d: %v %v", i, r.SessionId, v)
		}
	}
	if len(f.prompts) != 4 || f.prompts[0] != "before" {
		t.Fatal(f.prompts)
	}
}
