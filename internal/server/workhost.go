package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gerdr-dev/gerdr/internal/artifacts"
	"mime"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/internal/hub"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// workHost is what a Work page's local functions reach through ctx.sessions / ctx.workspaces / ctx.dirs.recent
// (work.Host): the hub and the layout, called in-process. A project here is a layout space (the Work project's id is
// its space's id).
type workHost struct{ s *Server }

var _ work.Host = workHost{}

func (h workHost) StartSession(ctx context.Context, project string, o work.StartOptions) (map[string]any, error) {
	s := h.s
	agent := o.Agent
	if agent == "" {
		agent = s.defaultAgent()
	}
	reportTo, err := h.target(project, o.ReportTo)
	if err != nil {
		return nil, err
	}
	// FromCLI: started by code, so a model / effort it names is checked. Settings' default mode applies in full,
	// full access included (unlike `gerdr session new`): the user installed the panel and set that default.
	// The Work's skills go with every session it starts: the worker reads the user's way of working as it needs it
	var skills []string
	if dir, err := s.workDir(project); err == nil {
		skills = []string{work.SkillsRoot(dir)} // skills/ with this person's edits over it (user/skills)
	}
	// Its owner: the panel that started it (PanelTag). Bringing it up from anywhere (a notification, the inbox, the
	// running list) goes to that panel, which shows it its own way; it isn't a Code conversation.
	tags := map[string]string{}
	for k, v := range o.Tags {
		tags[k] = v
	}
	if _, ok := tags[PanelTag]; !ok {
		tags[PanelTag] = keyOr(project)
	}
	var config map[string]string
	for k, v := range map[string]string{"model": o.Model, "effort": o.Effort} {
		if v != "" {
			if config == nil {
				config = map[string]string{}
			}
			config[k] = v
		}
	}
	sess, err := s.Hub.Create(ctx, hub.CreateOptions{Agent: agent, Cwd: o.Cwd, Mode: o.Mode, Config: config, Parent: o.Parent, Title: o.Title, Tags: tags, ReportTo: reportTo, SkillDirs: skills, SystemFile: o.SystemFile, ContinueFrom: o.ContinueFrom, Fork: o.Fork && o.ContinueFrom != "", ForkText: o.ForkText, ForkBefore: o.ForkBefore, Project: spaceOr(project), ArtifactsDir: o.ArtifactsDir, Muted: o.Muted, FromCLI: true, PrepareInBackground: o.PrepareInBackground && strings.TrimSpace(o.Prompt) == "" && len(o.Attachments) == 0})
	if err != nil {
		return nil, err
	}
	id := sess.ID()
	view := func() map[string]any {
		v := h.view(sess.Summary(), nil)
		// Said back so a panel can tell this Gerdr took it (an older one ignores the option and the agent never gets the text)
		if o.SystemFile != "" {
			v["systemFile"] = o.SystemFile
		}
		return v
	}
	// A conversation in the Work directory itself is one of the Work's own chats (the Work view lists those by cwd):
	// it goes in no Code workspace, where it would make a "work" workspace and a tab the user never asked for.
	// workspace "none": the page that started it is where it's followed (a board's worker, shown with the page's own
	// SessionChat), so no tab of it appears in Code; going to it from there opens one then.
	if s.inWorkDir(project, sess.Summary().Cwd) || o.Workspace == "none" {
		return view(), s.sendFirst(ctx, sess, o)
	}
	if err := s.placeSession(project, id, o.Cwd, sess.Summary().Cwd, o.Workspace); err != nil {
		// The conversation exists either way; say where it couldn't go rather than lose it
		s.Log.Warn("work: place session", "id", id, "err", err)
	}
	if o.Focus {
		s.Hub.Broadcast("open", map[string]any{"id": id, "focus": true})
	}
	if err := s.sendFirst(ctx, sess, o); err != nil {
		return nil, err
	}
	return view(), nil
}

// sendFirst sends a started session its first message (the prompt, with attachments), if there is one.
func (s *Server) sendFirst(ctx context.Context, sess *hub.Session, o work.StartOptions) error {
	if strings.TrimSpace(o.Prompt) == "" && len(o.Attachments) == 0 {
		return nil
	}
	blocks, err := withAttachments(o.Prompt, o.Attachments)
	if err == nil {
		_, err = sess.SendWith(ctx, blocks, hub.SendOpts{Fold: o.Fold, Show: o.Show})
	}
	if err != nil {
		return fmt.Errorf("opened %s but the first message didn't go: %w", sess.ID(), err)
	}
	return nil
}

