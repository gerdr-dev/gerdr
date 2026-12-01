package hub

import (
	"errors"
	"slices"
	"strings"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"

	"github.com/gerdr-dev/gerdr/chatlog"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Voice turns: the lines of a live voice call (the live-voice add-on), shown in the chat as they are said, one bubble
// per line like a phone assistant's voice mode, without the agent taking a turn on every line.
//
// Why: the add-on used to send the whole call as one "[voice call record]" message after hanging up: one big block,
// and nothing in the chat until the call ended. The person wanted the call in the chat as it happens, "you say a
// line, I say a line" (t203). A line is an event (EvVoiceTurn), not a message: a message starts a turn.
//
// Like `!` output (shell.go), the lines after the last user message ride in front of the next message the
// conversation gets, whoever sends it (the person typing, the add-on passing a request on, `gerdr session send`), as
// one block. Worked out from the log, not kept as state: a withdrawn or rewound message puts its lines back to
// "not delivered yet" by itself.

const EvVoiceTurn = chatlog.EvVoiceTurn

// voicePrefix starts the block. The chat skips it (the bubbles show the lines) or, replayed from the agent's own
// transcript, draws bubbles from it (ui transcript.ts, VOICE_CTX); titles and "what the person said" skip it
// (injectedText).
const voicePrefix = "<gerdr-voice>"

// VoiceTurn records one line of a call. turn is the line's id: the same id again replaces its text (a transcript the
// recogniser corrected, or a resend); the same text again is a no-op. Empty turn gets a fresh id.
//
// partial: the line is still being said, text is what's been recognised so far. The person wanted to read their
// words while saying them, like a call page's live captions; a bubble that only showed up once the sentence was
// over felt broken (t203 follow-up). The add-on sends one every ~300 ms, so they mustn't each be a log write:
//   - the first partial of a line is logged (no forced flush), so the bubble keeps its place in the log's order
//     — where it began, before the agent's reply or the request the call passed on — after a reload too;
//   - later partials only go out to the open chats (an event with a seq but not in the log): a chat that missed one
//     just shows less of the line until the next;
//   - the finished line (partial false) is logged and flushed, as before, and is the only text the agent gets
//     (pendingVoiceLocked skips a line still partial): half a sentence would read as the whole request.
//
// A partial for a line already finished is dropped (a throttled update that lost the race with the end).
func (s *Session) VoiceTurn(role, text, turn, call string, partial bool) error {
	role, text, turn, call = strings.TrimSpace(role), strings.TrimSpace(text), strings.TrimSpace(turn), strings.TrimSpace(call)
	if role != "user" && role != "assistant" {
		return errors.New(i18n.S("role 只能是 user 或 assistant", "role must be user or assistant"))
	}
	if text == "" {
		return errors.New(i18n.S("text 是空的", "text is empty"))
	}
	if turn == "" {
		turn = uuid.NewString()
	}
	s.mu.Lock()
	s.loadLocked()
	var last *Event
	for i := len(s.events) - 1; i >= 0; i-- {
		if e := s.events[i]; e.Kind == EvVoiceTurn && e.Turn == turn {
			last = e
			break
		}
	}
	s.mu.Unlock()
	switch {
	case last != nil && last.Text == text && last.Role == role && last.Partial == partial:
		return nil
	case partial && last != nil && !last.Partial:
		return nil
	case partial && last != nil:
		e := &Event{Seq: s.h.nextSeq(), TS: now(), Kind: EvVoiceTurn, Role: role, Text: text, Turn: turn, Call: call, Partial: true}
		s.h.broadcastEvents(s.rec.ID, []*Event{e}, false)
		return nil
	}
	s.emit(&Event{Kind: EvVoiceTurn, Role: role, Text: text, Turn: turn, Call: call, Partial: partial})
	if !partial {
		s.flush(true) // a call's lines are what the person reads back later; don't leave them only in memory
	}
	return nil
}

// pendingVoiceLocked: the call lines since the last user message, as one block for the agent (nil when none). A line
// whose text changed after that message counts again, with its new text; lines keep the order they were first said.
func (s *Session) pendingVoiceLocked() []acp.ContentBlock {
	s.loadLocked()
	last := -1
	for i := len(s.events) - 1; i >= 0; i-- {
		if e := s.events[i]; e.Kind == EvUser && !isCommandEvent(e) {
			last = i
			break
		}
	}
	type line struct {
		role, text string
		partial    bool
	}
	var order []string
	lines := map[string]*line{}
	for i := last + 1; i < len(s.events); i++ {
		e := s.events[i]
		if e.Kind != EvVoiceTurn {
			continue
		}
		if l := lines[e.Turn]; l != nil {
			l.role, l.text, l.partial = e.Role, e.Text, e.Partial
			continue
		}
		order = append(order, e.Turn)
		lines[e.Turn] = &line{e.Role, e.Text, e.Partial}
	}
	// A line still being said waits for its end: it goes with the message after that
	order = slices.DeleteFunc(order, func(t string) bool { return lines[t].partial })
	if len(order) == 0 {
		return nil
	}
	var b strings.Builder
	b.WriteString(voicePrefix + "\n")
	b.WriteString("Said on the live voice call since the last message (User = the person, Voice = the voice assistant talking with them):\n")
	for _, t := range order {
		l := lines[t]
		who := "User"
		if l.role == "assistant" {
			who = "Voice"
		}
		// One line each: a line break inside would read as another speaker's line
		b.WriteString(who + ": " + strings.Join(strings.Fields(l.text), " ") + "\n")
	}
	// Ends in a newline, like shellContext: claude's transcript joins a message's blocks directly and catch-up compares
	// that with the hub's newline-joined text (userTextSet)
	b.WriteString("</gerdr-voice>\n")
	return []acp.ContentBlock{acp.TextBlock(b.String())}
}
