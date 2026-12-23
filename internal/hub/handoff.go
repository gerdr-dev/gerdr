package hub

// Continuing a conversation with a different agent: the user ran out of Claude Code quota (or just prefers another
// model for the next step) and carries on in Codex / Gerdr Agent. Agents can't read each other's transcripts, so this
// can't be a resume. It is a new gerdr session for the target agent (one gerdr session per agent session, as in
// clear.go) whose log starts with a copy of the old one followed by a "handoff" notice; the old session is left as it
// was and can still be resumed with its own agent.
//
// The new agent learns the earlier conversation from the first message sent after the notice: it rides in front of
// what the user typed as one text block (handoffBlock), the same way `!command` output rides along (shell.go). It is
// logged verbatim, so CatchUp's comparison and Reload match what the agent recorded; the UI drops the block (the
// copied history is already on screen above the notice) or, replayed from the agent's transcript after a Reload, draws
// it as a one-line notice. Tool results are left out of the inline text to keep it small (files the old agent changed
// are already changed on disk); the whole thing, tool output included, goes to a file the new agent can read.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/chatlog"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"
)

const (
	// handoffPrefix starts the block carrying the earlier conversation. The UI, titles and "put it back in the composer"
	// recognise it by this and skip it.
	handoffPrefix = "<gerdr-handoff"
	// handoffLevel is the notice marking where the new agent took over. Rewinding past it isn't possible: the messages
	// above it are in the old agent's session, not in this one.
	handoffLevel = "handoff"
	// handoffInline caps the transcript given inline (runes, about 25k tokens). Longer conversations keep their most
	// recent part inline; the full one is in the file.
	handoffInline = 80000
	// handoffToolOut caps each tool's output in the file.
	handoffToolOut = 2000
)

// Handoff on a Record: this session continues another agent's conversation.
type Handoff struct {
	Session string `json:"session"` // the gerdr session it was copied from
	Agent   string `json:"agent"`   // that session's agent
	// Fork: the user forked that conversation (CreateOptions.Fork) to take it somewhere else, with the same agent or
	// another; the original goes on separately. Changes what the new agent is told it is carrying on.
	Fork bool `json:"fork,omitempty"`
}

// switchTags: the tags a switch of agents carries over from the source (all but a task's, which names the one worker
// of a task), under the ones given.
func switchTags(src, given map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range src {
		if k != "task" {
			out[k] = v
		}
	}
	maps.Copy(out, given)
	if len(out) == 0 {
		return given
	}
	return out
}

// forkPrefix starts every fork's title, so the list shows it's a fork both before and after it is renamed by topic.
const forkPrefix = "Fork: "

// forkTitle names a fork after its source (or, later, its own topic: title.go).
func forkTitle(t string) string {
	if t == "" {
		return strings.TrimSuffix(forkPrefix, ": ")
	}
	return forkPrefix + t
}

func isHandoffBlock(raw json.RawMessage) bool {
	var b struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	return json.Unmarshal(raw, &b) == nil && b.Type == "text" && strings.HasPrefix(b.Text, handoffPrefix)
}

var handoffFrom = regexp.MustCompile(`^<gerdr-handoff from="([^"]*)">`)

// handoffTitle fixes the title an agent lists for one of its sessions (ListImportable). The agent titles a session
// after its first message, which for a handed-over conversation is the handoff block, so the resume list showed
// "<gerdr-handoff from=…> The user started this…". The listed title is already cut short, with nothing the user wrote
// left in it, so all there is to say is whose conversation it carries on.
func handoffTitle(title string) string {
	m := handoffFrom.FindStringSubmatch(strings.TrimSpace(title))
	if m == nil {
		return title
	}
	return fmt.Sprintf(i18n.S("接着 %s 的对话", "Continued from %s"), m[1])
}