// inWorkDir: cwd is the project's Work directory (symlinks resolved on both sides).
func (s *Server) inWorkDir(project, cwd string) bool {
	d, err := s.workDir(project)
	if err != nil || cwd == "" {
		return false
	}
	if r, err := filepath.EvalSymlinks(d); err == nil {
		d = r
	}
	if r, err := filepath.EvalSymlinks(cwd); err == nil {
		cwd = r
	}
	return filepath.Clean(cwd) == filepath.Clean(d)
}

func (h workHost) Session(id string) (map[string]any, error) {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	summary := sess.Summary()
	view := h.view(summary, sess.Events())
	var commands []string
	for _, c := range summary.Commands {
		if skill, _ := c.Meta["skill"].(bool); !skill {
			commands = append(commands, c.Name)
		}
	}
	if len(commands) > 0 {
		view["commands"] = commands
	}
	return view, nil
}

func (h workHost) Conversation(id string, last int) ([]map[string]any, error) {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	return conversation(sess.Events(), last), nil
}

// conversation with last > 0 reads only the tail: from the last-th user message back, widened until it holds enough.
// Parsing every update of a long worker session (2000+ events, 3 MB) took 70–110 ms per read, and a board reads one
// per active task on each refresh (the Superagent panel's tasks.list spent ~0.4 s here, 2026-11-18). Starting at a
// user message keeps an agent message whole: text never runs across one.

// conversation: the user's messages and the agent's text, in order (ctx.sessions.read). Text either side of a tool call
// is one message in separate paragraphs, as the chat shows it; subagents' text isn't the agent's.
func conversation(evs []*hub.Event, last int) []map[string]any {
	if last <= 0 {
		return conversationAll(evs, 0)
	}
	for users := last; ; users *= 2 {
		start, n := 0, 0
		for i := len(evs) - 1; i >= 0; i-- {
			if evs[i].Kind == hub.EvUser {
				if n++; n == users {
					start = i
					break
				}
			}
		}
		// Too few user messages to cut at (or none): the whole log, as before
		if n < users || start == 0 {
			return conversationAll(evs, last)
		}
		// A user message without text (only an image) gives nothing: widen until the tail holds enough
		if out := conversationAll(evs[start:], last); len(out) >= last {
			return out
		}
	}
}

func conversationAll(evs []*hub.Event, last int) []map[string]any {
	out := []map[string]any{}
	var cur *strings.Builder
	var at int64
	gap := false
	voiceAt := map[string]int{}
	flush := func() {
		if cur != nil {
			if t := strings.TrimSpace(cur.String()); t != "" {
				out = append(out, map[string]any{"role": "agent", "text": t, "at": at})
			}
		}
		cur, gap = nil, false
	}
	for _, e := range evs {
		switch e.Kind {
		case hub.EvUser:
			flush()
			var parts []string
			for _, raw := range e.Content {
				var b struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}
				if json.Unmarshal(raw, &b) == nil && b.Type == "text" && strings.TrimSpace(b.Text) != "" && !hub.IsImageLabel(b.Text) && !hub.IsInjected(b.Text) {
					parts = append(parts, b.Text)
				}
			}
			if len(parts) > 0 {
				m := map[string]any{"role": "user", "text": strings.Join(parts, "\n"), "at": e.TS}
				if e.From != "" {
					m["from"] = e.From
				}
				out = append(out, m)
			}
		case hub.EvUpdate:
			var u struct {
				Kind    string `json:"sessionUpdate"`
				Content struct {
					Text string `json:"text"`
				} `json:"content"`
				Meta map[string]any `json:"_meta"`
			}
			if json.Unmarshal(e.Update, &u) != nil {
				continue
			}
			if g, ok := u.Meta["gerdr"].(map[string]any); ok {
				if _, sub := g["subagent"]; sub {
					continue
				}
				if _, child := g["parentToolCallId"]; child {
					continue
				}
			}
			switch u.Kind {
			case "agent_message_chunk":
				if cur == nil {
					cur, at = &strings.Builder{}, e.TS
				} else if gap {
					cur.WriteString("\n\n")
				}
				gap = false
				cur.WriteString(u.Content.Text)
			case "tool_call":
				gap = cur != nil
			}
		case hub.EvVoiceTurn:
			// A live call's line (hub/voice.go): the person's as user, the voice assistant's as agent, both marked voice.
			// The same turn again replaces its text in place.
			flush()
			role := "user"
			if e.Role == "assistant" {
				role = "agent"
			}
			if i, ok := voiceAt[e.Turn]; ok {
				out[i]["text"] = e.Text
				continue
			}
			voiceAt[e.Turn] = len(out)
			out = append(out, map[string]any{"role": role, "text": e.Text, "at": e.TS, "voice": true})
		case hub.EvTurnEnd:
			flush()
		}
	}
	flush()
	if last > 0 && len(out) > last {
		out = out[len(out)-last:]
	}
	return out
}

