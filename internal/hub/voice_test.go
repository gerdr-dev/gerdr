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
		if err := s.VoiceTurn(role, text, turn, "c1"); err != nil {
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
		if err := s.VoiceTurn(c.role, c.text, "t", ""); err == nil {
			t.Errorf("accepted role %q text %q", c.role, c.text)
		}
	}
	if err := s.VoiceTurn("user", "hi", "", ""); err != nil {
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
