package claude

import (
	"context"
	"encoding/json"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
)

// askCompactAt asks the running claude at how many tokens it compacts the context by itself, and passes it on for the
// context details. Asked, not worked out from autoCompactWindow in settings.json: the environment, the model's window
// and a margin of claude's own go into it (set to 800000, it compacts at 767000), and differ between versions. It
// costs no request to the model. A claude too old to know the question answers with an error: nothing is shown.
func (s *session) askCompactAt(ctx context.Context, pr *proc) {
	s.mu.Lock()
	s.compactOf = pr
	s.mu.Unlock()
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	raw, err := pr.control(cctx, map[string]any{"subtype": "get_context_usage", "detail": "summary"})
	if err != nil {
		return
	}
	at, set, ok := compactAt(raw)
	if !ok {
		return
	}
	s.update(ctx, acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.CompactAt(at, set)}})
}

// compactAt reads a get_context_usage answer: where it compacts (0: auto-compact is off), and the size a person set
// for it, when one did.
func compactAt(raw json.RawMessage) (at, set int, ok bool) {
	var r struct {
		Enabled   *bool  `json:"isAutoCompactEnabled"`
		Threshold int    `json:"autoCompactThreshold"`
		Max       int    `json:"maxTokens"` // the window it goes by: the one set, or the model's
		Source    string `json:"autocompactSource"`
	}
	if json.Unmarshal(raw, &r) != nil || r.Enabled == nil {
		return 0, 0, false
	}
	if !*r.Enabled || r.Threshold <= 0 {
		return 0, 0, true
	}
	if (r.Source == "settings" || r.Source == "env") && r.Max != r.Threshold {
		set = r.Max
	}
	return r.Threshold, set, true
}
