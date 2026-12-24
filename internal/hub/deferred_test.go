package hub

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/chatlog"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

// fakeAgent: just enough of an agent for a turn that runs until released, and steers.
type fakeAgent struct {
	acp.Agent // unused methods panic
	commands  bool
	hold      bool // answer steers with hold (a turn that can't take one, like Codex's compact turn)

	conn       *acp.AgentSideConnection
	mu         sync.Mutex
	resumes    []acp.ResumeSessionRequest
	closes     []acp.SessionId
	prompts    []string
	steers     []string
	release    chan struct{}
	finished   chan string
	forkBefore string              // the last MethodFork's Before
	forkExact  bool                // and its Exact
	renames    []string            // MethodRename's titles
	onRename   func(title string)  // before it answers
	silent     bool                // the first turn says nothing (Escape rolls it back)
	stopDelay  time.Duration       // how long the first turn takes to stop after Cancel (a claude still starting up)
	started    chan struct{}       // the first prompt reached the agent (nil = not reported)
	rewinds    []string            // MethodRewind's message ids
	updates    []acp.SessionUpdate // extra updates sent in the first prompt
	// active counts the prompts it is answering. A steer with none answers promptRequired, as the real adapters do
	// (claude's session.steer, codex, native): one that took it as injected lost a message sent the moment a turn
	// ended, which the hub logged as a steer and never sent (TestVoiceTurnsRideAlong failed at random under load).
	active int
}

func (f *fakeAgent) SetConn(c *acp.AgentSideConnection) { f.conn = c }
func (f *fakeAgent) Close()                             {}

func (f *fakeAgent) Initialize(ctx context.Context, p acp.InitializeRequest) (acp.InitializeResponse, error) {
	return acp.InitializeResponse{ProtocolVersion: acp.ProtocolVersionNumber,
		Meta: map[string]any{"steering": map[string]any{"supported": true, "commands": f.commands}}}, nil
}

func (f *fakeAgent) ResumeSession(ctx context.Context, p acp.ResumeSessionRequest) (acp.ResumeSessionResponse, error) {
	f.mu.Lock()
	f.resumes = append(f.resumes, p)
	f.mu.Unlock()
	return acp.ResumeSessionResponse{}, nil
}

func (f *fakeAgent) CloseSession(_ context.Context, p acp.CloseSessionRequest) (acp.CloseSessionResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closes = append(f.closes, p.SessionId)
	return acp.CloseSessionResponse{}, nil
}

func (f *fakeAgent) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	t := contentText(mustRaw(p.Prompt))
	f.mu.Lock()
	f.prompts = append(f.prompts, t)
	first := len(f.prompts) == 1
	f.active++
	f.mu.Unlock()
	// The turn is over for steers before the hub hears it ended, as with a real agent
	done := func() {
		f.mu.Lock()
		f.active--
		f.mu.Unlock()
	}
	if first {
		// say something first: a turn the agent already answered in (Escape takes back only what's queued)
		if !f.silent {
			_ = f.conn.SessionUpdate(ctx, acp.SessionNotification{SessionId: p.SessionId, Update: acp.UpdateAgentMessageText("on it")})
		}
		for _, u := range f.updates {
			_ = f.conn.SessionUpdate(ctx, acp.SessionNotification{SessionId: p.SessionId, Update: u})
		}
		if f.started != nil {
			close(f.started)
		}
		<-f.release
		if f.stopDelay > 0 { // still talking while it winds down: none of this may reach the log
			_ = f.conn.SessionUpdate(ctx, acp.SessionNotification{SessionId: p.SessionId, Update: acp.UpdateAgentMessageText("late")})
			done()
			return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
		}
	}
	done()
	f.finished <- t
	return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
}

func (f *fakeAgent) Cancel(ctx context.Context, p acp.CancelNotification) error {
	if f.stopDelay > 0 {
		go func() {
			time.Sleep(f.stopDelay)
			close(f.release)
		}()
		return nil
	}
	select {
	case <-f.release:
	default:
		close(f.release)
	}
	return nil
}