func (h workHost) Sessions(cwd string, tags map[string]string) []map[string]any {
	list := h.s.Hub.List()
	sort.SliceStable(list, func(i, j int) bool { return list[i].UpdatedAt > list[j].UpdatedAt })
	out := []map[string]any{}
	for _, x := range list {
		if (cwd == "" || x.Cwd == cwd) && hub.HasTags(x.Tags, tags) {
			out = append(out, h.view(x, nil))
		}
	}
	// Other computers' sessions after this one's ("<host>:<id>", as `gerdr session list` shows them): a worker here
	// hands work to a session there that reports back to it, and a panel must see that it is waiting on it. Return the
	// cached list immediately and refresh stale hosts in the background so panel views never block on a slow relay.
	for _, raw := range h.s.hostSessionsCached(5 * time.Second) {
		var x hub.Summary
		if json.Unmarshal(raw, &x) != nil || x.ID == "" {
			continue
		}
		if (cwd == "" || x.Cwd == cwd) && hub.HasTags(x.Tags, tags) {
			out = append(out, h.view(x, nil))
		}
	}
	return out
}

// Close is `gerdr session close`: the agent side stops, the record stays and a later Send opens it again.
func (h workHost) Close(ctx context.Context, id string) error {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return err
	}
	return h.s.Hub.CloseUI(ctx, sess.ID())
}

func (h workHost) Tag(id string, tags map[string]string) (map[string]any, error) {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	if err := sess.SetTags(tags); err != nil {
		return nil, err
	}
	return h.view(sess.Summary(), nil), nil
}

// Mute turns do not disturb on or off for a conversation (hub Record.Muted): ctx.sessions.mute.
func (h workHost) Mute(id string, on bool) (map[string]any, error) {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	sess.SetMuted(on)
	return h.view(sess.Summary(), nil), nil
}

// Note: ctx.sessions.note. The key is scoped to the panel, so two panels' notes on one conversation don't replace
// each other.
func (h workHost) Note(ctx context.Context, panel, id, key, text, fold string, urgent bool) error {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return err
	}
	sess.DeliverNote(ctx, keyOr(panel)+":"+key, text, fold, urgent)
	return nil
}

// ownSession: a conversation the panel started (its PanelTag), for what only its own panel may do with it.
func (h workHost) ownSession(panel, id string) (*hub.Session, error) {
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	if sess.Summary().Tags[PanelTag] != keyOr(panel) {
		return nil, fmt.Errorf(i18n.S("会话 %s 不是这个面板开的", "conversation %s wasn't started by this panel"), id)
	}
	return sess, nil
}

// Pending: ctx.sessions.pending, in the add-on services' shape (addonpending.go): the tool and options of an approval,
// the questions of an ask.
func (h workHost) Pending(panel, id string) ([]map[string]any, error) {
	sess, err := h.ownSession(panel, id)
	if err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for _, r := range sess.Pending() {
		var m map[string]any
		b, _ := json.Marshal(toSvcPending(r, false))
		_ = json.Unmarshal(b, &m)
		delete(m, "muted")
		out = append(out, m)
	}
	return out, nil
}

// Answer: ctx.sessions.answer, checked against the request as an add-on's answer is (answerResponse). The runner has
// already refused a call made by an agent.
func (h workHost) Answer(panel, id, reqID string, answer json.RawMessage) error {
	sess, err := h.ownSession(panel, id)
	if err != nil {
		return err
	}
	var a svcAnswer
	if err := json.Unmarshal(answer, &a); err != nil {
		return err
	}
	pending := sess.Pending()
	i := slices.IndexFunc(pending, func(r hub.PendingReq) bool { return r.ReqID == reqID })
	if i < 0 {
		return errors.New(i18n.S("这个请求已经处理过了，或者过期了", "This request was already handled, or has expired"))
	}
	b, err := answerResponse(pending[i], a)
	if err != nil {
		return err
	}
	h.s.Log.Info("request answered by panel", "panel", keyOr(panel), "session", id, "kind", pending[i].Kind)
	return sess.Answer(reqID, b)
}

