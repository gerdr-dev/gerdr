package server

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/coder/acp-go-sdk"
)

// Pausing a project (the rail's "Pause", `gerdr project pause`): nothing that would wake an agent there without the
// person runs until it's resumed, so a project left alone doesn't spend tokens. The flag is the project's entry in
// layout.json ("paused": true on its space), so every window and device shows it and the CLI sets it like the icon.
//
// Two halves hold the wakes:
//   - the project's panels' schedules, triggers and streams wait (work/pause.go): the secretary's incoming messages,
//     wait_for timing out, compacting conversations, the stuck-task check — all panel code;
//   - messages Gerdr itself sends a session of the project are held here (sendAuto): reports to a coordinator,
//     event watches (`gerdr event watch`), waits (`gerdr wait`) firing. They go on resume, joined per sender, in the
//     order they came.
//
// What a person sends still goes, and turns running when it's paused run on (stopping them is the Stop button's job).
// Held messages live in memory: a restart while paused drops them, as it drops pending reports.

// heldMsgs: messages waiting for their session's project to be resumed, by session.
type heldMsgs struct {
	mu  sync.Mutex
	by  map[string][]heldMsg
	ids []string // sessions in the order their first message was held
	// send: tests, instead of messaging the session
	send func(id, text, from string) error
}

type heldMsg struct{ text, from string }

// PausedSpaces: the projects layout.json marks paused (raw as stored, or wrapped in {"data": …}).
func PausedSpaces(raw json.RawMessage) map[string]bool {
	type sp struct {
		ID     string `json:"id"`
		Paused bool   `json:"paused"`
	}
	var l struct {
		Spaces []sp `json:"spaces"`
		Data   struct {
			Spaces []sp `json:"spaces"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw, &l)
	out := map[string]bool{}
	for _, s := range append(l.Data.Spaces, l.Spaces...) {
		if s.Paused && s.ID != "" {
			out[s.ID] = true
		}
	}
	return out
}

func (s *Server) pausedSpaces() map[string]bool {
	if s.Layout == nil {
		return nil
	}
	return PausedSpaces(s.Layout.Get())
}

// spacePaused: is project (a space id; "" is the default one) paused?
func (s *Server) spacePaused(project string) bool {
	if project == "" {
		project = DefaultSpace
	}
	return s.pausedSpaces()[project]
}

// sessionPaused: does session id belong to a paused project? Where it belongs: the pane showing it, else the panel it
// works for (a board's worker runs in a repo, in no pane), else the Work directory it runs in.
func (s *Server) sessionPaused(id string) bool {
	paused := s.pausedSpaces()
	if len(paused) == 0 || id == "" {
		return false
	}
	panes := SessionSpaces(s.LayoutAll())
	if sp, ok := panes[id]; ok {
		return paused[sp]
	}
	if sp, ok := s.panelSpace(id); ok {
		return paused[sp]
	}
	sp, ok := s.sessionSpace(panes, id)
	return ok && paused[sp]
}

// sendAuto sends a session a message no person typed (a report, an event, a wait firing), or holds it while its
// project is paused. from is the session it's on behalf of, "" for Gerdr.
func (s *Server) sendAuto(id, text, from string) error {
	if s.sessionPaused(id) {
		s.held.mu.Lock()
		if s.held.by == nil {
			s.held.by = map[string][]heldMsg{}
		}
		if len(s.held.by[id]) == 0 {
			s.held.ids = append(s.held.ids, id)
		}
		s.held.by[id] = append(s.held.by[id], heldMsg{text, from})
		s.held.mu.Unlock()
		return nil
	}
	if s.held.send != nil {
		return s.held.send(id, text, from)
	}
	sess, err := s.Hub.Session(id)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	_, err = sess.SendFrom(ctx, []acp.ContentBlock{acp.TextBlock(text)}, "", from, false)
	return err
}

// releaseHeld delivers held messages once their project is resumed (looked at every couple of seconds, like the
// panels' held runs). A session gone meanwhile takes its messages with it.
func (s *Server) releaseHeld() {
	for {
		time.Sleep(2 * time.Second)
		s.releaseNow()
	}
}

func (s *Server) releaseNow() {
	s.held.mu.Lock()
	ids := append([]string(nil), s.held.ids...)
	s.held.mu.Unlock()
	for _, id := range ids {
		if s.sessionPaused(id) {
			continue
		}
		s.held.mu.Lock()
		msgs := s.held.by[id]
		delete(s.held.by, id)
		for i, x := range s.held.ids {
			if x == id {
				s.held.ids = append(s.held.ids[:i:i], s.held.ids[i+1:]...)
				break
			}
		}
		s.held.mu.Unlock()
		for _, m := range joinHeld(msgs) {
			if err := s.sendAuto(id, m.text, m.from); err != nil && s.Log != nil {
				s.Log.Warn("pause: held message not delivered", "session", id, "err", err)
			}
		}
	}
}

// joinHeld folds consecutive messages from the same sender into one: what piled up while paused costs one turn per
// sender on resume, not one per message.
func joinHeld(msgs []heldMsg) []heldMsg {
	var out []heldMsg
	for _, m := range msgs {
		if n := len(out); n > 0 && out[n-1].from == m.from {
			out[n-1].text = strings.TrimSpace(out[n-1].text) + "\n\n---\n\n" + m.text
			continue
		}
		out = append(out, m)
	}
	return out
}
