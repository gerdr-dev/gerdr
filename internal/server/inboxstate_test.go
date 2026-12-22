package server

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/awake"
)

func postState(t *testing.T, s *Server, body string) {
	t.Helper()
	w := httptest.NewRecorder()
	s.postInboxState(w, httptest.NewRequest("POST", "/api/inbox/state", strings.NewReader(body)))
	if w.Code != 200 {
		t.Fatalf("%s: %d %s", body, w.Code, w.Body)
	}
}

func TestInboxState(t *testing.T) {
	dir := t.TempDir()
	s := &Server{Dir: dir}
	s.inboxErrorEvent("s1", "fix bug", "boom", false)
	s.inboxErrorEvent("s2", "quiet one", "boom", true)
	d := s.InboxState()
	if len(d.Events) != 2 || d.Events[0].Session != "s2" || d.Events[1].Kind != "error" {
		t.Fatalf("events %+v", d.Events)
	}
	if len(d.Quiet) != 1 || d.Quiet[0] != d.Events[0].ID {
		t.Fatalf("quiet %+v", d.Quiet)
	}
	// ×: an event leaves, a request's id is remembered as gone
	postState(t, s, `{"op":"dismiss","ids":["`+d.Events[1].ID+`","req:7","pan:lb/board:t3"]}`)
	d = s.InboxState()
	if len(d.Events) != 1 || len(d.Gone) != 2 {
		t.Fatalf("after dismiss %+v", d)
	}
	postState(t, s, `{"op":"seen"}`)
	postState(t, s, `{"op":"rename","from":"lb/board","to":"lb/tasks"}`)
	// Survives a restart
	d = (&Server{Dir: dir}).InboxState()
	if d.SeenAt == 0 || !strings.Contains(strings.Join(d.Gone, ","), "pan:lb/tasks:t3") {
		t.Fatalf("reloaded %+v", d)
	}
}

func TestInboxMergesSameError(t *testing.T) {
	dir := t.TempDir()
	// Written before they were merged
	old := `{"events":[{"id":"err:s1:3","kind":"error","at":3,"session":"s1","body":"no quota"},{"id":"bat:2","kind":"battery","at":2},` +
		`{"id":"err:s1:1","kind":"error","at":1,"session":"s1","body":"no quota"}],"gone":[],"quiet":[]}`
	if err := os.WriteFile(filepath.Join(dir, "inbox-state.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Server{Dir: dir}
	if d := s.InboxState(); len(d.Events) != 2 || d.Events[0].ID != "err:s1:3" || d.Events[0].Count != 2 {
		t.Fatalf("loaded %+v", d.Events)
	}
	s.inboxErrorEvent("s1", "a", "no quota", false)
	s.inboxErrorEvent("s1", "a", "other words", false)
	s.inboxErrorEvent("s2", "b", "no quota", false)
	d := s.InboxState()
	if len(d.Events) != 4 || d.Events[2].Body != "no quota" || d.Events[2].Count != 3 || d.Events[2].At <= 3 {
		t.Fatalf("merged %+v", d.Events)
	}
	// ×'d: the next one starts over
	postState(t, s, `{"op":"dismiss","ids":["`+d.Events[2].ID+`"]}`)
	s.inboxErrorEvent("s1", "a", "no quota", false)
	if e := s.InboxState().Events[0]; e.Count != 0 {
		t.Fatalf("after dismiss %+v", e)
	}
}

func TestInboxBattery(t *testing.T) {
	s := &Server{Dir: t.TempDir()}
	low := awake.Battery{Percent: 15, OnBattery: true}
	s.inboxBatteryCheck(low)
	s.inboxBatteryCheck(low) // once per discharge
	if d := s.InboxState(); len(d.Events) != 1 || d.Events[0].Kind != "battery" || d.Events[0].Percent != 15 {
		t.Fatalf("events %+v", d.Events)
	}
	s.inboxBatteryCheck(awake.Battery{Percent: 15, OnBattery: false}) // plugged in: armed again
	s.inboxBatteryCheck(low)
	if n := len(s.InboxState().Events); n != 2 {
		t.Fatalf("want 2 battery events, got %d", n)
	}
}