// target resolves "work" (the project's Work agent conversation) for reportTo / send; other ids pass through.
func (h workHost) target(project, id string) (string, error) {
	if id != "work" {
		return id, nil
	}
	if w := h.s.workSession(project); w != "" {
		return w, nil
	}
	return "", errors.New(i18n.S("这个面板的助手还没有对话：先打开这个面板", "this panel's agent has no conversation yet: open the panel first"))
}

func (h workHost) Send(ctx context.Context, project, id, text string, o work.SendOptions) (map[string]any, error) {
	id, err := h.target(project, id)
	if err != nil {
		return nil, err
	}
	sess, err := h.s.Hub.Session(id)
	if err != nil {
		return nil, err
	}
	blocks, err := withAttachments(text, o.Attachments)
	if err != nil {
		return nil, err
	}
	if _, err := sess.SendWith(ctx, blocks, hub.SendOpts{Urgent: o.Now, Fold: o.Fold, FoldText: o.FoldText, Show: o.Show}); err != nil {
		return nil, err
	}
	return h.view(sess.Summary(), nil), nil
}

func (h workHost) Workspaces(project string, all bool) []map[string]any {
	var l node
	if json.Unmarshal(h.s.Layout.Get(), &l) != nil {
		return []map[string]any{}
	}
	byID := map[string]hub.Summary{}
	for _, x := range h.s.Hub.List() {
		byID[x.ID] = x
	}
	c := &layoutCall{l: l}
	out := []map[string]any{}
	for _, w := range c.wss() {
		if !all && spaceOfWs(w) != spaceOr(project) {
			continue
		}
		sessions := []map[string]any{}
		for _, t := range tabsOf(w) {
			for _, p := range leaves(asNode(t["root"])) {
				if x, ok := byID[str(p, "sessionId")]; ok {
					sessions = append(sessions, h.view(x, nil))
				}
			}
		}
		out = append(out, map[string]any{"id": str(w, "id"), "name": str(w, "name"), "cwd": str(w, "cwd"), "project": spaceOfWs(w), "sessions": sessions})
	}
	return out
}

func (h workHost) Agents() []map[string]any { return h.s.Hub.Agents() }

func (h workHost) ArtifactsFolder(panel, key, name, under string) (map[string]any, error) {
	st := h.s.Artifacts
	if st == nil {
		return nil, errors.New("artifacts are off")
	}
	k := keyOr(panel)
	project, _ := work.SplitKey(k)
	p := st.ForOwner(project, SpaceName(h.s.Layout.Get(), project), artifacts.Owner{Panel: k, Task: key}, under, name)
	out := map[string]any{"path": p, "exists": false}
	// There already (the worker made it, or a record came first): it gets its identity and owner now
	if fi, err := os.Stat(p); err == nil && fi.IsDir() {
		if f, err := st.Ensure(p, artifacts.Owner{Panel: k, Task: key}, project); err == nil {
			out["exists"], out["id"] = true, f.ID
		}
	}
	return out, nil
}

func (h workHost) ArtifactsRename(panel, key, name string) (string, error) {
	if h.s.Artifacts == nil {
		return "", errors.New("artifacts are off")
	}
	o := artifacts.Owner{Panel: keyOr(panel), Task: key}
	from := h.s.Artifacts.PathOf(o)
	to, err := h.s.Artifacts.Rename(o, name)
	// The conversations working in it follow (cwd, artifacts folder; next spawn): the link left at the old path is for
	// a turn running there now, not something to lean on. A conversation whose cwd was the folder (the 内容 panel's
	// workers) kept the old path for good, and once that link went (renamed again, removed in Finder) it ran nowhere.
	if err == nil && from != "" && to != "" && to != from && h.s.Hub != nil {
		h.s.Hub.MoveDir(from, to, nil)
		// A cwd is recorded with symlinks resolved (/tmp → /private/tmp): that spelling moves too, to the same spelling
		if real, err := filepath.EvalSymlinks(filepath.Dir(from)); err == nil && real != filepath.Dir(from) {
			h.s.Hub.MoveDir(filepath.Join(real, filepath.Base(from)), filepath.Join(real, filepath.Base(to)), nil)
		}
	}
	return to, err
}

func (h workHost) ArtifactsItems(dir string) ([]map[string]any, error) {
	items, err := artifacts.Items(dir)
	if err != nil {
		return nil, err
	}
	return toMaps(items), nil
}

