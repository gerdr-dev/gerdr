package hub

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/acpx"
)

func TestExternalAgentGetsContextOncePerAgentSession(t *testing.T) {
	s, f := startFake(t, false)
	close(f.release)
	// gerdr's own adapter: its system prompt carries all this, nothing rides on the message
	if got := s.pendingContext(); got != nil {
		t.Fatalf("own adapter got a context block: %v", got[0].Text.Text)
	}
	s.h.defsMu.Lock()
	s.h.defs = []AgentDef{{ID: "fake", Command: []string{"external-acp"}, Prompt: "ROLE PROMPT"}}
	s.h.defsMu.Unlock()

	s.mu.Lock()
	s.rec.ArtifactsDir = "/tmp/task-folder-x" // read back through _meta, as the adapters read it
	s.mu.Unlock()
	send(t, s, "hello")
	waitPrompt(t, f)
	var user *Event
	for _, e := range s.Events() {
		if e.Kind == EvUser {
			user = e
			break
		}
	}
	if user == nil || len(user.Content) != 2 {
		t.Fatalf("want the context block and the message, got %+v", user)
	}
	if !isContextBlock(user.Content[0]) {
		t.Fatalf("first block isn't the context: %s", user.Content[0])
	}
	var b struct{ Text string }
	_ = json.Unmarshal(user.Content[0], &b)
	for _, want := range []string{contextPrefix, acpx.ProgressHint, acpx.ShellHint, "ROLE PROMPT", "# Task folder", "/tmp/task-folder-x", "</gerdr-context>"} {
		if !strings.Contains(b.Text, want) {
			t.Errorf("missing %q in the context", want)
		}
	}
	if !injectedText(b.Text) {
		t.Error("titles and \"what the person said\" would count the context")
	}
	if said := contentText(user.Content); said != "hello" {
		t.Errorf("what was said includes the context: %q", said)
	}

	// Once per agent session: the agent keeps it in its history
	if got := s.pendingContext(); got != nil {
		t.Fatal("context sent twice in one agent session")
	}
	// A new agent session (failed resume, another id) hasn't seen it
	s.mu.Lock()
	s.rec.AgentSessionID = "another"
	s.mu.Unlock()
	if got := s.pendingContext(); got == nil {
		t.Fatal("a new agent session got no context")
	}
}
