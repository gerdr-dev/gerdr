package hub

import (
	"context"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/acp-go-sdk"
	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/agents/codex"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

type preparingAgent struct {
	fakeAgent
	started   chan acp.NewSessionRequest
	ready     chan struct{}
	modes     *acp.SessionModeState
	config    []acp.SessionConfigOption
	setModes  []string
	setConfig map[string]string
}

func (a *preparingAgent) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	a.started <- p
	select {
	case <-a.ready:
		if a.modes != nil {
			m := *a.modes
			return acp.NewSessionResponse{SessionId: "prepared", Modes: &m, ConfigOptions: a.config}, nil
		}
		mode, _ := acpx.GetMeta(p.Meta, "mode")
		modeID, _ := mode.(string)
		return acp.NewSessionResponse{SessionId: "prepared", Modes: codex.SessionModes(modeID), ConfigOptions: a.config}, nil
	case <-ctx.Done():
		return acp.NewSessionResponse{}, ctx.Err()
	}
}

func (a *preparingAgent) SetSessionMode(ctx context.Context, p acp.SetSessionModeRequest) (acp.SetSessionModeResponse, error) {
	a.mu.Lock()
	a.setModes = append(a.setModes, string(p.ModeId))
	a.mu.Unlock()
	return acp.SetSessionModeResponse{}, nil
}

func (a *preparingAgent) SetSessionConfigOption(ctx context.Context, p acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	a.mu.Lock()
	if a.setConfig == nil {
		a.setConfig = map[string]string{}
	}
	if p.ValueId != nil {
		a.setConfig[string(p.ValueId.ConfigId)] = string(p.ValueId.Value)
		for i := range a.config {
			if a.config[i].Select != nil && a.config[i].Select.Id == p.ValueId.ConfigId {
				sel := *a.config[i].Select
				sel.CurrentValue = p.ValueId.Value
				a.config[i].Select = &sel
			}
		}
	}
	opts := append([]acp.SessionConfigOption(nil), a.config...)
	a.mu.Unlock()
	return acp.SetSessionConfigOptionResponse{ConfigOptions: opts}, nil
}

func TestCreateWhileCodexPrepares(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir(), noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	h.SetAgents([]AgentDef{{ID: "codex", Bin: bin}})
	a := &preparingAgent{
		fakeAgent: fakeAgent{silent: true, release: make(chan struct{}), finished: make(chan string, 1)},
		started:   make(chan acp.NewSessionRequest, 2),
		ready:     make(chan struct{}),
	}
	close(a.release)
	host, err := agenthost.StartInProc(t.Context(), a, &agentHandler{h: h, agent: "codex"}, h.log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)
	var ready sync.Once
	unblock := func() { ready.Do(func() { close(a.ready) }) }
	t.Cleanup(unblock)
	h.mu.Lock()
	h.hosts["codex"] = host
	h.mu.Unlock()

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	s, err := h.Create(ctx, CreateOptions{Agent: "codex", Cwd: t.TempDir(), Mode: "read-only", PrepareInBackground: true})
	if err != nil {
		t.Fatal(err)
	}
	if state := s.Summary(); state.AgentSessionID != "" || state.ModeID != "read-only" {
		t.Fatalf("expected an empty registered session with its chosen mode, got agent id %q and mode %q", state.AgentSessionID, state.ModeID)
	}
	select {
	case p := <-a.started:
		if mode, _ := acpx.GetMeta(p.Meta, "mode"); mode != "read-only" {
			t.Fatalf("agent started in the wrong mode: %v", mode)
		}
	case <-ctx.Done():
		t.Fatal("Codex did not start in the background")
	}

	sent := make(chan error, 1)
	go func() {
		_, err := s.Send(ctx, []acp.ContentBlock{acp.TextBlock("first message")}, "")
		sent <- err
	}()
	unblock()
	select {
	case err := <-sent:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("first send did not finish")
	}
	if got := waitPrompt(t, &a.fakeAgent); got != "first message" {
		t.Fatalf("unexpected first prompt: %q", got)
	}
	waitIdle(t, s)
	if id := s.Record().AgentSessionID; id != "prepared" {
		t.Fatalf("agent session was not registered: %q", id)
	}
	select {
	case <-a.started:
		t.Fatal("the first send started a second thread")
	default:
	}
}

func externalModes() *acp.SessionModeState {
	return &acp.SessionModeState{
		CurrentModeId: "default",
		AvailableModes: []acp.SessionMode{
			{Id: "default", Name: "Default"},
			{Id: "auto", Name: "Auto"},
		},
	}
}

func externalConfig() []acp.SessionConfigOption {
	opts := acp.SessionConfigSelectOptionsUngrouped{
		{Value: "m1", Name: "Model 1"},
		{Value: "m2", Name: "Model 2"},
	}
	return []acp.SessionConfigOption{
		{Select: &acp.SessionConfigOptionSelect{
			Id:           "model",
			Name:         "Model",
			CurrentValue: "m1",
			Options:      acp.SessionConfigSelectOptions{Ungrouped: &opts},
		}},
	}
}

