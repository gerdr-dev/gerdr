package hub

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"strings"
)

// Conversation returns the user's messages and the agent's text in order (the last `last` of them, or all when last <= 0).
// When the session is unloaded, it streams the .jsonl log without loading full events into s.events, so bulk callers
// (e.g. panel ctx.sessions.read loops) don't blow past loadedBudget.
func (s *Session) Conversation(last int) []map[string]any {
	s.mu.Lock()
	if s.loaded {
		evs := append([]*Event(nil), s.events...)
		s.mu.Unlock()
		return ConversationFromEvents(evs, last)
	}
	path := s.lf.Path
	s.mu.Unlock()
	return readConversationFromLog(path, last)
}

// ConversationFromEvents extracts the conversation from an in-memory event slice.
// When last > 0, it reads only from the last-th user message back, widening until it holds enough.
func ConversationFromEvents(evs []*Event, last int) []map[string]any {
	if last <= 0 {
		return conversationAll(evs, 0)
	}
	for users := last; ; users *= 2 {
		start, n := 0, 0
		for i := len(evs) - 1; i >= 0; i-- {
			if evs[i].Kind == EvUser {
				if n++; n == users {
					start = i
					break
				}
			}
		}
		if n < users || start == 0 {
			return conversationAll(evs, last)
		}
		if out := conversationAll(evs[start:], last); len(out) >= last {
			return out
		}
	}
}

type convAcc struct {
	out     []map[string]any
	cur     *strings.Builder
	at      int64
	gap     bool
	voiceAt map[string]int
}

func newConvAcc() convAcc {
	return convAcc{out: []map[string]any{}, voiceAt: map[string]int{}}
}

func (a *convAcc) flush() {
	if a.cur != nil {
		if t := strings.TrimSpace(a.cur.String()); t != "" {
			a.out = append(a.out, map[string]any{"role": "agent", "text": t, "at": a.at})
		}
	}
	a.cur, a.gap = nil, false
}

func (a *convAcc) addUserTexts(parts []string, ts int64, from string) {
	a.flush()
	if len(parts) == 0 {
		return
	}
	m := map[string]any{"role": "user", "text": strings.Join(parts, "\n"), "at": ts}
	if from != "" {
		m["from"] = from
	}
	a.out = append(a.out, m)
}

func (a *convAcc) addUpdate(raw json.RawMessage, ts int64) {
	if !bytes.Contains(raw, []byte(`"agent_message_chunk"`)) && !bytes.Contains(raw, []byte(`"tool_call"`)) {
		return
	}
	kind, text := extractAgentChunk(raw)
	switch kind {
	case "agent_message_chunk":
		if a.cur == nil {
			a.cur, a.at = &strings.Builder{}, ts
		} else if a.gap {
			a.cur.WriteString("\n\n")
		}
		a.gap = false
		a.cur.WriteString(text)
	case "tool_call":
		a.gap = a.cur != nil
	}
}

func (a *convAcc) addVoiceTurn(role, text, turn string, ts int64) {
	a.flush()
	r := "user"
	if role == "assistant" {
		r = "agent"
	}
	if i, ok := a.voiceAt[turn]; ok {
		a.out[i]["text"] = text
		return
	}
	a.voiceAt[turn] = len(a.out)
	a.out = append(a.out, map[string]any{"role": r, "text": text, "at": ts, "voice": true})
}

func (a *convAcc) finish(last int) []map[string]any {
	a.flush()
	if last > 0 && len(a.out) > last {
		return a.out[len(a.out)-last:]
	}
	return a.out
}

func conversationAll(evs []*Event, last int) []map[string]any {
	acc := newConvAcc()
	for _, e := range evs {
		switch e.Kind {
		case EvUser:
			var parts []string
			for _, raw := range e.Content {
				var b struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}
				if json.Unmarshal(raw, &b) == nil && b.Type == "text" && strings.TrimSpace(b.Text) != "" && !IsImageLabel(b.Text) && !IsInjected(b.Text) {
					parts = append(parts, b.Text)
				}
			}
			acc.addUserTexts(parts, e.TS, e.From)
		case EvUpdate:
			acc.addUpdate(e.Update, e.TS)
		case EvVoiceTurn:
			acc.addVoiceTurn(e.Role, e.Text, e.Turn, e.TS)
		case EvTurnEnd:
			acc.flush()
		}
	}
	return acc.finish(last)
}

func readConversationFromLog(path string, last int) []map[string]any {
	acc := newConvAcc()
	f, err := os.Open(path)
	if err != nil {
		return acc.out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64<<10), 128<<20)
	for sc.Scan() {
		line := sc.Bytes()
		// Fast-path: skip lines that cannot contribute to conversation text (e.g. tool_call_update, usage, shell_done).
		if !bytes.Contains(line, []byte(`"user"`)) &&
			!bytes.Contains(line, []byte(`"agent_message_chunk"`)) &&
			!bytes.Contains(line, []byte(`"tool_call"`)) &&
			!bytes.Contains(line, []byte(`"voice_turn"`)) &&
			!bytes.Contains(line, []byte(`"turn_end"`)) {
			continue
		}
		var e struct {
			TS      int64  `json:"ts"`
			Kind    string `json:"kind"`
			From    string `json:"from"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			Update json.RawMessage `json:"update"`
			Role   string          `json:"role"`
			Text   string          `json:"text"`
			Turn   string          `json:"turn"`
		}
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		switch e.Kind {
		case EvUser:
			var parts []string
			for _, b := range e.Content {
				if b.Type == "text" && strings.TrimSpace(b.Text) != "" && !IsImageLabel(b.Text) && !IsInjected(b.Text) {
					parts = append(parts, b.Text)
				}
			}
			acc.addUserTexts(parts, e.TS, e.From)
		case EvUpdate:
			acc.addUpdate(e.Update, e.TS)
		case EvVoiceTurn:
			acc.addVoiceTurn(e.Role, e.Text, e.Turn, e.TS)
		case EvTurnEnd:
			acc.flush()
		}
	}
	return acc.finish(last)
}