func (f *fakeAgent) HandleExtensionMethod(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case acpx.MethodSteer:
		var p acpx.SteerRequest
		_ = json.Unmarshal(params, &p)
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.active == 0 {
			return acpx.SteerResponse{Outcome: acpx.SteerPromptRequired}, nil
		}
		if f.hold {
			return acpx.SteerResponse{Outcome: acpx.SteerHold}, nil
		}
		f.steers = append(f.steers, contentText(mustRaw(p.Prompt)))
		return acpx.SteerResponse{Outcome: acpx.SteerInjected}, nil
	case acpx.MethodWithdraw:
		return acpx.WithdrawResponse{}, nil
	case acpx.MethodRewind:
		var p acpx.RewindRequest
		_ = json.Unmarshal(params, &p)
		f.mu.Lock()
		f.rewinds = append(f.rewinds, p.MessageId)
		f.mu.Unlock()
		return acpx.RewindResponse{}, nil
	case acpx.MethodRename:
		var p acpx.RenameRequest
		_ = json.Unmarshal(params, &p)
		f.mu.Lock()
		f.renames = append(f.renames, p.Title)
		f.mu.Unlock()
		if f.onRename != nil {
			f.onRename(p.Title)
		}
		_ = f.conn.SessionUpdate(ctx, acp.SessionNotification{SessionId: p.SessionId, Update: acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{
			Title: &p.Title, Meta: acpx.Meta(map[string]any{"renamed": true})}}})
		return map[string]any{}, nil
	case acpx.MethodFork:
		var p acpx.ForkRequest
		_ = json.Unmarshal(params, &p)
		f.mu.Lock()
		f.forkBefore, f.forkExact = p.Before, p.Exact
		f.mu.Unlock()
		return acpx.ForkResponse{SessionId: p.SessionId + "-fork"}, nil
	}
	return nil, acp.NewMethodNotFound(method)
}

func mustRaw(blocks []acp.ContentBlock) []json.RawMessage {
	var out []json.RawMessage
	for _, b := range blocks {
		j, _ := json.Marshal(b)
		out = append(out, j)
	}
	return out
}

func startFake(t *testing.T, commands bool) (*Session, *fakeAgent) {
	t.Helper()
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeAgent{commands: commands, release: make(chan struct{}), finished: make(chan string, 4)}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	c, err := agenthost.StartInProc(context.Background(), f, &agentHandler{h: h, agent: "fake"}, log)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close(); h.Close() })
	h.mu.Lock()
	h.hosts["fake"] = c
	h.mu.Unlock()
	s := newSession(h, Record{ID: "tab", Agent: "fake", Cwd: t.TempDir(), AgentSessionID: "a1"})
	s.commands = []acp.AvailableCommand{{Name: "compact"}, {Name: "rename", Meta: map[string]any{"midTurn": true}}}
	h.register(s)
	return s, f
}

