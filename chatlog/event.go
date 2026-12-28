package chatlog

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
)

// Event is one entry in a session's log. The UI (@gerdr/chat) folds the whole log into what it shows with pure
// functions, so the log is the **single source of truth**: a reload, another device or a restarted server all see
// the same conversation. Seq orders events across sessions; TS is unix ms. Field use per Kind is in EVENTS.md.
type Event struct {
	Seq  int64  `json:"seq"`
	TS   int64  `json:"ts"` // unix ms
	Kind string `json:"kind"`

	// user
	MessageID string            `json:"messageId,omitempty"`
	Content   []json.RawMessage `json:"content,omitempty"` // ACP ContentBlock
	Steer     bool              `json:"steer,omitempty"`
	// Now: a steer sent to cut in right away (Ctrl+↵ with text), not to wait for the current step. The UI offers no
	// "Send now" on it (it is already cutting in).
	Now bool `json:"now,omitempty"`
	// Held: a slash command the hub holds until the turn ends (internal/hub/deferred.go). Nothing can make it go in
	// sooner, so the UI offers no "Send now" on it.
	Held bool   `json:"held,omitempty"`
	From string `json:"from,omitempty"` // 别的会话（agent）经 gerdr session send 发来的：发送方的会话 id
	// Fold: the sender's one-line summary; the chat draws the message folded to it (GMeta.fold in @gerdr/chat).
	// Display only: the agent gets the whole message.
	Fold string `json:"fold,omitempty"`
	// FoldText: Fold as a dictionary key and its variables ({ "key": "superagent.wait.came", "vars": {…} }), for the
	// UI to show in each device's language; Fold stays the line in the backend's language for anything that can't.
	FoldText json.RawMessage `json:"foldText,omitempty"`
	// InPlace: a steer drawn where it was sent, not queued at the bottom until the agent reads it (GMeta.inPlace in
	// @gerdr/chat): a request a live call passes on goes right under the line it came from. The agent still reads it
	// when it reads it; only where it shows changes.
	InPlace bool `json:"inPlace,omitempty"`

	// update：原样的 ACP SessionUpdate
	Update json.RawMessage `json:"update,omitempty"`

	// turn_start / turn_end：Auto = 这一轮是 agent 自己开的（后台任务跑完了在汇报），前面没有用户消息
	Auto bool `json:"auto,omitempty"`
	// turn_start auto: what woke the agent (acpx.Wake), when the adapter could tell
	Wake       json.RawMessage `json:"wake,omitempty"`
	StopReason string          `json:"stopReason,omitempty"`
	// turn_end：这一轮用了多久、输出了多少 token（对话里那行「用时 1m 5s · ↓ 2.2k tokens」）
	DurationMs   int64  `json:"durationMs,omitempty"`
	OutputTokens int    `json:"outputTokens,omitempty"`
	Error        string `json:"error,omitempty"`
	// turn_end: what the agent reported this turn cost, USD (Claude Code only; acpx.CostKey)
	CostUSD float64 `json:"costUsd,omitempty"`
	// usage: one model call's provider usage report (acpx.ProviderUsageKey), logged the moment it comes in; Agent is
	// who made the call ("" = the main agent, else the sub-agent's tool call id). A turn's usage is its usage events
	// added up, the conversation's all of them. turn_end: logs from before usage events carry the turn's reports added
	// up here instead.
	ProviderUsage json.RawMessage `json:"providerUsage,omitempty"`
	Agent         string          `json:"agent,omitempty"`
	// turn_end: how full the context was at the end of the turn (State.ContextTokens / ContextWindow). Kept in the log so
	// a session opened again (the app restarted) shows it before its next request reports it.
	ContextTokens int `json:"ctxTokens,omitempty"`
	ContextWindow int `json:"ctxWindow,omitempty"`

	// permission / ask 及其 _done
	ReqID    string          `json:"reqId,omitempty"`
	Request  json.RawMessage `json:"request,omitempty"`
	Response json.RawMessage `json:"response,omitempty"`

	// task
	Task json.RawMessage `json:"task,omitempty"`

	// notice：Level 是 info / warn / error / clear / retry（界面上 agent 再出字就收起的「N 秒后重试」）
	Level string `json:"level,omitempty"`
	Text  string `json:"text,omitempty"`
	// notice retry: when the retry fires (unix ms), so the UI can count the "N 秒后" in Text down instead of leaving it frozen
	Until int64 `json:"until,omitempty"`

	// shell_done：命令的退出码（0 也要记，所以是指针）
	Exit *int `json:"exit,omitempty"`

	// voice_turn: one line of a live voice call. Role is "user" / "assistant", Text what was said, Turn the line's id
	// (a later voice_turn with the same Turn replaces its text), Call the call's id when the caller gave one.
	Role string `json:"role,omitempty"`
	Turn string `json:"turn,omitempty"`
	Call string `json:"call,omitempty"`
	// Partial: the line is still being said (Text so far); a later voice_turn with the same Turn finishes it. Never
	// handed to the agent (hub/voice.go).
	Partial bool `json:"partial,omitempty"`
}