// continueFrom is Create with o.ContinueFrom set: a new session for o.Agent carrying on the conversation of another
// session (any agent but o.Agent).
func (h *Hub) continueFrom(ctx context.Context, o CreateOptions) (*Session, error) {
	src, err := h.Session(o.ContinueFrom)
	if err != nil {
		return nil, err
	}
	src.mu.Lock()
	running, turnMsg := src.running, src.turnMsg
	srcRec := src.rec
	o.pluginsResolved = true
	// A fork or agent switch carries the source conversation's plugins.
	if ids := srcRec.Tags[ext.PluginTag]; ids != "" {
		if o.Tags == nil {
			o.Tags = map[string]string{}
		}
		o.Tags = maps.Clone(o.Tags)
		o.Tags[ext.PluginTag] = ids
	}
	// A switch is the same conversation going on with another agent, so it stays where it was: in the panel that
	// started it (tags.panel and the panel's own labels, e.g. which page it is about), with that panel's skills and
	// instructions. Without this a panel's conversation switched from the pane menu fell out of its panel. Not a
	// task's tag: a task has one worker, and a second one carrying the tag would be two (switchTags). A fork goes its
	// own way and takes none of it; tags / skills / instructions given here win (a panel switching its own).
	if !o.Fork {
		o.Tags = switchTags(srcRec.Tags, o.Tags)
		if o.SkillDirs == nil {
			o.SkillDirs = srcRec.SkillDirs
		}
		if o.SystemFile == "" {
			o.SystemFile = srcRec.SystemFile
		}
	}
	src.loadLocked()
	// A fork while a turn runs takes what is settled: everything before the running turn (forkCut). A switch of
	// agents still waits for the turn: it continues the very conversation, the running turn included.
	end := len(src.events)
	before, exact := "", false // where the agent's own copy ends (forkSame)
	if running && o.Fork {
		end, before = forkCut(src.events, turnMsg), turnMsg
	}
	var pickErr error
	if o.Fork && o.ForkBefore != "" {
		end, before, exact, pickErr = forkAt(src.events, o.ForkBefore, end, before)
	}
	evs := make([]*Event, 0, end)
	for _, e := range src.events[:end] {
		c := *e // the two sessions' logs must not share event objects
		evs = append(evs, &c)
	}
	src.mu.Unlock()
	if pickErr != nil {
		return nil, pickErr
	}
	if running && !o.Fork {
		return nil, errors.New(i18n.S("这个会话还在跑：先停下这一轮，再换 agent 接着聊", "This session is still running: stop the current turn before switching agents"))
	}
	if running && len(evs) == 0 {
		return nil, errors.New(i18n.S("这个会话的第一轮还在跑，还没有能 Fork 的内容", "This session's first turn is still running: there's nothing to fork yet"))
	}
	// The same agent only from code (a panel replacing a broken or reconfigured conversation) or as a fork: otherwise a
	// person would just open the old one
	same := srcRec.Agent == o.Agent
	fork, forkText := o.Fork, o.ForkText
	if same && !o.FromCLI && !fork {
		return nil, errors.New(i18n.S("同一个 agent 直接打开这个会话就行，不用换", "It's the same agent: just open this session, no need to switch"))
	}
	if o.Cwd == "" {
		o.Cwd = srcRec.Cwd
	}
	if o.Project == "" {
		o.Project = srcRec.Project
	}
	if o.ArtifactsDir == "" {
		o.ArtifactsDir = srcRec.ArtifactsDir // a panel's task folder stays the task's
	}
	if o.SkillUpdates == nil {
		o.SkillUpdates = srcRec.SkillUpdates
	}
	// The conversation's title comes along (adoptHistoryNote), unless one is given: then that is the session's fixed
	// name (Record.TitleFixed), as when started fresh. A panel restarting its conversation names it again each time,
	// and dropping that let an auto title from an earlier piece of work ride along from one restart to the next.
	// A fork is named "Fork: <the original's title>" until it has gone its own way for a while: auto-naming then names
	// it from what was said since the fork (title.go). A fixed name stays fixed.
	given := o.Title
	o.ContinueFrom, o.Import, o.Title, o.Fork, o.ForkText, o.ForkBefore = "", "", "", false, false, ""
	if given != "" {
		srcRec.Title, srcRec.CustomTitle, srcRec.TitleFixed, srcRec.TitleKey, srcRec.PluginTitleFor = given, true, true, "", ""
	} else if fork {
		srcRec.Title, srcRec.CustomTitle, srcRec.TitleKey, srcRec.PluginTitleFor = forkTitle(srcRec.Title), srcRec.TitleFixed, "", ""
	}
	if fork && !forkText && (!running || before != "") {
		// The same engine copies its own session; another engine (or a session that can't be copied) gets the
		// history as text, below
		// While a turn runs, the agent's copy is cut before the message that started it. A turn nobody sent (a
		// background task's report) has no such message, so it goes as text, cut where the chat log is.
		s, err := h.forkSame(ctx, o, srcRec, evs, before, exact)
		if err == nil {
			return s, nil
		}
		if !errors.Is(err, errOtherEngine) {
			h.log.Info("fork: copying the agent session failed, handing the history over as text", "from", srcRec.ID, "err", err)
		}
	}
	// Code carrying a conversation on (a panel making tasks of imported ones) does it for many at once, and most aren't
	// spoken to for a long while: a Claude Code process each (~160 MB, kept until the idle timeout) filled the memory of
	// a 16 GB Mac importing 63. A person's own switch or fork still starts it ahead, as they speak next.
	o.lazyStart = o.FromCLI && !fork
	s, err := h.Create(ctx, o)
	if err != nil {
		return nil, err
	}
	if fork {
		note := i18n.S("从原来的对话分叉出来：上面是分叉前的对话，下一条消息会把它一起带过去；原来的对话不受影响", "Forked from the original conversation: above is the conversation up to the fork; the next message brings it along. The original is unaffected")
		if !same {
			note = fmt.Sprintf(i18n.S("从原来的对话分叉出来，换 %s 接着聊：上面是和 %s 的对话，下一条消息会把它一起带过去；原来的对话不受影响", "Forked from the original conversation, continuing with %s: above is the conversation with %s; the next message brings it along. The original is unaffected"), h.agentName(o.Agent), h.agentName(srcRec.Agent))
		}
		h.adoptHistoryNote(s, srcRec, evs, note, true)
	} else if same {
		h.adoptHistoryNote(s, srcRec, evs, i18n.S("换了一个新会话接着聊：上面是之前的对话，下一条消息会把它一起带过去", "Continued in a new session: above is the earlier conversation; the next message brings it along"), false)
	} else {
		h.adoptHistory(s, srcRec, evs)
	}
	return s, nil
}