func (h workHost) ArtifactsRecord(dir string, item map[string]any) (map[string]any, error) {
	if h.s.Artifacts == nil {
		return nil, errors.New("artifacts are off")
	}
	var it artifacts.Item
	b, _ := json.Marshal(item)
	if err := json.Unmarshal(b, &it); err != nil {
		return nil, err
	}
	if err := it.Validate(); err != nil {
		return nil, err
	}
	if _, err := h.s.Artifacts.Ensure(dir, artifacts.Owner{}, ""); err != nil {
		return nil, err
	}
	saved, err := artifacts.Record(dir, it)
	if err != nil {
		return nil, err
	}
	return toMaps([]artifacts.Item{saved})[0], nil
}

func toMaps[T any](v []T) []map[string]any {
	out := make([]map[string]any, 0, len(v))
	b, _ := json.Marshal(v)
	_ = json.Unmarshal(b, &out)
	return out
}

func (h workHost) RecentDirs() []map[string]any {
	last := map[string]int64{}
	src := map[string]string{}
	for _, x := range h.s.Hub.List() {
		if x.Cwd == "" {
			continue
		}
		if wp := h.s.workProject(); wp != nil {
			if _, ok := wp(x.Cwd); ok {
				continue // a Work agent's conversation: gerdr's own directory, not a project
			}
		}
		if x.UpdatedAt > last[x.Cwd] {
			last[x.Cwd] = x.UpdatedAt
		}
		src[x.Cwd] = "session"
	}
	var l node
	if json.Unmarshal(h.s.Layout.Get(), &l) == nil {
		for _, w := range (&layoutCall{l: l}).wss() {
			if c := str(w, "cwd"); c != "" {
				if _, ok := src[c]; !ok {
					src[c] = "workspace"
				}
			}
		}
	}
	out := []map[string]any{}
	for p, s := range src {
		out = append(out, map[string]any{"path": p, "lastUsed": last[p], "source": s})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i]["lastUsed"].(int64), out[j]["lastUsed"].(int64)
		if a != b {
			return a > b
		}
		return out[i]["path"].(string) < out[j]["path"].(string)
	})
	return out
}

// view is a session as a function sees it. With the log, reply is what the agent said since the last message to it.
func (h workHost) view(x hub.Summary, evs []*hub.Event) map[string]any {
	v := map[string]any{
		"id": x.ID, "title": x.Title, "agent": x.Agent, "cwd": x.Cwd, "status": x.Status,
		"createdAt": x.CreatedAt, "updatedAt": x.UpdatedAt,
	}
	if x.Waiting != "" {
		v["waiting"] = x.Waiting
	}
	if x.Error != "" {
		v["error"] = x.Error
	}
	if x.WaitingSince != 0 {
		v["waitingSince"] = x.WaitingSince
	}
	if x.WaitingKind != "" {
		v["waitingKind"] = x.WaitingKind
	}
	if x.Turn != nil {
		v["turnStartedAt"] = x.Turn.StartedAt
	}
	if x.Context != nil {
		v["context"] = map[string]any{"tokens": x.Context.Tokens, "window": x.Context.Window} // as the composer shows it
	}
	v["tags"] = map[string]string{}
	if len(x.Tags) > 0 {
		v["tags"] = x.Tags
	}
	if x.ReportTo != "" {
		v["reportTo"] = x.ReportTo
	}
	if x.Muted {
		v["muted"] = true
	}
	if x.Parent != "" {
		v["parent"] = x.Parent
	}
	if x.ByPerson {
		v["byPerson"] = true // the last turn was a person typing in its chat: they saw the reply (hub.Summary.ByPerson)
	}
	if x.PersonSaid.At != 0 {
		v["personSaid"] = map[string]any{"text": x.PersonSaid.Text, "at": x.PersonSaid.At} // hub.Summary.PersonSaid
	}
	// What it started that runs on its own (subagents, background commands): a board shows a worker waiting on them as
	// waiting, not stopped, and opens a subagent's conversation (SessionChat sub)
	if len(x.Tasks) > 0 {
		ts := make([]map[string]any, 0, len(x.Tasks))
		for _, t := range x.Tasks {
			m := map[string]any{"id": t.ID, "type": t.Type, "description": t.Description, "status": t.Status, "background": t.Background, "startedAt": t.StartedAt}
			for k, s := range map[string]string{"subagent": t.Subagent, "toolCallId": t.ToolCallID, "parent": t.Parent, "progress": t.Progress} {
				if s != "" {
					m[k] = s
				}
			}
			if t.EndedAt != 0 {
				m["endedAt"] = t.EndedAt
			}
			ts = append(ts, m)
		}
		v["tasks"] = ts
	}
	if x.StopReason != "" {
		v["stopReason"] = x.StopReason
	}
	if x.StopError != "" {
		v["stopError"] = x.StopError
	}
	if x.LastText != "" {
		v["lastText"] = x.LastText
	}
	if evs != nil {
		// finalReply: its last stretch, what it said once the work was done — a reader passing a turn's result on (a
		// board telling the secretary how a followed task stands) wants that, not the running notes before each tool call
		v["reply"] = lastReply(evs)
		v["finalReply"] = finalReply(evs)
		if r := lastStop(evs); r != "" {
			v["stopReason"] = r
		}
	}
	return v
}