const (
	EvUser           = "user"
	EvUpdate         = "update"
	EvTurnStart      = "turn_start"
	EvTurnEnd        = "turn_end"
	EvPermission     = "permission"
	EvPermissionDone = "permission_done"
	EvAsk            = "ask"
	EvAskDone        = "ask_done"
	EvNotice         = "notice"
	EvSteerState     = "steer_state" // 插话在 agent 队列里的进度（MessageID + Text：queued / started）
	EvTask           = "task"        // 一个后台任务 / 子 agent 结束了：留一条记录在对话里（任务栏只放在跑的）
	EvUsage          = "usage"       // 一次模型调用的用量（ProviderUsage + Agent），调完就记

	// gerdr only: a `!command` the user ran from the composer.
	EvShell     = "shell"      // MessageID = 这次运行的 id，Text = 命令
	EvShellOut  = "shell_out"  // Text = 一段输出（stdout、stderr 混在一起，按出现的先后）
	EvShellDone = "shell_done" // Exit = 退出码；Level = stopped（人点了停止）/ lost（gerdr 重启时还在跑）
	// gerdr only: one line said on a live voice call (Role, Text, Turn, Call). Drawn as a bubble, starts no turn; the
	// lines since the last user message go to the agent with the next one (internal/hub/voice.go).
	EvVoiceTurn = "voice_turn"
	// gerdr only: user message MessageID was withdrawn (already dropped from the log); the UI removes it in place
	// instead of being handed the whole log again.
	EvWithdrawn = "withdrawn"
)

// Add appends e to events, merging a streaming text chunk into the previous event when both are chunks of the same
// message and the previous one isn't on disk yet (index >= flushed): a turn's thousands of token-sized chunks
// end up as a few events, so files and first loads are an order of magnitude smaller. A merged event is a new
// object (the old pointer may still be being serialised elsewhere) carrying e's Seq. merged reports whether e was
// folded in. Either way, live clients get e itself: the UI folds consecutive chunks of a message the same way.
func Add(events []*Event, flushed int, e *Event) (out []*Event, merged bool) {
	if e.Kind == EvUpdate {
		if key, text, ok := chunkKey(e.Update); ok {
			if n := len(events); n > 0 && n > flushed {
				last := events[n-1]
				if last.Kind == EvUpdate {
					if k2, _, ok2 := chunkKey(last.Update); ok2 && k2 == key {
						cp := *last
						cp.Update = mergeChunk(last.Update, text)
						cp.Seq = e.Seq
						events[n-1] = &cp
						return events, true
					}
				}
			}
		}
	}
	return append(events, e), false
}

// chunkKey：能和前一条合并的流式片段（同一条消息的正文 / 思考）返回非空 key。
// 合并之后一轮几千个 token 级的片段在日志里只剩几条，文件和首屏都小一个量级。
func chunkKey(raw json.RawMessage) (key, text string, ok bool) {
	var u struct {
		SessionUpdate string `json:"sessionUpdate"`
		MessageID     string `json:"messageId"`
		Content       struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		Meta json.RawMessage `json:"_meta"`
	}
	if json.Unmarshal(raw, &u) != nil {
		return "", "", false
	}
	if (u.SessionUpdate != "agent_message_chunk" && u.SessionUpdate != "agent_thought_chunk") || u.Content.Type != "text" || len(u.Meta) > 0 {
		return "", "", false
	}
	return u.SessionUpdate + "\x00" + u.MessageID, u.Content.Text, true
}

func mergeChunk(prev json.RawMessage, more string) json.RawMessage {
	var m map[string]any
	if json.Unmarshal(prev, &m) != nil {
		return prev
	}
	c, _ := m["content"].(map[string]any)
	if c == nil {
		return prev
	}
	t, _ := c["text"].(string)
	c["text"] = t + more
	b, _ := json.Marshal(m)
	return b
}

// File is a session's log on disk: JSONL, one Event per line. Flushed counts the events already written
// (events[:Flushed]); Append adds the rest, Rewrite replaces the file (rewind, withdraw).
type File struct {
	Path    string
	Flushed int
}

// ReadFile loads a log written by File (a missing file is an empty log).
func ReadFile(path string) ([]*Event, error) {
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []*Event
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1<<20), 128<<20)
	for sc.Scan() {
		var e Event
		if json.Unmarshal(sc.Bytes(), &e) == nil {
			out = append(out, &e)
		}
	}
	return out, sc.Err()
}

