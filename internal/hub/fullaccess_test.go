package hub

import (
	"context"
	"log/slog"
	"testing"

	acp "github.com/coder/acp-go-sdk"
)

// An external agent without a mode that never asks (agy) gets Gerdr's full access; in it Gerdr answers every
// permission request itself, except a plan's "ready to code?". Built-in engines and agents with their own don't.
func TestGerdrFullAccess(t *testing.T) {
	h := &Hub{opt: Options{Dir: t.TempDir()}, sessions: map[string]*Session{}, subs: map[*Sub]struct{}{}, log: slog.Default()}
	h.defs = []AgentDef{{ID: "agy", Command: []string{"agy", "acp"}}, {ID: "yolo", Command: []string{"yolo"}}}
	agyModes := &acp.SessionModeState{CurrentModeId: "default", AvailableModes: []acp.SessionMode{{Id: "default"}, {Id: "auto"}}}
	ms := h.withFullAccess("agy", agyModes)
	if len(ms.AvailableModes) != 3 || ms.AvailableModes[2].Id != FullAccessMode || len(agyModes.AvailableModes) != 2 {
		t.Fatalf("agy modes %+v (the agent's own list must stay as it was)", ms.AvailableModes)
	}
	if got := h.withFullAccess("codex", agyModes); got != agyModes {
		t.Fatal("codex has its own full-access")
	}
	if got := h.withFullAccess("yolo", &acp.SessionModeState{AvailableModes: []acp.SessionMode{{Id: "bypassPermissions"}}}); len(got.AvailableModes) != 1 {
		t.Fatal("an agent with its own permissive mode gets none added")
	}
	if ModeLevel("agy", FullAccessMode) != ModeFull || !modeAllowsAll("agy", FullAccessMode) || !modeAppliesNow("agy", FullAccessMode) {
		t.Fatal("Gerdr's full access is full, never asks and applies at once")
	}

	s := newSession(h, Record{ID: "s", Agent: "agy"})
	s.modes = ms
	req := func(kind acp.ToolKind) acp.RequestPermissionRequest {
		return acp.RequestPermissionRequest{ToolCall: acp.ToolCallUpdate{Kind: acp.Ptr(kind)}, Options: []acp.PermissionOption{
			{OptionId: "deny", Kind: acp.PermissionOptionKindRejectOnce},
			{OptionId: "allow", Kind: acp.PermissionOptionKindAllowOnce},
		}}
	}
	if opt := s.fullAccessAnswer(req(acp.ToolKindEdit)); opt != "" {
		t.Fatalf("in default mode the ask goes to the person, got %q", opt)
	}
	s.mu.Lock()
	s.modes.CurrentModeId = FullAccessMode
	s.mu.Unlock()
	res, err := s.askPermission(context.Background(), req(acp.ToolKindEdit))
	if err != nil || res.Outcome.Selected == nil || res.Outcome.Selected.OptionId != "allow" {
		t.Fatalf("full access: %+v %v", res.Outcome, err)
	}
	if len(s.pending) != 0 {
		t.Fatal("an ask Gerdr answered shouldn't wait on screen")
	}
	if opt := s.fullAccessAnswer(req(acp.ToolKindSwitchMode)); opt != "" {
		t.Fatal("a plan's ready-to-code stays for the person")
	}
	// The agent reporting its own mode doesn't take Gerdr's full access away
	s.onUpdate(acp.SessionUpdate{CurrentModeUpdate: &acp.SessionCurrentModeUpdate{CurrentModeId: "auto"}})
	if s.modes.CurrentModeId != FullAccessMode {
		t.Fatalf("mode %q", s.modes.CurrentModeId)
	}
}

// A mode list cached before Gerdr's full access existed gets it too: a conversation not attached yet draws the
// cached list, and it offered no full access until some conversation reattached.
func TestCachedModesGetFullAccess(t *testing.T) {
	dir := t.TempDir()
	h := &Hub{opt: Options{Dir: dir}, sessions: map[string]*Session{}, subs: map[*Sub]struct{}{}, log: slog.Default(), opts: newOptCache(dir)}
	h.defs = []AgentDef{{ID: "agent-3", Command: []string{"agy", "acp"}}}
	h.opts.set("agent-3", &acp.SessionModeState{CurrentModeId: "default", AvailableModes: []acp.SessionMode{{Id: "default"}, {Id: "auto"}}}, nil, nil)
	s := newSession(h, Record{ID: "s", Agent: "agent-3"})
	s.mu.Lock()
	modes, _, _, _ := s.optionsLocked()
	s.mu.Unlock()
	if len(modes) != 3 || modes[2].Id != FullAccessMode {
		t.Fatalf("modes of a detached session: %+v", modes)
	}
	if o, _ := h.opts.shared("agent-3"); len(o.Modes.AvailableModes) != 3 {
		t.Fatal("not stored back: every read would build a new list")
	}
}
