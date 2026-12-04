package hub

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

// agyAgent steers like `agy acp` (measured 1.5.24): a session/prompt while one runs ends the running one with
// end_turn at once, and the new one carries the turn on until the work is done.
type agyAgent struct {
	acp.Agent // unused methods panic
	conn      *acp.AgentSideConnection
	mu        sync.Mutex
	prompts   []string
	cur       chan struct{} // closed to end the running prompt
	done      chan struct{} // closed to let the latest prompt finish
}

func (f *agyAgent) SetConn(c *acp.AgentSideConnection) { f.conn = c }
func (f *agyAgent) Close()                             {}
func (f *agyAgent) Initialize(ctx context.Context, p acp.InitializeRequest) (acp.InitializeResponse, error) {
	return acp.InitializeResponse{ProtocolVersion: acp.ProtocolVersionNumber,
		AgentInfo: &acp.Implementation{Name: "Antigravity ACP Server", Version: "1.5.24"}}, nil
}
func (f *agyAgent) ResumeSession(ctx context.Context, p acp.ResumeSessionRequest) (acp.ResumeSessionResponse, error) {
	return acp.ResumeSessionResponse{}, nil
}
func (f *agyAgent) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	mine := make(chan struct{})
	f.mu.Lock()
	f.prompts = append(f.prompts, contentText(mustRaw(p.Prompt)))
	if f.cur != nil {
		close(f.cur)
	}
	f.cur = mine
	f.mu.Unlock()
	_ = f.conn.SessionUpdate(ctx, acp.SessionNotification{SessionId: p.SessionId, Update: acp.UpdateAgentMessageText("working")})
	select {
	case <-mine: // superseded
	case <-f.done:
	}
	return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
}
func (f *agyAgent) Cancel(ctx context.Context, p acp.CancelNotification) error { return nil }

// A message mid-turn to agy goes as a second session/prompt, and the turn doesn't end when the first one answers.
func TestPromptSteer(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	f := &agyAgent{done: make(chan struct{})}
	c, err := agenthost.StartInProc(context.Background(), f, &agentHandler{h: h, agent: "fake"}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close(); h.Close() })
	h.mu.Lock()
	h.hosts["fake"] = c
	h.mu.Unlock()
	s := newSession(h, Record{ID: "tab", Agent: "fake", Cwd: t.TempDir(), AgentSessionID: "a1"})
	h.register(s)

	first := send(t, s, "work")
	waitN := func(n int) {
		for i := 0; i < 200; i++ {
			f.mu.Lock()
			got := len(f.prompts)
			f.mu.Unlock()
			if got >= n {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("agent got fewer than %d prompts", n)
	}
	waitN(1)
	if r := send(t, s, "also this"); !r.Steered {
		t.Fatal("mid-turn message should be a steer")
	}
	waitN(2)
	time.Sleep(100 * time.Millisecond) // the first prompt has answered end_turn by now
	s.mu.Lock()
	running := s.running
	s.mu.Unlock()
	if !running {
		t.Fatal("the turn ended when the superseded prompt answered")
	}
	close(f.done)
	waitIdle(t, s)
	var ends []string
	for _, e := range s.Events() {
		if e.Kind == EvTurnEnd {
			ends = append(ends, e.MessageID)
		}
		if e.Kind == EvUser && contentText(e.Content) == "also this" && !e.Steer {
			t.Fatal("the mid-turn message isn't logged as a steer")
		}
	}
	if len(ends) != 1 || ends[0] != first.MessageID {
		t.Fatalf("turn ends %q, want one for %s", ends, first.MessageID)
	}
}