func TestCreateWhileExternalACPPrepares(t *testing.T) {
	h, err := New(Options{
		Dir:       t.TempDir(),
		noFlusher: true,
		Defaults: func(agent string) NewDefaults {
			return NewDefaults{Mode: "auto", Config: map[string]string{"model": "m2"}}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetAgents([]AgentDef{{ID: "agy", Command: []string{"agy", "acp"}}})
	h.opts.set("agy", externalModes(), externalConfig(), nil)

	a := &preparingAgent{
		fakeAgent: fakeAgent{silent: true, release: make(chan struct{}), finished: make(chan string, 1)},
		started:   make(chan acp.NewSessionRequest, 2),
		ready:     make(chan struct{}),
		modes:     externalModes(),
		config:    externalConfig(),
	}
	close(a.release)
	host, err := agenthost.StartInProc(t.Context(), a, &agentHandler{h: h, agent: "agy"}, h.log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)
	var ready sync.Once
	unblock := func() { ready.Do(func() { close(a.ready) }) }
	t.Cleanup(unblock)
	h.mu.Lock()
	h.hosts["agy"] = host
	h.mu.Unlock()

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	s, err := h.Create(ctx, CreateOptions{Agent: "agy", Cwd: t.TempDir(), PrepareInBackground: true})
	if err != nil {
		t.Fatal(err)
	}
	if state := s.Summary(); state.AgentSessionID != "" || state.ModeID != "auto" || state.OptValues["model"] != "m2" {
		t.Fatalf("expected an empty registered session with cached options and defaults, got agent id %q, mode %q, optVals %v", state.AgentSessionID, state.ModeID, state.OptValues)
	}
	select {
	case <-a.started:
	case <-ctx.Done():
		t.Fatal("external ACP agent did not start in the background")
	}

	sent := make(chan error, 1)
	go func() {
		_, err := s.Send(ctx, []acp.ContentBlock{acp.TextBlock("first message")}, "")
		sent <- err
	}()
	unblock()
	select {
	case err := <-sent:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("first send did not finish")
	}
	if got := waitPrompt(t, &a.fakeAgent); !strings.Contains(got, "first message") {
		t.Fatalf("unexpected first prompt: %q", got)
	}
	waitIdle(t, s)
	if id := s.Record().AgentSessionID; id != "prepared" {
		t.Fatalf("agent session was not registered: %q", id)
	}
	a.mu.Lock()
	setModes := append([]string(nil), a.setModes...)
	setModel := a.setConfig["model"]
	a.mu.Unlock()
	if len(setModes) != 1 || setModes[0] != "auto" {
		t.Fatalf("expected SetSessionMode(auto) after background NewSession, got %v", setModes)
	}
	if setModel != "m2" {
		t.Fatalf("expected default model m2 to be applied after background NewSession, got %q", setModel)
	}
	select {
	case <-a.started:
		t.Fatal("the first send started a second session")
	default:
	}
}

func TestCreateExternalACPPrepareChecksModeAndBinary(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir(), noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)

	// Missing binary fails synchronously before creating a session.
	h.SetAgents([]AgentDef{{ID: "missing-acp", Command: []string{"/definitely/not/a/real/gerdr-acp-bin"}}})
	if _, err := h.Create(t.Context(), CreateOptions{Agent: "missing-acp", Cwd: t.TempDir(), PrepareInBackground: true}); err == nil {
		t.Fatal("expected error for missing external ACP binary")
	}

	// Explicit invalid mode against cached modes fails synchronously.
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	h.SetAgents([]AgentDef{{ID: "agy", Command: []string{bin}}})
	h.opts.set("agy", externalModes(), externalConfig(), nil)
	if _, err := h.Create(t.Context(), CreateOptions{Agent: "agy", Cwd: t.TempDir(), Mode: "no-such-mode", PrepareInBackground: true}); err == nil {
		t.Fatal("expected error for invalid explicit mode against cached external ACP modes")
	}
}

func TestDeleteCancelsExternalACPPrepare(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir(), noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	h.SetAgents([]AgentDef{{ID: "agy", Command: []string{"agy", "acp"}}})
	a := &preparingAgent{
		fakeAgent: fakeAgent{silent: true, release: make(chan struct{}), finished: make(chan string, 1)},
		started:   make(chan acp.NewSessionRequest, 1),
		ready:     make(chan struct{}),
		modes:     externalModes(),
	}
	close(a.release)
	host, err := agenthost.StartInProc(t.Context(), a, &agentHandler{h: h, agent: "agy"}, h.log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)
	h.mu.Lock()
	h.hosts["agy"] = host
	h.mu.Unlock()

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	s, err := h.Create(ctx, CreateOptions{Agent: "agy", Cwd: t.TempDir(), PrepareInBackground: true})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-a.started:
	case <-ctx.Done():
		t.Fatal("background prepare did not start")
	}
	// Delete should cancel the blocked background NewSession rather than hanging on attachMu.
	if err := h.Delete(ctx, s.ID()); err != nil {
		t.Fatal(err)
	}
}
