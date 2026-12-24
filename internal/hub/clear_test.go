package hub

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
)

func msg(id, text string) *Event {
	e := userEv(text)
	e.MessageID = id
	return e
}

// The /clear turn: the command, the turn, the notice the hub writes when the agent reports the new id.
func clearTurn(id string) []*Event {
	return []*Event{msg(id, "/clear"), {Kind: EvTurnStart, MessageID: id}, {Kind: EvNotice, Level: "clear"}, {Kind: EvTurnEnd}}
}

// A turn that was only /clear isn't announced as done; one where the agent also said something (a /clear steered into
// a running turn), or a plain turn, is.
func TestClearOnly(t *testing.T) {
	ct := clearTurn("c")
	if !clearOnly(ct[:3]) { // runTurn checks before writing the turn's end
		t.Fatal("a /clear turn should be quiet")
	}
	said := &Event{Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}}`)}
	if clearOnly([]*Event{msg("m", "x"), {Kind: EvTurnStart}, said, {Kind: EvNotice, Level: "clear"}}) {
		t.Fatal("a turn the agent spoke in isn't quiet")
	}
	if clearOnly(append(ct, msg("m", "x"), &Event{Kind: EvTurnStart}, said)) {
		t.Fatal("only the last turn counts")
	}
}

func texts(evs []*Event) []string {
	var out []string
	for _, e := range evs {
		if e.Kind == EvUser {
			out = append(out, contentText(e.Content))
		}
	}
	return out
}

func eq(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func byAgentID(h *Hub, id string) *Session {
	for _, s := range h.sessions {
		if s.rec.AgentSessionID == id {
			return s
		}
	}
	return nil
}

// A /clear moves the conversation before it into a session of its own (old agent id, old title); the tab keeps the
// /clear turn onwards under the new id.
func TestClearSplitsOff(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "tab", Agent: "claude", Cwd: "/w", AgentSessionID: "old", Title: "修登录页", CustomTitle: true})
	h.register(s)
	s.events = []*Event{msg("m1", "修一下登录页"), {Kind: EvTurnStart, MessageID: "m1"}, {Kind: EvTurnEnd, TS: 5}, msg("m2", "/clear"), {Kind: EvTurnStart, MessageID: "m2"}}
	s.turnMsg = "m2"
	prev := s.rec
	h.rekey(s, "new")
	h.splitOffCleared(s, prev)

	if got := texts(s.events); !eq(got, []string{"/clear"}) {
		t.Fatalf("tab kept %q", got)
	}
	o := byAgentID(h, "old")
	if o == nil || o == s {
		t.Fatal("no session for the old agent id")
	}
	if got := texts(o.events); !eq(got, []string{"修一下登录页"}) || o.rec.Title != "修登录页" || !o.rec.CustomTitle || o.rec.UpdatedAt != 5 {
		t.Fatalf("old session: %q %+v", got, o.rec)
	}
	if h.byAgent["claude:old"] != o || h.byAgent["claude:new"] != s {
		t.Fatal("byAgent not updated")
	}
	if evs, _ := readLog(o.lf.Path); len(evs) != 3 {
		t.Fatalf("old log on disk has %d events", len(evs))
	}
}

// Indexes from the Record.Cleared days: the case users hit. Tab A cleared a1 then a2; a2 was later resumed (session C
// runs it); a1 was resumed into B, which replayed it and cleared it again — so a1 sat on two lists.
func TestMigrateCleared(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "sessions"), 0o700)
	write := func(id string, evs ...[]*Event) {
		f, _ := os.Create(filepath.Join(dir, "sessions", id+".jsonl"))
		defer f.Close()
		for _, part := range evs {
			for _, e := range part {
				b, _ := json.Marshal(e)
				f.Write(append(b, '\n'))
			}
		}
	}
	write("A", []*Event{msg("x0", "更早的事")}, clearTurn("c0"), []*Event{msg("x1", "第一件事")}, clearTurn("c1"),
		[]*Event{msg("x2", "第二件事")}, clearTurn("c2"), []*Event{msg("x3", "现在的事")})
	write("B", []*Event{msg("r1", "第一件事（重放）")}, clearTurn("c3"), []*Event{msg("y", "B 现在的事")})
	write("C", []*Event{msg("z", "第二件事（重放）")})
	recs := []Record{
		{ID: "A", Agent: "claude", AgentSessionID: "a3", Title: "现在", CreatedAt: 1, Cleared: []ClearedCtx{{ID: "a1", Title: "一", At: 100}, {ID: "a2", Title: "二", At: 200}}},
		{ID: "B", Agent: "claude", AgentSessionID: "b2", Title: "B", CreatedAt: 2, Cleared: []ClearedCtx{{ID: "a1", Title: "一", At: 300}}},
		{ID: "C", Agent: "claude", AgentSessionID: "a2", Title: "二", CreatedAt: 3},
	}
	b, _ := json.Marshal(recs)
	os.WriteFile(filepath.Join(dir, "sessions", "index.json"), b, 0o600)

	h, err := New(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if n := len(h.sessions); n != 4 {
		t.Fatalf("%d sessions, want A B C + one for a1", n)
	}
	a1 := byAgentID(h, "a1")
	if a1 == nil || a1.rec.Title != "一" {
		t.Fatal("a1 didn't become a session")
	}
	if got := texts(a1.events); !eq(got, []string{"第一件事（重放）"}) {
		t.Fatalf("a1 should come from the latest clear (B): %q", got)
	}
	if got := texts(h.sessions["A"].events); !eq(got, []string{"/clear", "现在的事"}) {
		t.Fatalf("A kept %q", got)
	}
	if got := texts(h.sessions["B"].events); !eq(got, []string{"/clear", "B 现在的事"}) {
		t.Fatalf("B kept %q", got)
	}
	for _, s := range h.sessions {
		if len(s.rec.Cleared) > 0 {
			t.Fatalf("%s still has Cleared", s.rec.ID)
		}
	}

	// Saved: loading again changes nothing
	h2, err := New(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if len(h2.sessions) != 4 || !eq(texts(h2.sessions["A"].Events()), []string{"/clear", "现在的事"}) {
		t.Fatal("second load differs")
	}
}

// The resume list leaves out sessions in gerdr and the agent sessions a rewind left behind.
func TestImportableSkipsRewound(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	h.register(newSession(h, Record{ID: "a", Agent: "claude", AgentSessionID: "live", Rewound: []string{"r1"}}))
	h.register(newSession(h, Record{ID: "b", Agent: "claude", AgentSessionID: "live2", Fork: &acpx.PendingFork{From: "r2"}}))
	var list []acp.SessionInfo
	for _, id := range []string{"live", "r1", "r2", "other"} {
		list = append(list, acp.SessionInfo{SessionId: acp.SessionId(id)})
	}
	out := h.importable("claude", list)
	if len(out) != 1 || out[0].SessionId != "other" {
		t.Fatalf("importable: %+v", out)
	}
}

// A rewind forks the conversation under a new agent id: auto-naming must not take that for a new context and re-title
// it (user report: the name changed after a rewind). Only a /clear starts naming over (updates.go).
func TestRekeyKeepsTitleStage(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "tab", Agent: "claude", Cwd: "/w", AgentSessionID: "old", Title: "修登录页", TitleKey: "old#2", PluginTitleFor: "old"})
	h.register(s)
	h.rekey(s, "new")
	if s.rec.TitleKey != "new#2" || s.rec.PluginTitleFor != "new" || s.rec.Title != "修登录页" {
		t.Fatalf("after rekey: %+v", s.rec)
	}
}

// A /clear drops a person's title (it named the cleared work) but keeps one given when the session was started: that
// is the session's name. A panel's long-lived conversation used to lose it and get named after its next request.
func TestClearKeepsFixedTitle(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		fixed bool
		want  string
	}{{false, ""}, {true, "Superagent 秘书"}} {
		s := newSession(h, Record{ID: "s-" + c.want, Agent: "claude", Cwd: "/w", AgentSessionID: "old-" + c.want, Title: "PortAI 计费", TitleKey: "k"})
		h.register(s)
		s.Rename("Superagent 秘书", c.fixed) // gerdr session rename [--fixed]
		s.onUpdate(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Meta(map[string]any{"sessionId": "new-" + c.want, "cleared": true})}})
		if s.rec.Title != c.want || s.rec.CustomTitle != c.fixed {
			t.Fatalf("fixed=%v: %+v", c.fixed, s.rec)
		}
	}
}

// Renaming a fixed name keeps it fixed; renaming to "" hands naming back to auto titles.
func TestRenameFixed(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "s", Title: "a", CustomTitle: true, TitleFixed: true})
	s.Rename("b", false)
	if !s.rec.TitleFixed || !s.rec.CustomTitle {
		t.Fatalf("renamed: %+v", s.rec)
	}
	s.Rename("", false)
	if s.rec.TitleFixed || s.rec.CustomTitle {
		t.Fatalf("cleared: %+v", s.rec)
	}
}

// A /rename stays in the agent's transcript, and an agent process that starts again reports it anew: it must not take
// back a name the person gave in Gerdr since. A name the agent hasn't reported before is news and does apply.
func TestStoredRenameKeepsLaterName(t *testing.T) {
	dir := t.TempDir()
	h, err := New(Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	report := func(s *Session, title string, stored bool) {
		s.onUpdate(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Title: &title,
			Meta: acpx.Meta(map[string]any{"renamed": true, "stored": stored})}})
	}
	s := newSession(h, Record{ID: "s", Agent: "claude", Cwd: "/w", AgentSessionID: "a", Title: "task", CustomTitle: true, TitleFixed: true})
	h.register(s)
	step := func(what, want string) {
		t.Helper()
		if s.rec.Title != want || !s.rec.CustomTitle {
			t.Fatalf("%s: %q, want %q", what, s.rec.Title, want)
		}
	}
	report(s, "auto-slug", false)
	step("/rename", "auto-slug")
	s.Rename("Mine", false)
	report(s, "auto-slug", true)
	step("process restarted", "Mine")
	report(s, "from-terminal", true)
	step("renamed elsewhere", "from-terminal")
	s.Rename("Mine", false)
	report(s, "from-terminal", false)
	step("the same /rename again", "from-terminal")

	// A record from before AgentTitle: the name on screen stays
	s = newSession(h, Record{ID: "o", Agent: "claude", Cwd: "/w", AgentSessionID: "b", Title: "Mine", CustomTitle: true})
	h.register(s)
	report(s, "auto-slug", true)
	step("older record", "Mine")
	// Never named by a person: a stored name is taken
	s = newSession(h, Record{ID: "n", Agent: "claude", Cwd: "/w", AgentSessionID: "c", Title: "auto"})
	h.register(s)
	report(s, "auto-slug", true)
	step("auto-titled", "auto-slug")
}