// lastStop: how the last turn ended (end_turn, cancelled, error, max_tokens…). A board tells "the user pressed stop"
// (cancelled) from "it stopped without saying what's next": the first is no reason to remind the worker — a reminder
// would start it again against the user's stop.
func lastStop(evs []*hub.Event) string {
	for i := len(evs) - 1; i >= 0; i-- {
		if evs[i].Kind == hub.EvUser {
			return ""
		}
		if evs[i].Kind == hub.EvTurnEnd {
			return evs[i].StopReason
		}
	}
	return ""
}

// lastReply: the agent's text after the last user message, plus how a turn ended when it didn't end normally — the
// same as `gerdr session wait` prints (cmd/gerdr/session.go replySince). Subagents' text isn't the agent's answer.
func lastReply(evs []*hub.Event) string {
	return strings.Join(replyParts(evs), "\n\n")
}

// finalReply: lastReply's last stretch of text (after its last tool call), with how the turn ended after it when that
// wasn't normally — the conclusion alone, without the notes the agent wrote before each tool call.
func finalReply(evs []*hub.Event) string {
	parts := replyParts(evs)
	n := len(parts)
	if n == 0 {
		return ""
	}
	// replyParts ends with a line of its own for an error or an abnormal stop: keep the text it follows too
	from := len(evs)
	for i := len(evs) - 1; i >= 0 && evs[i].Kind != hub.EvUser; i-- {
		from = i
	}
	ended := false
	for _, e := range evs[from:] {
		if e.Kind == hub.EvTurnEnd {
			ended = e.Error != "" || (e.StopReason != "" && e.StopReason != "end_turn")
		}
	}
	if ended && n > 1 {
		return parts[n-2] + "\n\n" + parts[n-1]
	}
	return parts[n-1]
}

// replyParts: lastReply's paragraphs, one per stretch of text between tool calls. The last is what the agent said
// once its work was done (or how the turn ended), what a reader that wants only the conclusion takes.
func replyParts(evs []*hub.Event) []string {
	return replyPartsAfter(evs, 0)
}

// replyPartsAfter: replyParts, leaving out events up to seq too (what a reader was already given). A report needs it:
// turns a background task wakes start with no user message, so "after the last user message" would hand the
// coordinator the earlier turn's text again each time, and the new turn's lines never (t255).
func replyPartsAfter(evs []*hub.Event, seq int64) []string {
	from := 0
	for i, e := range evs {
		if e.Kind == hub.EvUser || (seq > 0 && e.Seq <= seq) {
			from = i + 1
		}
	}
	var parts []string
	var cur strings.Builder
	flush := func() {
		if t := strings.TrimSpace(cur.String()); t != "" {
			parts = append(parts, t)
		}
		cur.Reset()
	}
	for _, e := range evs[from:] {
		switch e.Kind {
		case hub.EvUpdate:
			var u struct {
				Kind    string `json:"sessionUpdate"`
				Content struct {
					Text string `json:"text"`
				} `json:"content"`
				Meta map[string]any `json:"_meta"`
			}
			if json.Unmarshal(e.Update, &u) != nil {
				continue
			}
			if g, ok := u.Meta["gerdr"].(map[string]any); ok {
				if _, sub := g["subagent"]; sub {
					continue
				}
				if _, child := g["parentToolCallId"]; child {
					continue
				}
			}
			switch u.Kind {
			case "agent_message_chunk":
				cur.WriteString(u.Content.Text)
			case "tool_call":
				flush() // text before and after a tool call are separate paragraphs
			}
		case hub.EvAsk, hub.EvPermission:
			flush() // Interactions may come from hidden tools, with no separate tool_call event.
		case hub.EvTurnEnd:
			flush()
			if e.Error != "" {
				parts = append(parts, i18n.S("出错：", "Error: ")+e.Error)
			} else if e.StopReason != "" && e.StopReason != "end_turn" {
				parts = append(parts, i18n.S("这一轮结束：", "Turn ended: ")+e.StopReason)
			}
		}
	}
	flush()
	return parts
}

