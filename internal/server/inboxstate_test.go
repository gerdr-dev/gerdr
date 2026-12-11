package server

import (
	"net/http/httptest"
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
