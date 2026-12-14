package hub

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// ReplySummary holds the agent's reply after the last user message, cached on Session so callers like
// ctx.sessions.get and GET /api/sessions/{id}/reply don't have to reload unloaded .jsonl logs into memory.
type ReplySummary struct {
	Reply      string // all main-agent text stretches since the last EvUser (plus abnormal turn_end line), joined by "\n\n"
	FinalReply string // the last stretch (after the last tool call), keeping the preceding text too if the last line is an error/abnormal stop
	LastPart   string // the very last part of Reply (used by GET /api/sessions/{id}/reply's "final" field)
	StopReason string // last turn_end's StopReason since the last EvUser
}

// LastReply returns the cached ReplySummary without loading the full session log into s.events.
func (s *Session) LastReply() ReplySummary {
	loc := i18n.Current()
	s.mu.Lock()
	if s.replyValid && s.replyLocale == loc {
		out := s.replyCache
		s.mu.Unlock()
		return out
	}
	if s.loaded {
		out := ReplyFromEvents(s.events)
		s.replyCache, s.replyValid, s.replyLocale = out, true, loc
		s.mu.Unlock()
		return out
	}
	path := s.lf.Path
	seq := s.lastSeq
	s.mu.Unlock()

	out := readReplyFromLog(path)

	s.mu.Lock()
	if !s.loaded && s.lastSeq == seq {
		s.replyCache, s.replyValid, s.replyLocale = out, true, loc
	}
	s.mu.Unlock()
	return out
}

type replyAcc struct {
	parts        []string
	cur          strings.Builder
	endedAbnorm  bool
	stopReason   string
}

func (a *replyAcc) reset() {
	a.parts = a.parts[:0]
	a.cur.Reset()
	a.endedAbnorm = false
	a.stopReason = ""
}

func (a *replyAcc) flush() {
	if t := strings.TrimSpace(a.cur.String()); t != "" {
		a.parts = append(a.parts, t)
	}
	a.cur.Reset()
}

func (a *replyAcc) addUpdate(raw json.RawMessage) {
	if !bytes.Contains(raw, []byte(`"agent_message_chunk"`)) && !bytes.Contains(raw, []byte(`"tool_call"`)) {
		return
	}
	kind, text := extractAgentChunk(raw)
	switch kind {
	case "agent_message_chunk":
		a.cur.WriteString(text)
	case "tool_call":
		a.flush() // text before and after a tool call are separate paragraphs
	}
}

func (a *replyAcc) addTurnEnd(stopReason, errText string) {
	a.flush()
	a.stopReason = stopReason
	a.endedAbnorm = errText != "" || (stopReason != "" && stopReason != "end_turn")
	if errText != "" {
		a.parts = append(a.parts, i18n.S("出错：", "Error: ")+errText)
	} else if stopReason != "" && stopReason != "end_turn" {
		a.parts = append(a.parts, i18n.S("这一轮结束：", "Turn ended: ")+stopReason)
	}
}

func (a *replyAcc) finish() ReplySummary {
	a.flush()
	out := ReplySummary{StopReason: a.stopReason}
	n := len(a.parts)
	if n == 0 {
		return out
	}
	out.Reply = strings.Join(a.parts, "\n\n")
	out.LastPart = a.parts[n-1]
	if a.endedAbnorm && n > 1 {
		out.FinalReply = a.parts[n-2] + "\n\n" + a.parts[n-1]
	} else {
		out.FinalReply = a.parts[n-1]
	}
	return out
}

// ReplyPartsAfter returns the main-agent text paragraphs (and abnormal turn_end lines) after the last EvUser
// and after seq (when seq > 0).
func ReplyPartsAfter(evs []*Event, seq int64) []string {
	from := 0
	for i, e := range evs {
		if e.Kind == EvUser || (seq > 0 && e.Seq <= seq) {
			from = i + 1
		}
	}
	var acc replyAcc
	for _, e := range evs[from:] {
		switch e.Kind {
		case EvUpdate:
			acc.addUpdate(e.Update)
		case EvAsk, EvPermission:
			acc.flush() // Interactions may come from hidden tools, with no separate tool_call event.
		case EvTurnEnd:
			acc.addTurnEnd(e.StopReason, e.Error)
		}
	}
	acc.flush()
	return acc.parts
}

// ReplyFromEvents computes ReplySummary from an in-memory event slice.
func ReplyFromEvents(evs []*Event) ReplySummary {
	from := 0
	for i, e := range evs {
		if e.Kind == EvUser {
			from = i + 1
		}
	}
	var acc replyAcc
	for _, e := range evs[from:] {
		switch e.Kind {
		case EvUpdate:
			acc.addUpdate(e.Update)
		case EvAsk, EvPermission:
			acc.flush()
		case EvTurnEnd:
			acc.addTurnEnd(e.StopReason, e.Error)
		}
	}
	return acc.finish()
}

// readReplyFromLog streams a .jsonl session log and extracts only the ReplySummary after the last EvUser,
// without keeping any Event structs in memory.
func readReplyFromLog(path string) ReplySummary {
	f, err := os.Open(path)
	if err != nil {
		return ReplySummary{}
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64<<10), 128<<20)
	var acc replyAcc
	for sc.Scan() {
		line := sc.Bytes()
		// Fast-path: skip lines that cannot affect the reply (e.g. tool_call_update, images, metadata).
		if !bytes.Contains(line, []byte(`"user"`)) &&
			!bytes.Contains(line, []byte(`"agent_message_chunk"`)) &&
			!bytes.Contains(line, []byte(`"tool_call"`)) &&
			!bytes.Contains(line, []byte(`"ask"`)) &&
			!bytes.Contains(line, []byte(`"permission"`)) &&
			!bytes.Contains(line, []byte(`"turn_end"`)) {
			continue
		}
		var e struct {
			Kind       string          `json:"kind"`
			StopReason string          `json:"stopReason"`
			Error      string          `json:"error"`
			Update     json.RawMessage `json:"update"`
		}
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		switch e.Kind {
		case EvUser:
			acc.reset()
		case EvUpdate:
			acc.addUpdate(e.Update)
		case EvAsk, EvPermission:
			acc.flush()
		case EvTurnEnd:
			acc.addTurnEnd(e.StopReason, e.Error)
		}
	}
	return acc.finish()
}
