package hub

import (
	"testing"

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
