package hub

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"
)

// A call's lines go into the log as they are said, start no turn, and ride as one block in front of the next message,
// whoever sends it. A repeated line is dropped, a corrected one replaces its text in place; once carried, they're gone.
func TestVoiceTurnsRideAlong(t *testing.T) {
	s, f := startFake(t, false)
	close(f.release)
	must := func(role, text, turn string) {
		t.Helper()
		if err := s.VoiceTurn(role, text, turn, "c1", false); err != nil {
			t.Fatal(err)
		}
	}
	must("user", "帮我查一下\n明天的天气", "t1")
	must("assistant", "好的，我让它去查。", "t2")
	must("assistant", "好的，我让它去查。", "t2") // a resend: no second event
	must("user", "顺便看看后天", "t3")
	must("user", "顺便看看后天吧", "t3") // the recogniser corrected itself

	var voice []*Event
	for _, e := range s.Events() {
		switch e.Kind {
		case EvVoiceTurn:
			voice = append(voice, e)
		case EvTurnStart, EvUser:
			t.Fatalf("a voice line started something: %s", e.Kind)
		}
	}
	if len(voice) != 4 {
		t.Fatalf("want 4 voice events (one resend dropped), got %d", len(voice))
	}
	if v := voice[0]; v.Role != "user" || v.Turn != "t1" || v.Call != "c1" {
		t.Fatalf("first line: %+v", v)
	}
	s.mu.Lock()
	p := s.pendingVoiceLocked()
	s.mu.Unlock()
	if len(p) != 1 {
		t.Fatalf("want one block, got %d", len(p))
	}
	want := voicePrefix + "\n" +
		"Said on the live voice call since the last message (User = the person, Voice = the voice assistant talking with them):\n" +
		"User: 帮我查一下 明天的天气\nVoice: 好的，我让它去查。\nUser: 顺便看看后天吧\n</gerdr-voice>\n"
	if got := p[0].Text.Text; got != want {
		t.Fatalf("block:\n%s\nwant:\n%s", got, want)
	}
	if !injectedText(p[0].Text.Text) {
		t.Fatal("the block counts as something someone said")
	}

	// The add-on passes a request on: the lines go in front of it, once
	if _, err := s.SendWith(t.Context(), []acp.ContentBlock{acp.TextBlock("查明天和后天的天气")}, SendOpts{Fold: "查天气"}); err != nil {
		t.Fatal(err)
	}
	waitPrompt(t, f)
	var users [][]json.RawMessage
	for _, e := range s.Events() {
		if e.Kind == EvUser {
			users = append(users, e.Content)
		}
	}
	if len(users) != 1 || len(users[0]) != 2 {
		t.Fatalf("want one message of two blocks, got %s", users)
	}
	var b struct{ Text string }
	json.Unmarshal(users[0][0], &b)
	if b.Text != want {
		t.Fatalf("carried block: %q", b.Text)
	}
	if got := contentText(users[0]); got != "查明天和后天的天气" {
		t.Errorf("the message reads as %q", got)
	}
	s.mu.Lock()
	p = s.pendingVoiceLocked()
	s.mu.Unlock()
	if len(p) != 0 {
		t.Fatalf("carried lines still pending: %d", len(p))
	}

	// A line said after it waits for the next one, typed by the person this time
	must("assistant", "查好了：明天晴。", "t4")
	if _, err := s.Send(t.Context(), []acp.ContentBlock{acp.TextBlock("谢谢")}, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	waitPrompt(t, f)
	var last []json.RawMessage
	for _, e := range s.Events() {
		if e.Kind == EvUser {
			last = e.Content
		}
	}
	json.Unmarshal(last[0], &b)
	if !strings.Contains(b.Text, "Voice: 查好了：明天晴。") || strings.Contains(b.Text, "帮我查一下") {
		t.Fatalf("second block: %q", b.Text)
	}
}

// Lines alone make an empty send go through (they are something to hand over); bad input is refused.
func TestVoiceTurnInput(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "s1", Cwd: t.TempDir()})
	for _, c := range []struct{ role, text string }{{"agent", "hi"}, {"user", "  "}} {
		if err := s.VoiceTurn(c.role, c.text, "t", "", false); err == nil {
			t.Errorf("accepted role %q text %q", c.role, c.text)
		}
	}
	if err := s.VoiceTurn("user", "hi", "", "", false); err != nil {
		t.Fatal(err)
	}
	evs := s.Events()
	if e := evs[len(evs)-1]; e.Kind != EvVoiceTurn || e.Turn == "" {
		t.Fatalf("no id made up for a line without one: %+v", e)
	}
	if _, err := s.Send(t.Context(), nil, ""); err != nil && err.Error() == "empty message" {
		t.Fatal("empty send refused although call lines are pending")
	}
}