// Append writes events at the end of the file.
func (l *File) Append(events []*Event) error {
	if len(events) == 0 {
		return nil
	}
	f, err := os.OpenFile(l.Path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	for _, e := range events {
		b, _ := json.Marshal(e)
		w.Write(b)
		w.WriteByte('\n')
	}
	return w.Flush()
}

// Rewrite replaces the whole file with events (via a temp file and a rename).
func (l *File) Rewrite(events []*Event) error {
	if err := l.WriteAll(events); err != nil {
		return err
	}
	l.Flushed = len(events)
	return nil
}

// WriteAll is Rewrite without touching Flushed, for a writer that keeps Flushed under its own lock and does the IO
// outside it (internal/hub Session.rewriteLog).
func (l *File) WriteAll(events []*Event) error {
	tmp := l.Path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	for _, e := range events {
		b, _ := json.Marshal(e)
		w.Write(b)
		w.WriteByte('\n')
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	f.Close()
	return os.Rename(tmp, l.Path)
}

// ReplaceTail makes the file hold events, given that it holds written now: only what comes after the entries the two
// share at the start (the same pointers) is written, in place. A withdraw takes out one line near the end, and
// WriteAll for that took 0.4s on a 70MB log, up to 9s on a loaded machine, while the person watched the button (user
// report). Falls back to WriteAll when the file isn't as expected (a cut-off or unreadable line, a failed append) or
// little of it stays. Like WriteAll, it leaves Flushed alone.
func (l *File) ReplaceTail(written, events []*Event) error {
	keep := 0
	for keep < len(written) && keep < len(events) && written[keep] == events[keep] {
		keep++
	}
	if keep > len(written)/2 {
		if at, ok := l.tailOffset(written[keep-1], len(written)-keep); ok && l.writeTail(at, events[keep:]) == nil {
			return nil
		}
	}
	return l.WriteAll(events)
}

// tailOffset finds where the last n lines of the file start, reading back from its end. ok only when the line before
// them is the event last, i.e. the file's lines are the events the caller thinks they are.
func (l *File) tailOffset(last *Event, n int) (at int64, ok bool) {
	f, err := os.Open(l.Path)
	if err != nil {
		return 0, false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, false
	}
	const block = 64 << 10
	at = -1
	// Newlines met going back: the 1st ends the file, the n+1st ends last, the one after that is right before it.
	seen := 0
	for end := st.Size(); end > 0; {
		start := max(end-block, 0)
		b := make([]byte, end-start)
		if _, err := f.ReadAt(b, start); err != nil {
			return 0, false
		}
		if end == st.Size() && b[len(b)-1] != '\n' {
			return 0, false
		}
		for i := len(b) - 1; i >= 0; i-- {
			if b[i] != '\n' {
				continue
			}
			seen++
			if seen == n+1 {
				at = start + int64(i) + 1
			} else if seen == n+2 {
				return at, lineIs(f, start+int64(i)+1, at, last)
			}
		}
		end = start
	}
	return at, at > 0 && lineIs(f, 0, at, last) // last is the file's first line
}

func lineIs(f *os.File, from, to int64, want *Event) bool {
	b := make([]byte, to-from)
	if _, err := f.ReadAt(b, from); err != nil {
		return false
	}
	var e Event
	return json.Unmarshal(b, &e) == nil && e.Seq != 0 && e.Seq == want.Seq && e.Kind == want.Kind
}

// writeTail replaces everything from byte at on with events.
func (l *File) writeTail(at int64, events []*Event) error {
	var buf bytes.Buffer
	for _, e := range events {
		b, _ := json.Marshal(e)
		buf.Write(b)
		buf.WriteByte('\n')
	}
	f, err := os.OpenFile(l.Path, os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.WriteAt(buf.Bytes(), at); err != nil {
		return err
	}
	return f.Truncate(at + int64(buf.Len()))
}

// IsChunk reports a streaming text chunk that a following one may still be merged into (Add): a writer that
// flushes while a turn runs holds the last one back.
func IsChunk(raw json.RawMessage) bool {
	_, _, ok := chunkKey(raw)
	return ok
}

// AddUsage adds usage object b into a: numbers add up (each of a turn's model calls used its own tokens, cost its
// own money), nested objects the same way, anything else keeps b's value. Returns a (made when nil).
func AddUsage(a, b map[string]any) map[string]any {
	if a == nil {
		a = map[string]any{}
	}
	for k, v := range b {
		switch bv := v.(type) {
		case float64:
			av, _ := a[k].(float64)
			a[k] = av + bv
		case map[string]any:
			av, _ := a[k].(map[string]any)
			a[k] = AddUsage(av, bv)
		default:
			a[k] = v
		}
	}
	return a
}

// usageJSON: a turn's added-up usage for its turn_end; nil when nothing was reported.
func usageJSON(u map[string]any) json.RawMessage {
	if len(u) == 0 {
		return nil
	}
	b, _ := json.Marshal(u)
	return b
}