// PanelTag is the tag naming the panel (its Work key) a conversation was started by (ctx.sessions.start).
const PanelTag = "panel"

// keyOr: a Work key, "" meaning the default project's own Work.
func keyOr(key string) string {
	if key == "" {
		return DefaultSpace
	}
	return key
}

// spaceOr: the layout space of a Work key. A panel (work.SplitKey "<project>/<panel>") is in its project's space: its
// conversations go into that project's Code workspaces.
func spaceOr(project string) string {
	project, _, _ = strings.Cut(project, "/")
	if project == "" {
		return DefaultSpace
	}
	return project
}

// defaultAgent: Settings' default agent (config.json defaultAgent), else claude.
func (s *Server) defaultAgent() string {
	var c struct {
		DefaultAgent string `json:"defaultAgent"`
	}
	if s.Config != nil {
		_ = json.Unmarshal(s.Config.Get(), &c)
	}
	if c.DefaultAgent == "" {
		return "claude"
	}
	return c.DefaultAgent
}

// workSession: the project's current Work agent conversation (config.json workSessions, kept by the UI), "" if none.
func (s *Server) workSession(project string) string {
	var c struct {
		WorkSessions map[string]string `json:"workSessions"`
		WorkSession  string            `json:"workSession"` // before projects: the default project's
	}
	if s.Config != nil {
		_ = json.Unmarshal(s.Config.Get(), &c)
	}
	sp := spaceOr(project)
	if id := c.WorkSessions[sp]; id != "" {
		return id
	}
	if sp == DefaultSpace {
		return c.WorkSession
	}
	return ""
}

// placeSession puts a conversation started by a Work function into its project's Code layout, so it's in the window
// (and kept alive, see layout.ts) whether or not a window is open now: a new tab in workspace wsID, else in the
// workspace whose directory is cwd (or the closest one above it), else in a new workspace for cwd. wsID "new" always
// makes a new one (the user picked that over the match). Tabs stay
// where the user is looking: the active tab doesn't change. real is cwd with symlinks resolved (what the hub keeps:
// /tmp/x is /private/tmp/x on macOS); a workspace's directory is matched against both, as typed in the UI either way.
func (s *Server) placeSession(project, id, cwd, real, wsID string) error {
	return s.placeSessionWith(project, id, func(c *layoutCall, space string) (node, error) {
		return pickWorkspace(c, space, cwd, real, wsID)
	})
}

// placeSessionWith puts session id as a new tab in the workspace pick chooses (it may add one) in project's Code layout.
func (s *Server) placeSessionWith(project, id string, pick func(c *layoutCall, space string) (node, error)) error {
	layoutMu.Lock()
	defer layoutMu.Unlock()
	raw := s.Layout.Get()
	// A conversation of a panel with panes of its own goes in the panel's layout, not Code's (panellayout.go)
	panel := s.ownerPanel(id)
	if panel != "" {
		raw = s.PanelLayouts()[panel]
		// Match or create a workspace in the panel's project, even when the caller is in another project.
		project, _ = work.SplitKey(panel)
	}
	var l node
	if json.Unmarshal(raw, &l) != nil || l == nil || (panel == "" && len(arr(l, "workspaces")) == 0) {
		if panel == "" {
			return errors.New("no layout yet: open Gerdr's window once")
		}
		l = node{"version": 1, "workspaces": []any{}}
	}
	space := spaceOr(project)
	c := &layoutCall{l: l, space: space}
	w, err := pick(c, space)
	if err != nil {
		return err
	}
	p := node{"type": "pane", "id": rid("p"), "sessionId": id}
	t := node{"id": rid("t"), "root": p, "focus": p["id"]}
	c.insertTab(w, t, 0)
	c.normalize()
	b, err := json.Marshal(c.l)
	if err != nil {
		return err
	}
	out := json.RawMessage(b) // not []byte: that would go out to the windows as a base64 string, which they drop
	if panel != "" {
		return s.putPanelLayout(panel, out, "gerdr-work")
	}
	if err := s.Layout.Set(out); err != nil {
		return err
	}
	if s.Hub != nil {
		s.Hub.Broadcast("layout", map[string]any{"data": out, "client": "gerdr-work"})
	}
	return nil
}

