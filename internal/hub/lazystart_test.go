package hub

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

type newRecorder struct {
	fakeAgent
	meta map[string]any
}

func (a *newRecorder) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	a.meta = p.Meta
	return acp.NewSessionResponse{SessionId: "n1"}, nil
}

// A panel carrying a conversation on (importing many at once) asks for no process ahead; a person's switch of agents
// and a new conversation, spoken to next, do get one.
func TestLazyStartOnlyWhenCodeCarriesOn(t *testing.T) {
	for name, c := range map[string]struct {
		o    CreateOptions
		cont bool
		want bool
	}{
		"panel carries on": {CreateOptions{FromCLI: true}, true, true},
		"person switches":  {CreateOptions{}, true, false},
		"panel starts new": {CreateOptions{FromCLI: true}, false, false},
	} {
		t.Run(name, func(t *testing.T) {
			src, _ := startFake(t, false)
			h := src.h
			src.emit(msg("u1", "hi"))
			src.emit(&Event{Kind: EvTurnEnd, MessageID: "u1"})
			src.mu.Lock()
			src.rec.Agent = "other" // a person can only switch to another agent
			src.mu.Unlock()
			f := &newRecorder{}
			host, err := agenthost.StartInProc(context.Background(), f, &agentHandler{h: h, agent: "claude"}, slog.New(slog.NewTextHandler(io.Discard, nil)))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { host.Close() })
			h.mu.Lock()
			h.hosts["claude"] = host
			h.mu.Unlock()
			c.o.Agent, c.o.Cwd = "claude", t.TempDir()
			if c.cont {
				c.o.ContinueFrom = src.ID()
			}
			if _, err := h.Create(context.Background(), c.o); err != nil {
				t.Fatal(err)
			}
			if v, _ := acpx.GetMeta(f.meta, acpx.MetaLazyStart); (v == true) != c.want {
				t.Fatalf("lazyStart = %v, want %v", v, c.want)
			}
		})
	}
}