// forkAt: where a fork from a reply the person picked ends (CreateOptions.ForkBefore): right before msgID, the user
// message after that reply. end / before are the cut so far (a running turn's, forkCut): a pick at or past it changes
// nothing, as the running turn can't come along anyway. exact tells the agent its copy must end at that message
// (acpx.ForkRequest.Exact). An interjection can't be a cut: it sits inside a turn, so the fork would carry half of it.
func forkAt(evs []*Event, msgID string, end int, before string) (int, string, bool, error) {
	idx, _, steer := chatlog.UserIndex(evs, msgID)
	switch {
	case idx < 0:
		return 0, "", false, chatlog.ErrNoMessage
	case steer:
		return 0, "", false, errors.New(i18n.S("这条消息是在一轮中间插的话，不能从它前面分叉：从那一轮之前的回复分叉", "That message was sent mid-turn, so the fork can't end right before it: fork from the reply before that turn"))
	case idx >= end:
		return end, before, false, nil
	}
	return idx, msgID, true, nil
}

// forkCut: where the settled part of a log ends while a turn runs: at the user message that started it (turnMsg), or,
// for a turn nobody sent, after the last turn that ended. What the running turn has said so far, and anything sent
// into it, is left out: it isn't finished, and the original goes on with it.
func forkCut(evs []*Event, turnMsg string) int {
	for i := len(evs) - 1; i >= 0; i-- {
		e := evs[i]
		if turnMsg != "" && e.Kind == EvUser && e.MessageID == turnMsg {
			return i
		}
		if turnMsg == "" && e.Kind == EvTurnEnd {
			return i + 1
		}
	}
	if turnMsg != "" {
		return len(evs) // the turn's message isn't in the log (shouldn't happen): don't drop anything
	}
	return 0
}

// History is a conversation brought from another computer (CreateOptions.History). From: where it was, for the
// notice ("the Mac mini"). Images in Events must already be in this hub's blobs/ (the console copies them first).
type History struct {
	Record Record   `json:"record"`
	Events []*Event `json:"events"`
	From   string   `json:"from"`
}