// pickWorkspace: placeSession's choice of workspace (see there).
func pickWorkspace(c *layoutCall, space, cwd, real, wsID string) (node, error) {
	var w node
	best := -1
	for _, x := range c.wss() {
		if spaceOfWs(x) != space || wsID == "new" {
			continue
		}
		if wsID != "" {
			break // looked up below, by id, number or label
		}
		wc := strings.TrimSuffix(str(x, "cwd"), "/")
		if wc == "" {
			continue
		}
		if wc == cwd || wc == real {
			w = x
			break
		}
		if (strings.HasPrefix(cwd, wc+"/") || strings.HasPrefix(real, wc+"/")) && len(wc) > best {
			w, best = x, len(wc)
		}
	}
	if wsID != "" && wsID != "new" {
		var err error
		if w, err = c.workspace(wsID); err != nil {
			return nil, fmt.Errorf("%w (project %q)", err, space)
		}
	}
	if w == nil {
		w, _ = c.newWorkspace(filepath.Base(cwd), cwd, space)
	}
	return w, nil
}

// maxInlineImage: a bigger image goes as a file link instead (the agent reads it with its tools), as from the composer.
const maxInlineImage = 10 << 20

// withAttachments is a message the way the composer builds one (packages/chat Composer.send): the attachments first,
// an image as the image itself, anything else as a file:// link, then the text.
func withAttachments(text string, paths []string) ([]acp.ContentBlock, error) {
	var out []acp.ContentBlock
	for _, p := range paths {
		if strings.HasPrefix(p, "~/") {
			if home, err := os.UserHomeDir(); err == nil {
				p = filepath.Join(home, p[2:])
			}
		}
		if !filepath.IsAbs(p) {
			return nil, fmt.Errorf("attachment %q: an absolute path on this machine (POST /api/fs/upload gives one)", p)
		}
		st, err := os.Stat(p)
		if err != nil || st.IsDir() {
			return nil, fmt.Errorf("attachment %q: no such file", p)
		}
		mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(p)))
		if i := strings.IndexByte(mt, ';'); i >= 0 {
			mt = mt[:i]
		}
		switch mt {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			if st.Size() <= maxInlineImage {
				b, err := os.ReadFile(p)
				if err != nil {
					return nil, err
				}
				out = append(out, acp.ImageBlock(base64.StdEncoding.EncodeToString(b), mt))
				continue
			}
		}
		out = append(out, acp.ResourceLinkBlock(filepath.Base(p), "file://"+p))
	}
	if strings.TrimSpace(text) != "" {
		out = append(out, acp.TextBlock(text))
	}
	return out, nil
}

func (s *Server) workDir(project string) (string, error) {
	if s.Work == nil {
		return "", errors.New("no panel runner")
	}
	return s.Work.Dir(project)
}

// SessionsChanged: ctx.sessions.changed. Follows the conversations as the chat does (a hub subscription watching
// their logs): a new event past what they had, or a different status, is a move.
func (h workHost) SessionsChanged(ctx context.Context, ids []string, timeout time.Duration) ([]string, error) {
	type mark struct {
		seq    int64
		status string
	}
	before := map[string]mark{}
	since := map[string]int64{}
	for _, id := range ids {
		s, err := h.s.Hub.Session(id)
		if err != nil {
			continue
		}
		sum := s.Summary()
		before[id] = mark{sum.LastSeq, sum.Status}
		since[id] = sum.LastSeq
	}
	if len(before) == 0 {
		return nil, fmt.Errorf("没有这些会话")
	}
	sub := h.s.Hub.Subscribe()
	defer h.s.Hub.Unsubscribe(sub)
	watch := make([]string, 0, len(before))
	for id := range before {
		watch = append(watch, id)
	}
	h.s.Hub.Watch(sub, watch, since)
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return []string{}, nil
		case <-timer.C:
			return []string{}, nil
		case m, ok := <-sub.C():
			if !ok {
				return []string{}, nil
			}
			b, watched := before[m.ID]
			if !watched {
				continue
			}
			moved := false
			switch m.T {
			case "events":
				// The first frame repeats what it had (a reset after a restart): only events past it count
				for _, e := range m.Events {
					if e.Seq > b.seq {
						moved = true
					}
				}
			case "session":
				moved = m.Session != nil && (m.Session.Status != b.status || m.Session.LastSeq > b.seq)
			case "session_removed":
				moved = true
			}
			if moved {
				return []string{m.ID}, nil
			}
		}
	}
}
