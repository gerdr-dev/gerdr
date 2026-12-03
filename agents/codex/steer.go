package codex

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

type turnTail uint8

const (
	finalReply turnTail = iota + 1
	unansweredSteer
)

// Codex can accept a steer after deciding to end the turn. It records that input after the final
// reply but completes the turn without sampling again. Another model response clears this marker.
func (s *session) observeTurnTail(turnID string, raw json.RawMessage) {
	var item struct {
		Type  string `json:"type"`
		Phase string `json:"phase"`
	}
	_ = json.Unmarshal(raw, &item)
	s.mu.Lock()
	defer s.mu.Unlock()
	if turnID != s.turnID {
		return
	}
	switch {
	case item.Type == "agentMessage" && item.Phase == "final_answer":
		s.tail = finalReply
	case item.Type == "userMessage" && s.tail != 0:
		s.tail = unansweredSteer
	}
}

// Start sampling from the saved conversation. Empty input creates no user item, so the original message
// keeps its client ID and appears once in both Gerdr and Codex. Keep the ACP turn open through the response.
func (a *Agent) resumeSteer(s *session, previous string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	a.mu.Lock()
	rpc := a.rpc
	a.mu.Unlock()
	s.mu.Lock()
	current := s.resuming == previous
	cancelled := s.cancel
	s.mu.Unlock()
	if !current {
		return
	}
	var err error
	if !cancelled {
		if rpc == nil {
			err = errors.New("codex app-server connection closed")
		} else {
			var res turnResp
			err = rpc.Call(ctx, "turn/start", map[string]any{"threadId": s.id, "input": []userInput{}}, &res)
			if err == nil {
				if res.Turn.ID != "" && res.Turn.ID != previous {
					return // turn/started binds the new ID and handles any intervening cancellation
				}
				err = errors.New("turn/start did not start a new turn")
			}
		}
	}

	s.mu.Lock()
	if s.resuming != previous {
		s.mu.Unlock()
		return
	}
	cancelled = s.cancel || cancelled
	done, auto := s.endTurnLocked()
	s.mu.Unlock()
	result := turnResult{id: previous, status: "interrupted"}
	if !cancelled {
		msg := i18n.S("Codex 没能接着处理插话：", "Codex couldn't continue after the interjection: ") + err.Error()
		result.status, result.err = "failed", &turnError{Message: msg}
		if auto {
			a.send(context.Background(), s.id, acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Meta(map[string]any{
				"notice": msg, "noticeLevel": "error",
			})}})
		}
	}
	if done != nil {
		done <- result
	}
	if auto {
		a.autoEnd(context.Background(), s)
	}
}