// continueHistory is Create with o.History: like continueFrom, but the source is given, not looked up.
func (h *Hub) continueHistory(ctx context.Context, o CreateOptions) (*Session, error) {
	hist := o.History
	if len(hist.Events) == 0 {
		return nil, errors.New(i18n.S("没有对话可以接", "There's no conversation to carry on"))
	}
	evs := make([]*Event, 0, len(hist.Events))
	for _, e := range hist.Events {
		if e == nil {
			continue
		}
		c := *e
		c.From = "" // senders were sessions over there: nothing here to point at
		evs = append(evs, &c)
	}
	o.History, o.ContinueFrom, o.Import, o.Title = nil, "", "", ""
	s, err := h.Create(ctx, o)
	if err != nil {
		return nil, err
	}
	h.adoptHistoryNote(s, hist.Record, evs, fmt.Sprintf(i18n.S("从 %s 搬过来接着聊：上面是在那边的对话，下一条消息会把它一起带给 %s", "Moved here from %s: above is the conversation there; your next message will bring it along to %s"), firstNonEmpty(hist.From, "?"), h.agentName(s.rec.Agent)), false)
	return s, nil
}

// adoptHistory puts src's log (evs, copies) in front of s's and marks where s's agent takes over.
func (h *Hub) adoptHistory(s *Session, srcRec Record, evs []*Event) {
	from, to := h.agentName(srcRec.Agent), h.agentName(s.rec.Agent)
	h.adoptHistoryNote(s, srcRec, evs, fmt.Sprintf(i18n.S("换 %s 接着聊：上面是和 %s 的对话，下一条消息会把它一起带给 %s", "Switched to %s: above is the conversation with %s; your next message will bring it along to %s"), to, from, to), false)
}

func (h *Hub) adoptHistoryNote(s *Session, srcRec Record, evs []*Event, note string, fork bool) {
	all := s.rewriteLog(func() {
		s.events = append(evs, s.events...)
		s.rec.Title, s.rec.CustomTitle, s.rec.TitleFixed, s.rec.TitleKey, s.rec.PluginTitleFor = srcRec.Title, srcRec.CustomTitle, srcRec.TitleFixed, srcRec.TitleKey, srcRec.PluginTitleFor
		s.rec.Handoff = &Handoff{Session: srcRec.ID, Agent: srcRec.Agent, Fork: fork}
	})
	h.broadcastEvents(s.rec.ID, all, true)
	s.emit(&Event{Kind: EvNotice, Level: handoffLevel, Text: note})
	h.saveIndex()
	h.broadcastSession(s)
}

func (h *Hub) agentName(id string) string {
	if d, ok := h.agentDef(id); ok && d.Name != "" {
		return d.Name
	}
	return id
}

// pendingHandoff: the block carrying the earlier conversation, when nothing has been said since the last handoff
// notice (so it hasn't been carried yet). Nil otherwise. Writes the full transcript file as a side effect.
// Not under s.mu: agent names take the hub's locks, and the hub takes s.mu under its own (rekey).
func (s *Session) pendingHandoff() []acp.ContentBlock {
	s.mu.Lock()
	s.loadLocked()
	at := -1
	for i := len(s.events) - 1; i >= 0; i-- {
		e := s.events[i]
		if e.Kind == EvUser {
			break
		}
		if _, ok := userChunkHead(e); ok {
			break
		}
		if e.Kind == EvNotice && e.Level == handoffLevel {
			at = i
			break
		}
	}
	var evs []*Event
	if at >= 0 {
		evs = append(evs, s.events[:at]...)
	}
	hf := s.rec.Handoff
	agent := s.rec.Agent
	s.mu.Unlock()
	if at < 0 {
		return nil
	}
	from := "another agent"
	if hf != nil {
		from = s.h.agentName(hf.Agent)
	}
	path := s.handoffFile()
	if err := os.WriteFile(path, []byte(renderHandoff(evs, true)), 0o600); err != nil {
		s.h.log.Warn("write handoff transcript", "id", s.rec.ID, "err", err)
		path = ""
	}
	to := s.h.agentName(agent)
	if hf != nil && hf.Fork {
		return []acp.ContentBlock{acp.TextBlock(forkBlock(renderHandoff(evs, false), from, to, path))}
	}
	return []acp.ContentBlock{acp.TextBlock(handoffBlock(renderHandoff(evs, false), from, to, path))}
}