func send(t *testing.T, s *Session, text string) SendResult {
	t.Helper()
	r, err := s.Send(context.Background(), []acp.ContentBlock{acp.TextBlock(text)}, "")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func waitPrompt(t *testing.T, f *fakeAgent) string {
	t.Helper()
	select {
	case p := <-f.finished:
		return p
	case <-time.After(5 * time.Second):
		t.Fatal("no turn finished")
		return ""
	}
}

// waitAnswer: the agent's "on it" is in the log.
func waitAnswer(t *testing.T, s *Session) {
	t.Helper()
	for i := 0; i < 200; i++ {
		for _, e := range s.Events() {
			if e.Kind == EvUpdate {
				return
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("no answer")
}

func waitIdle(t *testing.T, s *Session) {
	t.Helper()
	for i := 0; i < 200; i++ {
		s.mu.Lock()
		r := s.running
		s.mu.Unlock()
		if !r {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("still running")
}

// A slash command sent mid-turn to an agent that reads commands only from a prompt waits for the turn to end, then
// goes as a turn of its own; text and midTurn commands still go in as steers.
func TestDeferredCommand(t *testing.T) {
	s, f := startFake(t, false)
	send(t, s, "work")
	if r := send(t, s, "/compact keep the plan"); !r.Steered {
		t.Fatal("held command should report steered")
	}
	send(t, s, "/rename x")
	send(t, s, "and this")
	f.mu.Lock()
	steers := append([]string(nil), f.steers...)
	f.mu.Unlock()
	if !eq(steers, []string{"/rename x", "and this"}) {
		t.Fatalf("steers %q", steers)
	}
	close(f.release)
	if p := waitPrompt(t, f); p != "work" {
		t.Fatalf("first turn %q", p)
	}
	if p := waitPrompt(t, f); p != "/compact keep the plan" {
		t.Fatalf("held command ran as %q", p)
	}
	waitIdle(t, s)
	evs := s.Events()
	if got := texts(evs); !eq(got, []string{"work", "/rename x", "and this", "/compact keep the plan"}) {
		t.Fatalf("log %q", got)
	}
	// the file says the same (the queued copy was rewritten away while the agent kept writing)
	s.flush(true)
	disk, err := chatlog.ReadFile(s.lf.Path)
	if err != nil {
		t.Fatal(err)
	}
	if got := texts(disk); !eq(got, []string{"work", "/rename x", "and this", "/compact keep the plan"}) {
		t.Fatalf("log file %q", got)
	}
	if len(disk) != len(s.Events()) {
		t.Fatalf("file has %d events, memory %d", len(disk), len(s.Events()))
	}
	for _, e := range evs {
		if e.Kind == EvUser && contentText(e.Content) == "/compact keep the plan" && e.Steer {
			t.Fatal("the command is logged again as a turn of its own, not a steer")
		}
	}
}

// A message the running turn can't take (the agent answers hold: Codex mid-/compact) waits for the turn to end, then
// goes as a turn of its own. It used to come back as an error and was lost.
func TestSteerHold(t *testing.T) {
	s, f := startFake(t, false)
	f.hold = true
	send(t, s, "/compact")
	if r := send(t, s, "update the layout"); !r.Steered {
		t.Fatal("held message should report steered")
	}
	close(f.release)
	if p := waitPrompt(t, f); p != "/compact" {
		t.Fatalf("first turn %q", p)
	}
	if p := waitPrompt(t, f); p != "update the layout" {
		t.Fatalf("held message ran as %q", p)
	}
	waitIdle(t, s)
	if got := texts(s.Events()); !eq(got, []string{"/compact", "update the layout"}) {
		t.Fatalf("log %q", got)
	}
}

// Stopping takes a held command back into the composer like any queued steer; it doesn't run afterwards.
func TestDeferredCommandEscape(t *testing.T) {
	s, f := startFake(t, false)
	send(t, s, "work")
	waitAnswer(t, s)
	send(t, s, "/compact")
	res, err := s.Escape(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got := contentText(res.Content); got != "/compact" {
		t.Fatalf("taken back %q", got)
	}
	waitPrompt(t, f)
	waitIdle(t, s)
	time.Sleep(100 * time.Millisecond)
	f.mu.Lock()
	n := len(f.prompts)
	f.mu.Unlock()
	if n != 1 {
		t.Fatalf("%d prompts, the withdrawn command ran", n)
	}
}

// Withdraw (the queued row's button, ↑) takes a held command back without the agent.
func TestDeferredCommandWithdraw(t *testing.T) {
	s, f := startFake(t, false)
	send(t, s, "work")
	r := send(t, s, "/compact")
	held := false
	for _, e := range s.Events() {
		held = held || (e.Kind == EvUser && e.MessageID == r.MessageID && e.Steer && e.Held)
	}
	if !held {
		t.Fatal("the held command isn't marked held (the UI offers Send now on it)")
	}
	res, err := s.Withdraw(context.Background(), r.MessageID)
	if err != nil || res.Withdrawn != 1 {
		t.Fatalf("withdraw: %v %+v", err, res)
	}
	close(f.release)
	waitPrompt(t, f)
	waitIdle(t, s)
	time.Sleep(100 * time.Millisecond)
	if got := texts(s.Events()); !eq(got, []string{"work"}) {
		t.Fatalf("log %q", got)
	}
}

// An agent that handles commands in steers (Claude Code) gets them as steers.
func TestSteerCommandsAgent(t *testing.T) {
	s, f := startFake(t, true)
	send(t, s, "work")
	send(t, s, "/compact")
	f.mu.Lock()
	steers := append([]string(nil), f.steers...)
	f.mu.Unlock()
	if !eq(steers, []string{"/compact"}) {
		t.Fatalf("steers %q", steers)
	}
	close(f.release)
	waitPrompt(t, f)
	waitIdle(t, s)
}

// Naming a session here names the agent's too, and the agent's word of it doesn't undo a name given meanwhile.
func TestRenameReachesAgent(t *testing.T) {
	s, f := startFake(t, false)
	f.onRename = func(title string) {
		if title == "A" {
			s.Rename("B", false) // the person again, before the agent has told A back
		}
	}
	s.Rename("A", false) // "fake" isn't a built-in agent: not pushed by itself
	s.pushTitle()
	time.Sleep(50 * time.Millisecond) // the echo comes on its own
	if got := s.Summary().Title; got != "B" {
		t.Fatalf("after the echo of A: %q", got)
	}
	s.pushTitle()
	time.Sleep(50 * time.Millisecond)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rec.Title != "B" || s.rec.AgentTitle != "B" || len(f.renames) != 2 || f.renames[1] != "B" {
		t.Fatalf("%q %q %v", s.rec.Title, s.rec.AgentTitle, f.renames)
	}
}
