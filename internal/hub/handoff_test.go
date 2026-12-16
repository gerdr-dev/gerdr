package hub

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/chatlog"
)

func upd(v map[string]any) *Event {
	raw, _ := json.Marshal(v)
	return &Event{Kind: EvUpdate, Update: raw}
}

func agentText(text string) *Event {
	return upd(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": text}})
}

// A Claude Code conversation handed to Codex: the history is copied in front, a handoff notice follows, the first message
// after it carries the earlier conversation (once), and nothing before the notice can be rewound.
func TestHandoff(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	src := Record{ID: "old", Agent: "claude", Cwd: "/tmp", Title: "修登录页", TitleKey: "k"}
	evs := []*Event{
		msg("u1", "登录页打不开，帮我看看"),
		{Kind: EvTurnStart, MessageID: "u1"},
		agentText("我先看一下路由。"),
		upd(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read src/router.ts", "status": "pending"}),
		upd(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed",
			"content": []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": "export const routes = []"}}}}),
		upd(map[string]any{"sessionUpdate": "agent_thought_chunk", "content": map[string]any{"type": "text", "text": "秘密的思考"}}),
		agentText("路由表是空的。"),
		{Kind: EvTurnEnd, MessageID: "u1", Error: "usage limit reached"},
	}
	s := newSession(h, Record{ID: "new", Agent: "codex", Cwd: "/tmp"})
	h.register(s)
	h.adoptHistory(s, src, evs)

	got := s.Events()
	if len(got) != len(evs)+1 || got[len(got)-1].Kind != EvNotice || got[len(got)-1].Level != handoffLevel {
		t.Fatalf("log: %d events, last %+v", len(got), got[len(got)-1])
	}
	if s.rec.Title != "修登录页" || s.rec.CustomTitle || s.rec.TitleKey != "k" || s.rec.Handoff == nil || s.rec.Handoff.Agent != "claude" {
		t.Fatalf("record: %+v", s.rec)
	}

	p := s.pendingHandoff()
	if len(p) != 1 {
		t.Fatalf("pending %d", len(p))
	}
	txt := p[0].Text.Text
	for _, want := range []string{`<gerdr-handoff from="Claude Code">`, "## User\n登录页打不开", "## Assistant\n我先看一下路由。", "- tool: Read src/router.ts", "路由表是空的。", "usage limit reached", "</gerdr-handoff>"} {
		if !strings.Contains(txt, want) {
			t.Errorf("block lacks %q:\n%s", want, txt)
		}
	}
	if strings.Contains(txt, "秘密的思考") || strings.Contains(txt, "export const routes") {
		t.Errorf("thoughts / tool output inline:\n%s", txt)
	}
	full, err := os.ReadFile(s.handoffFile())
	if err != nil || !strings.Contains(string(full), "export const routes") || !strings.Contains(txt, s.handoffFile()) {
		t.Fatalf("full transcript file: %v\n%s", err, full)
	}
	raw, _ := json.Marshal(p[0])
	if !isHandoffBlock(raw) || contentText([]json.RawMessage{raw}) != "" {
		t.Error("the block must not count as something the user said")
	}

	// Carried once: after a user message it's no longer pending
	s.emit(msg("u2", "接着修"))
	if p := s.pendingHandoff(); len(p) != 0 {
		t.Fatalf("carried twice")
	}
	if _, _, _, err := chatlog.RewindPoint(s.Events(), "u1"); !errors.Is(err, chatlog.ErrBeforeHandoff) {
		t.Fatalf("rewind before the handoff: %v", err)
	}
	if _, _, _, err := chatlog.RewindPoint(s.Events(), "u2"); err != nil {
		t.Fatalf("rewind after the handoff: %v", err)
	}
}

// Handing over again: the earlier handoff block isn't repeated inside the new one (its history is in the log already).
func TestHandoffChained(t *testing.T) {
	block := `{"type":"text","text":"<gerdr-handoff from=\"Claude Code\">\nold stuff\n</gerdr-handoff>\n"}`
	evs := []*Event{
		msg("u1", "第一句"),
		agentText("好的"),
		{Kind: EvNotice, Level: handoffLevel, Text: "换 Codex 接着聊"},
		{Kind: EvUser, MessageID: "u2", Content: []json.RawMessage{json.RawMessage(block), json.RawMessage(`{"type":"text","text":"第二句"}`)}},
	}
	out := renderHandoff(evs, false)
	if strings.Contains(out, "old stuff") || !strings.Contains(out, "第一句") || !strings.Contains(out, "## User\n第二句") || !strings.Contains(out, "(换 Codex 接着聊)") {
		t.Fatalf("render:\n%s", out)
	}
}

// A long conversation keeps its most recent part inline, starting at a message.
func TestHandoffLong(t *testing.T) {
	var evs []*Event
	for i := 0; i < 400; i++ {
		evs = append(evs, msg("u", "问题"), agentText(strings.Repeat("长回答", 100)))
	}
	evs = append(evs, msg("last", "最后一个问题"))
	b := handoffBlock(renderHandoff(evs, false), "Claude Code", "Codex", "/x/full.md")
	if !strings.Contains(b, "only its most recent part") || !strings.Contains(b, "<transcript>\n## ") || !strings.Contains(b, "最后一个问题") {
		t.Fatalf("cut:\n%s", b[:500])
	}
	if n := len([]rune(b)); n > handoffInline+2000 {
		t.Fatalf("too long: %d", n)
	}
}

func TestHandoffTitle(t *testing.T) {
	if got := handoffTitle(`<gerdr-handoff from="Claude Native"> The user started thi`); got != "接着 Claude Native 的对话" {
		t.Fatalf("handoff title: %q", got)
	}
	if got := handoffTitle("登录页打不开"); got != "登录页打不开" {
		t.Fatalf("plain title changed: %q", got)
	}
}

// A fork (CreateOptions.Fork) carries the history the same way as a handoff, but tells the agent it is a branch that
// goes its own way, whether it is the same agent or another.
func TestForkBlock(t *testing.T) {
	if forkTitle("修登录页") != "Fork: 修登录页" || forkTitle("") != "Fork" {
		t.Fatal(forkTitle("修登录页"))
	}
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	src := Record{ID: "old", Agent: "claude", Cwd: "/tmp", Title: forkTitle("修登录页")}
	s := newSession(h, Record{ID: "new", Agent: "claude", Cwd: "/tmp"})
	h.register(s)
	h.adoptHistoryNote(s, src, []*Event{msg("u1", "登录页打不开"), agentText("路由表是空的。")}, "forked", true)
	if s.rec.Title != "Fork: 修登录页" || s.rec.CustomTitle || s.rec.Handoff == nil || !s.rec.Handoff.Fork {
		t.Fatalf("record: %+v", s.rec)
	}
	p := s.pendingHandoff()
	if len(p) != 1 {
		t.Fatalf("pending %d", len(p))
	}
	txt := p[0].Text.Text
	for _, want := range []string{`<gerdr-handoff from="Claude Code">`, "has forked it", "with you (Claude Code) in another session", "路由表是空的。"} {
		if !strings.Contains(txt, want) {
			t.Errorf("block lacks %q:\n%s", want, txt)
		}
	}
	if strings.Contains(txt, "another coding agent") {
		t.Errorf("same agent called another:\n%s", txt)
	}
}

// A fork's auto title counts only what was said since the fork, starting at its first message, keeps the "Fork: "
// prefix, and stops being a fork's after a /clear.
func TestForkAutoTitle(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	// The model's answers, ready in Complete's cache: no agent is run
	answer := func(prompts []string, title string) {
		c := &completeCall{done: make(chan struct{}), text: title, at: time.Now()}
		close(c.done)
		completeMu.Lock()
		completeCache["claude\x00"+buildTitlePrompt(prompts)] = c
		completeMu.Unlock()
	}
	src := Record{ID: "old", Agent: "claude", AgentSessionID: "a0", Cwd: "/tmp", Title: forkTitle("修登录页")}
	s := newSession(h, Record{ID: "new", Agent: "claude", AgentSessionID: "a1", Cwd: "/tmp"})
	h.register(s)
	old := []*Event{msg("u1", "登录页打不开"), msg("u2", "改路由"), msg("u3", "提交吧")}
	h.adoptHistoryNote(s, src, old, "forked", true)
	if p, fork := s.contextPrompts(); len(p) != 0 || !fork {
		t.Fatalf("right after the fork: %q fork=%v", p, fork)
	}
	s.emit(msg("f1", "换成 Redis 试试"))
	answer([]string{"换成 Redis 试试"}, "改用 Redis")
	s.autoTitle()
	if s.rec.Title != "Fork: 改用 Redis" {
		t.Fatalf("first message: %+v", s.rec)
	}
	s.emit(msg("f2", "加上过期时间"))
	s.emit(msg("f3", "写个测试"))
	answer([]string{"换成 Redis 试试", "加上过期时间", "写个测试"}, "Redis 缓存与过期")
	s.autoTitle()
	if s.rec.Title != "Fork: Redis 缓存与过期" {
		t.Fatalf("third message: %+v", s.rec)
	}
	s.SetAutoTitle("Redis 缓存")
	if s.rec.Title != "Fork: Redis 缓存" {
		t.Fatalf("plugin title %q", s.rec.Title)
	}
	s.emit(&Event{Kind: EvNotice, Level: "clear"})
	if s.inFork() {
		t.Fatal("still a fork after /clear")
	}
}

// A fork with the same engine: the agent copies its own session, so the fork resumes that copy with nothing carried
// as text; the settings come along, and naming starts at the fork.
func TestForkSameEngine(t *testing.T) {
	src, _ := startFake(t, false)
	h := src.h
	src.mu.Lock()
	src.rec.Title, src.rec.Mode, src.rec.Config = "修登录页", "plan", map[string]string{"model": "m1"}
	src.mu.Unlock()
	src.emit(msg("u1", "登录页打不开"))
	src.emit(agentText("路由表是空的。"))
	evs := src.Events()
	rec := src.rec
	rec.Title = forkTitle(rec.Title)
	s, err := h.forkSame(context.Background(), CreateOptions{Agent: "fake", Project: "p1", Tags: map[string]string{"k": "v"}}, rec, evs, "", false)
	if err != nil {
		t.Fatal(err)
	}
	if s.rec.AgentSessionID != "a1-fork" || s.rec.Title != "Fork: 修登录页" || s.rec.CustomTitle || s.rec.Mode != "plan" ||
		s.rec.Config["model"] != "m1" || s.rec.Project != "p1" || s.rec.Tags["k"] != "v" || !s.rec.GerdrOnly || s.rec.Handoff != nil || s.attached {
		t.Fatalf("record: %+v", s.rec)
	}
	got := s.Events()
	if len(got) != len(evs)+1 || got[len(got)-1].Level != forkLevel {
		t.Fatalf("log: %d events, last %+v", len(got), got[len(got)-1])
	}
	if p := s.pendingHandoff(); len(p) != 0 {
		t.Fatal("history sent as text to an agent that already has it")
	}
	if p, fork := s.contextPrompts(); len(p) != 0 || !fork {
		t.Fatalf("prompts %q fork=%v", p, fork)
	}
	if _, _, _, err := chatlog.RewindPoint(got, "u1"); err != nil {
		t.Fatalf("rewind past the fork: %v", err)
	}
	if h.FindByAgent("fake", "a1-fork") != s || src.rec.AgentSessionID != "a1" {
		t.Fatal("registration / source changed")
	}
	if _, err := h.forkSame(context.Background(), CreateOptions{Agent: "codex"}, rec, evs, "", false); !errors.Is(err, errOtherEngine) {
		t.Fatalf("another engine: %v", err)
	}
}

// A fork while a turn runs takes the log up to the message that started it; a turn nobody sent, up to the last end.
func TestForkCut(t *testing.T) {
	evs := []*Event{
		{Kind: EvUser, MessageID: "m1"},
		{Kind: EvUpdate},
		{Kind: EvTurnEnd},
		{Kind: EvUser, MessageID: "m2"},
		{Kind: EvUpdate},
		{Kind: EvUser, MessageID: "m3", Steer: true},
	}
	if got := forkCut(evs, "m2"); got != 3 {
		t.Fatalf("user turn: %d", got)
	}
	if got := forkCut(evs[:5], ""); got != 3 {
		t.Fatalf("auto turn: %d", got)
	}
	if got := forkCut(evs[:2], "m1"); got != 0 {
		t.Fatalf("first turn: %d", got)
	}
}

// Forking a session whose turn is running: the fork gets what was settled before that turn, the agent is asked to cut
// its copy there too, and switching agents (not a fork) still waits for the turn.
func TestForkWhileRunning(t *testing.T) {
	src, f := startFake(t, false)
	h := src.h
	src.emit(msg("u1", "登录页打不开"))
	src.emit(agentText("路由表是空的。"))
	src.emit(&Event{Kind: EvTurnEnd, MessageID: "u1"})
	src.emit(msg("u2", "再看看样式"))
	src.emit(agentText("正在看"))
	src.mu.Lock()
	src.running, src.turnMsg = true, "u2"
	src.mu.Unlock()
	defer func() {
		src.mu.Lock()
		src.running, src.turnMsg = false, ""
		src.mu.Unlock()
	}()

	s, err := h.continueFrom(context.Background(), CreateOptions{Agent: "fake", ContinueFrom: src.ID(), Fork: true})
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	before := f.forkBefore
	f.mu.Unlock()
	if before != "u2" || s.rec.AgentSessionID != "a1-fork" {
		t.Fatalf("agent copy: before=%q sid=%q", before, s.rec.AgentSessionID)
	}
	got := s.Events()
	if len(got) != 4 || got[len(got)-1].Level != forkLevel {
		t.Fatalf("log: %d events", len(got))
	}
	for _, e := range got {
		if e.MessageID == "u2" {
			t.Fatal("the running turn came along")
		}
	}
	if _, err := h.continueFrom(context.Background(), CreateOptions{Agent: "codex", ContinueFrom: src.ID()}); err == nil {
		t.Fatal("switched agents mid-turn")
	}
}

// Forking from a reply the person picked: the fork ends before the next user message, the agent is told to cut its
// copy exactly there, and what came after (another direction talked over) stays behind.
func TestForkFromReply(t *testing.T) {
	src, f := startFake(t, false)
	h := src.h
	src.emit(msg("u1", "方案 A 怎么做"))
	src.emit(agentText("方案 A：先改路由。"))
	src.emit(&Event{Kind: EvTurnEnd, MessageID: "u1"})
	src.emit(msg("u2", "方案 B 呢"))
	src.emit(agentText("方案 B：换框架。"))
	src.emit(&Event{Kind: EvTurnEnd, MessageID: "u2"})

	s, err := h.continueFrom(context.Background(), CreateOptions{Agent: "fake", ContinueFrom: src.ID(), Fork: true, ForkBefore: "u2"})
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	before, exact := f.forkBefore, f.forkExact
	f.mu.Unlock()
	if before != "u2" || !exact || s.rec.AgentSessionID != "a1-fork" {
		t.Fatalf("agent copy: before=%q exact=%v sid=%q", before, exact, s.rec.AgentSessionID)
	}
	got := s.Events()
	if len(got) != 4 || got[len(got)-1].Level != forkLevel {
		t.Fatalf("log: %d events", len(got))
	}
	for _, e := range got {
		if e.MessageID == "u2" {
			t.Fatal("what came after the reply came along")
		}
	}
	if n := len(src.Events()); n != 6 {
		t.Fatalf("the original changed: %d events", n)
	}
	if _, err := h.continueFrom(context.Background(), CreateOptions{Agent: "fake", ContinueFrom: src.ID(), Fork: true, ForkBefore: "nope"}); err == nil {
		t.Fatal("forked at a message that isn't there")
	}
}

// forkAt: a pick before a running turn's cut moves it there (exact); one at or past it leaves the running cut; an
// interjection or a missing message is refused.
func TestForkAt(t *testing.T) {
	evs := []*Event{
		{Kind: EvUser, MessageID: "m1"},
		{Kind: EvTurnEnd},
		{Kind: EvUser, MessageID: "m2"},
		{Kind: EvUser, MessageID: "m3", Steer: true},
		{Kind: EvTurnEnd},
		{Kind: EvUser, MessageID: "m4"},
	}
	if end, before, exact, err := forkAt(evs, "m2", len(evs), ""); err != nil || end != 2 || before != "m2" || !exact {
		t.Fatalf("settled: %d %q %v %v", end, before, exact, err)
	}
	if end, before, exact, err := forkAt(evs, "m4", 5, "m4"); err != nil || end != 5 || before != "m4" || exact {
		t.Fatalf("at the running turn: %d %q %v %v", end, before, exact, err)
	}
	if _, _, _, err := forkAt(evs, "m3", len(evs), ""); err == nil {
		t.Fatal("cut at an interjection")
	}
	if _, _, _, err := forkAt(evs, "nope", len(evs), ""); err == nil {
		t.Fatal("cut at a missing message")
	}
}

// The user messages copied in by a handoff never reached the new agent session, so they don't stop ensureAttached from
// replacing it when it can't be reattached (codex hasn't written a thread nobody spoke to: "no rollout found").
func TestAgentHeardUserAfterHandoff(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := newSession(h, Record{ID: "new", Agent: "codex", Cwd: "/tmp"})
	h.register(s)
	h.adoptHistory(s, Record{ID: "old", Agent: "codex", Cwd: "/tmp"}, []*Event{msg("u1", "之前说的"), agentText("好")})
	if s.agentHeardUser() {
		t.Fatal("copied messages counted as said to the new agent session")
	}
	s.emit(msg("u2", "接着说"))
	if !s.agentHeardUser() {
		t.Fatal("a message after the handoff not counted")
	}
}

func TestForkInheritsAgentPluginsOnly(t *testing.T) {
	src, _ := startFake(t, false)
	src.mu.Lock()
	src.rec.Tags = map[string]string{"agentPlugins": "video,game", "task": "source"}
	src.mu.Unlock()
	src.emit(msg("u1", "test"))
	src.emit(agentText("ok"))
	fork, err := src.h.Create(context.Background(), CreateOptions{Agent: "fake", ContinueFrom: src.rec.ID, Fork: true, Tags: map[string]string{"task": "target"}})
	if err != nil {
		t.Fatal(err)
	}
	if fork.rec.Tags["agentPlugins"] != "video,game" || fork.rec.Tags["task"] != "target" {
		t.Fatal(fork.rec.Tags)
	}
}

// A switch of agents stays in the panel that started the conversation: its tags come along, but a task's (one worker
// per task), and the ones given win.
func TestSwitchTags(t *testing.T) {
	got := switchTags(map[string]string{"panel": "default/content", "content": "c4", "task": "t1"}, map[string]string{"agentPlugins": "video", "content": "c5"})
	want := map[string]string{"panel": "default/content", "content": "c5", "agentPlugins": "video"}
	if !maps.Equal(got, want) {
		t.Fatal(got)
	}
	if switchTags(map[string]string{"task": "t1"}, nil) != nil {
		t.Fatal("nothing to carry should stay nil")
	}
}