func (s *Session) handoffFile() string {
	return filepath.Join(filepath.Dir(s.lf.Path), s.rec.ID+".handoff.md")
}

// handoffBlock wraps the transcript for the new agent. Written in English for the model; it answers in the user's
// language anyway.
func handoffBlock(transcript, from, to, path string) string {
	return wrapHandoff(transcript, from, path, fmt.Sprintf("The user started this conversation with another coding agent (%s) and is now continuing it with you (%s), "+
		"in the same working directory. Below is that conversation so far, rebuilt from the chat log: what the user said, "+
		"what the assistant answered, and the tools it called (titles only, without their results). Files it changed are "+
		"already changed on disk; re-read files or re-run commands when you need details. Carry on from where it left off: "+
		"the user's new message follows this block.\n", from, to))
}

// forkBlock is handoffBlock for a fork (Handoff.Fork): the same agent or another, but either way a branch of a
// conversation that goes on separately, which the model should know so it doesn't take the user's new direction for a
// correction of the old one.
func forkBlock(transcript, from, to, path string) string {
	who := "you (" + to + ")"
	if from != to {
		who = "another coding agent (" + from + ")"
	}
	return wrapHandoff(transcript, from, path, fmt.Sprintf("The user had this conversation with %s in another session and has forked it: this session is a "+
		"copy that goes its own way from here, with you (%s), in the same working directory; the original session "+
		"carries on separately. Below is the conversation up to the fork, rebuilt from the chat log: what the user said, "+
		"what the assistant answered, and the tools it called (titles only, without their results). Files changed so far "+
		"are already changed on disk, and the original session may keep changing them; re-read files or re-run commands "+
		"when you need details. Carry on from the fork point: the user's new message follows this block.\n", who, to))
}

func wrapHandoff(transcript, from, path, intro string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s from=%q>\n", handoffPrefix, from)
	b.WriteString(intro)
	cut := false
	if r := []rune(transcript); len(r) > handoffInline {
		transcript = string(r[len(r)-handoffInline:])
		if i := strings.Index(transcript, "\n## "); i >= 0 {
			transcript = transcript[i+1:] // start at a message boundary
		}
		cut = true
	}
	if path != "" {
		if cut {
			fmt.Fprintf(&b, "The conversation is long: only its most recent part is below. The full transcript, with tool output, is in %s.\n", path)
		} else {
			fmt.Fprintf(&b, "The full transcript, with tool output, is in %s.\n", path)
		}
	} else if cut {
		b.WriteString("The conversation is long: only its most recent part is below.\n")
	}
	b.WriteString("\n<transcript>\n")
	b.WriteString(strings.TrimSpace(transcript))
	b.WriteString("\n</transcript>\n</gerdr-handoff>\n")
	return b.String()
}