// A line being said shows as it grows: its first partial is logged (it holds the line's place), later ones only go out
// to the open chats, and only the finished line goes to the agent. A partial after the end is dropped.
func TestVoiceTurnPartial(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "s1", Cwd: t.TempDir()})
	must := func(text, turn string, partial bool) {
		t.Helper()
		if err := s.VoiceTurn("user", text, turn, "c1", partial); err != nil {
			t.Fatal(err)
		}
	}
	pending := func() string {
		s.mu.Lock()
		defer s.mu.Unlock()
		p := s.pendingVoiceLocked()
		if len(p) == 0 {
			return ""
		}
		return p[0].Text.Text
	}
	voice := func() (out []*Event) {
		for _, e := range s.Events() {
			if e.Kind == EvVoiceTurn {
				out = append(out, e)
			}
		}
		return out
	}
	must("帮我", "t1", true)
	must("帮我查一下", "t1", true)
	must("帮我查一下明天", "t1", true)
	if v := voice(); len(v) != 1 || !v[0].Partial || v[0].Text != "帮我" {
		t.Fatalf("want only the first partial logged, got %+v", v)
	}
	if p := pending(); p != "" {
		t.Fatalf("a line still being said went to the agent: %q", p)
	}
	must("早上好", "t0", false) // another line finished meanwhile still goes
	if p := pending(); !strings.Contains(p, "User: 早上好") || strings.Contains(p, "帮我") {
		t.Fatalf("pending: %q", p)
	}
	must("帮我查一下明天的天气", "t1", false)
	must("帮我查一下明天", "t1", true) // a late partial
	v := voice()
	if len(v) != 3 || v[2].Partial || v[2].Text != "帮我查一下明天的天气" {
		t.Fatalf("want the finished line logged and the late partial dropped, got %d events, last %+v", len(v), v[len(v)-1])
	}
	// In the order the lines began: t1 started before t0 was said
	if p := pending(); !strings.Contains(p, "User: 帮我查一下明天的天气\nUser: 早上好") {
		t.Fatalf("pending: %q", p)
	}
}

// A request a live call passes on mid-turn is marked in place (the chat draws it where it was sent); a typed steer isn't.
func TestSteerInPlace(t *testing.T) {
	s, f := startFake(t, true)
	send(t, s, "work")
	r, err := s.SendWith(t.Context(), []acp.ContentBlock{acp.TextBlock("查后天")}, SendOpts{Fold: "转给你：查后天", InPlace: true})
	if err != nil || !r.Steered {
		t.Fatalf("send: %v %+v", err, r)
	}
	typed := send(t, s, "typed")
	close(f.release)
	for _, e := range s.Events() {
		if e.Kind != EvUser {
			continue
		}
		switch e.MessageID {
		case r.MessageID:
			if !e.Steer || !e.InPlace {
				t.Fatalf("passed-on request: steer %v inPlace %v", e.Steer, e.InPlace)
			}
		case typed.MessageID:
			if e.InPlace {
				t.Fatal("a typed steer is marked in place")
			}
		}
	}
}