// renderHandoff turns a chat log into readable text: user messages, the agents' replies, tool calls (one line each,
// with their output when withOutput), errors that ended a turn, earlier handoffs. Thoughts, plans, sub-agents' own
// messages and permission traffic are left out. Replies are "Assistant", not the agent's name: a conversation handed
// over twice has more than one agent in it, and the handoff lines between them say who was who.
func renderHandoff(evs []*Event, withOutput bool) string {
	type tool struct {
		title, status string
		out           strings.Builder
	}
	var b strings.Builder
	tools := map[string]*tool{}
	var order []string // tool call ids, in the order they first appeared, flushed at the next text
	role := ""
	head := func(r string) {
		if role != r {
			if b.Len() > 0 {
				b.WriteString("\n\n")
			}
			fmt.Fprintf(&b, "## %s\n", r)
			role = r
		}
	}
	flushTools := func() {
		for _, id := range order {
			t := tools[id]
			head("Assistant")
			line := "- tool: " + oneLine(t.title, 200)
			if t.status == "failed" {
				line += " (failed)"
			}
			b.WriteString("\n" + line)
			if withOutput && t.out.Len() > 0 {
				o := t.out.String()
				if utf8.RuneCountInString(o) > handoffToolOut {
					o = string([]rune(o)[:handoffToolOut]) + "\n…(cut)"
				}
				b.WriteString("\n  ```\n  " + strings.ReplaceAll(strings.TrimRight(o, "\n"), "\n", "\n  ") + "\n  ```")
			}
		}
		order = order[:0]
	}
	userMsg := ""
	for _, e := range evs {
		switch e.Kind {
		case EvUser:
			flushTools()
			if t := handoffUserText(e.Content); t != "" {
				head("User")
				b.WriteString(t)
			}
			userMsg = ""
		case EvTurnEnd:
			if e.Error != "" {
				flushTools()
				head("Assistant")
				b.WriteString("\n(the turn ended with an error: " + oneLine(e.Error, 300) + ")")
			}
		case EvNotice:
			if e.Level == handoffLevel || e.Level == "clear" {
				flushTools()
				if b.Len() > 0 {
					b.WriteString("\n\n")
				}
				b.WriteString("(" + e.Text + ")")
				role = ""
			}
		case EvUpdate:
			var u struct {
				SessionUpdate string          `json:"sessionUpdate"`
				MessageID     string          `json:"messageId"`
				Content       json.RawMessage `json:"content"`
				ToolCallID    string          `json:"toolCallId"`
				Title         *string         `json:"title"`
				Status        *string         `json:"status"`
				Meta          struct {
					Gerdr struct {
						Subagent string `json:"subagent"`
					} `json:"gerdr"`
				} `json:"_meta"`
			}
			if json.Unmarshal(e.Update, &u) != nil || u.Meta.Gerdr.Subagent != "" {
				continue
			}
			switch u.SessionUpdate {
			case "user_message_chunk": // history replayed from an agent's transcript (imported / reloaded)
				t := handoffUserText([]json.RawMessage{u.Content})
				if t == "" {
					continue
				}
				flushTools()
				if u.MessageID == "" || u.MessageID != userMsg || role != "User" {
					head("User")
				} else {
					b.WriteString("\n")
				}
				userMsg = u.MessageID
				b.WriteString(t)
			case "agent_message_chunk":
				var c struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}
				if json.Unmarshal(u.Content, &c) != nil || c.Type != "text" || c.Text == "" {
					continue
				}
				if len(order) > 0 {
					flushTools()
					b.WriteString("\n\n")
				}
				head("Assistant")
				b.WriteString(c.Text)
			case "tool_call", "tool_call_update":
				t := tools[u.ToolCallID]
				if t == nil {
					t = &tool{}
					tools[u.ToolCallID] = t
					order = append(order, u.ToolCallID)
				}
				if u.Title != nil && *u.Title != "" {
					t.title = *u.Title
				}
				if u.Status != nil {
					t.status = *u.Status
				}
				if withOutput {
					var items []struct {
						Type    string `json:"type"`
						Path    string `json:"path"`
						Content struct {
							Type string `json:"type"`
							Text string `json:"text"`
						} `json:"content"`
					}
					if json.Unmarshal(u.Content, &items) == nil && len(items) > 0 {
						t.out.Reset() // updates carry the whole content so far
						for _, it := range items {
							switch {
							case it.Type == "content" && it.Content.Type == "text":
								t.out.WriteString(it.Content.Text + "\n")
							case it.Type == "diff":
								t.out.WriteString("(edited " + it.Path + ")\n")
							}
						}
					}
				}
			}
		}
	}
	flushTools()
	return b.String()
}

// handoffUserText: what the user said in these blocks (with any `!command` output that rode along), earlier handoff
// blocks left out, images and files as placeholders.
func handoffUserText(blocks []json.RawMessage) string {
	var parts []string
	for _, raw := range blocks {
		var c struct {
			Type string `json:"type"`
			Text string `json:"text"`
			URI  string `json:"uri"`
			Name string `json:"name"`
		}
		if json.Unmarshal(raw, &c) != nil || isHandoffBlock(raw) || isSkillsBlock(raw) || isContextBlock(raw) {
			continue
		}
		switch c.Type {
		case "text":
			if t := strings.TrimSpace(c.Text); t != "" {
				parts = append(parts, t)
			}
		case "image":
			parts = append(parts, "[image]")
		case "resource_link":
			parts = append(parts, "[file: "+firstNonEmpty(c.URI, c.Name)+"]")
		}
	}
	return strings.Join(parts, "\n")
}

func firstNonEmpty(ss ...string) string {
	for _, s := range ss {
		if s != "" {
			return s
		}
	}
	return ""
}
