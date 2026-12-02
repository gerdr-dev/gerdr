package native

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

// 假的 Chat Completions：每次请求交给 script，它看请求里的消息决定回什么。
type fakeLLM struct {
	t      *testing.T
	mu     sync.Mutex
	reqs   []map[string]any
	auths  []string // each request's Authorization header
	script func(n int, msgs []any) reply
}

// reply：一次回复。text 正文；calls 工具调用（name → args JSON）；delay 每片之间等多久（测打断）。
// input: the prompt_tokens to report (0 = 100); status: answer with this HTTP error instead; empty: a 200 whose
// stream holds nothing (no content, no finish_reason, no usage), as a broken upstream sent.
type reply struct {
	text   string
	calls  [][2]string
	delay  time.Duration
	input  int
	status int
	empty  bool
}

func (f *fakeLLM) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	b, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(b, &body)
	f.mu.Lock()
	f.reqs = append(f.reqs, body)
	f.auths = append(f.auths, r.Header.Get("Authorization"))
	n := len(f.reqs) - 1
	f.mu.Unlock()
	msgs, _ := body["messages"].([]any)
	rep := f.script(n, msgs)
	if rep.status != 0 {
		http.Error(w, `{"error":{"message":"upstream exploded"}}`, rep.status)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	fl := w.(http.Flusher)
	if rep.empty {
		fmt.Fprint(w, "data: [DONE]\n\n")
		fl.Flush()
		return
	}
	chunk := func(v any) {
		bb, _ := json.Marshal(v)
		fmt.Fprintf(w, "data: %s\n\n", bb)
		fl.Flush()
	}
	for _, word := range strings.SplitAfter(rep.text, " ") {
		if word == "" {
			continue
		}
		if rep.delay > 0 {
			select {
			case <-time.After(rep.delay):
			case <-r.Context().Done():
				return
			}
		}
		chunk(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": word}}}})
	}
	for i, c := range rep.calls {
		chunk(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"tool_calls": []any{map[string]any{
			"index": i, "id": fmt.Sprintf("call_%d_%d", n, i), "function": map[string]any{"name": c[0], "arguments": c[1]},
		}}}}}})
	}
	finish := "stop"
	if len(rep.calls) > 0 {
		finish = "tool_calls"
	}
	chunk(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": finish}}})
	input := rep.input
	if input == 0 {
		input = 100
	}
	chunk(map[string]any{"choices": []any{}, "usage": map[string]any{"prompt_tokens": input, "completion_tokens": 10}})
	fmt.Fprint(w, "data: [DONE]\n\n")
	fl.Flush()
}

func (f *fakeLLM) request(i int) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	if i < 0 {
		i += len(f.reqs)
	}
	return f.reqs[i]
}

func (f *fakeLLM) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.reqs)
}

// lastUser：消息列表里最后一条 user 的文字。
func lastUser(msgs []any) string {
	for i := len(msgs) - 1; i >= 0; i-- {
		m := msgs[i].(map[string]any)
		if m["role"] == "user" {
			if s, ok := m["content"].(string); ok {
				return s
			}
			b, _ := json.Marshal(m["content"])
			return string(b)
		}
	}
	return ""
}

func lastRole(msgs []any) string {
	if len(msgs) == 0 {
		return ""
	}
	return msgs[len(msgs)-1].(map[string]any)["role"].(string)
}

type handler struct {
	mu      sync.Mutex
	updates []acp.SessionNotification
	perm    func(acp.RequestPermissionRequest) string
	asks    int
}

func (h *handler) OnUpdate(n acp.SessionNotification) {
	h.mu.Lock()
	h.updates = append(h.updates, n)
	h.mu.Unlock()
}

func (h *handler) OnPermission(ctx context.Context, req acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	opt := "allow_once"
	if h.perm != nil {
		opt = h.perm(req)
	}
	return acp.RequestPermissionResponse{Outcome: acp.RequestPermissionOutcome{Selected: &acp.RequestPermissionOutcomeSelected{OptionId: acp.PermissionOptionId(opt)}}}, nil
}

func (h *handler) OnAsk(ctx context.Context, req acpx.AskRequest) (acpx.AskResponse, error) {
	h.mu.Lock()
	h.asks++
	h.mu.Unlock()
	return acpx.AskResponse{Answers: map[string][]string{"0": {req.Questions[0].Options[0].Label}}}, nil
}

// toolUpdates：某个 tool call 的所有更新（开始 + 后续），按到达顺序。
func (h *handler) toolStatus(id string) acp.ToolCallStatus {
	h.mu.Lock()
	defer h.mu.Unlock()
	var st acp.ToolCallStatus
	for _, n := range h.updates {
		if tc := n.Update.ToolCall; tc != nil && string(tc.ToolCallId) == id {
			st = tc.Status
		}
		if tu := n.Update.ToolCallUpdate; tu != nil && string(tu.ToolCallId) == id && tu.Status != nil {
			st = *tu.Status
		}
	}
	return st
}

type env struct {
	t   *testing.T
	llm *fakeLLM
	h   *handler
	ag  *Agent
	c   *agenthost.Host
	cwd string
}

func setup(t *testing.T, script func(n int, msgs []any) reply) *env {
	t.Helper()
	return setupModel(t, Model{ID: "fake-model", API: "chat"}, script)
}

// setupModel: setup with the fake provider serving this model (e.g. a small Window to test compaction).
func setupModel(t *testing.T, model Model, script func(n int, msgs []any) reply) *env {
	t.Helper()
	// 别读到真的 ~/.claude.json、~/.claude/skills：会把本机配的 MCP 服务器真起起来
	t.Setenv("HOME", t.TempDir())
	f := &fakeLLM{t: t, script: script}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	cwd := t.TempDir()
	cfg := Config{Providers: []Provider{{ID: "fake", BaseURL: srv.URL, APIKey: "k", Models: []Model{model}}}}
	ag := New(slog.New(slog.NewTextHandler(io.Discard, nil)), Options{Dir: dir, Config: func() Config { return cfg }})
	h := &handler{}
	c, err := agenthost.StartInProc(context.Background(), ag, h, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return &env{t: t, llm: f, h: h, ag: ag, c: c, cwd: cwd}
}

func (e *env) newSession(mode string) acp.SessionId {
	e.t.Helper()
	res, err := e.c.Conn.NewSession(context.Background(), acp.NewSessionRequest{Cwd: e.cwd, McpServers: []acp.McpServer{}, Meta: acpx.Meta(map[string]any{"mode": mode})})
	if err != nil {
		e.t.Fatal(err)
	}
	return res.SessionId
}

func (e *env) prompt(sid acp.SessionId, id, text string) (acp.PromptResponse, error) {
	return e.c.Conn.Prompt(context.Background(), acp.PromptRequest{SessionId: sid, MessageId: acp.Ptr(id), Prompt: []acp.ContentBlock{acp.TextBlock(text)}})
}

func TestToolLoop(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if lastRole(msgs) == "user" {
			return reply{text: "Let me check. ", calls: [][2]string{{"bash", `{"command":"echo hello-from-bash"}`}, {"write", `{"path":"out.txt","content":"x"}`}}}
		}
		return reply{text: "done"}
	})
	sid := e.newSession(modeBypass)
	res, err := e.prompt(sid, uuid.NewString(), "go")
	if err != nil {
		t.Fatal(err)
	}
	if res.StopReason != acp.StopReasonEndTurn {
		t.Fatalf("stop %v", res.StopReason)
	}
	if e.llm.count() != 2 {
		t.Fatalf("want 2 model calls, got %d", e.llm.count())
	}
	msgs := e.llm.request(1)["messages"].([]any)
	// system, user, assistant(tool_calls), tool, tool
	if len(msgs) != 5 || lastRole(msgs) != "tool" {
		t.Fatalf("unexpected history: %v", msgs)
	}
	if out := msgs[3].(map[string]any)["content"].(string); !strings.Contains(out, "hello-from-bash") {
		t.Fatalf("bash output missing: %q", out)
	}
	if b, _ := os.ReadFile(filepath.Join(e.cwd, "out.txt")); string(b) != "x" {
		t.Fatalf("file not written: %q", b)
	}
	if st := e.h.toolStatus("call_0_0"); st != acp.ToolCallStatusCompleted {
		t.Fatalf("tool status %v", st)
	}
}

func TestPermissionDenied(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if lastRole(msgs) == "user" {
			return reply{calls: [][2]string{{"write", `{"path":"nope.txt","content":"x"}`}, {"bash", `{"command":"ls"}`}}}
		}
		return reply{text: "ok"}
	})
	var asked []string
	e.h.perm = func(r acp.RequestPermissionRequest) string {
		asked = append(asked, *r.ToolCall.Title)
		return "reject_once"
	}
	sid := e.newSession(modeDefault)
	if _, err := e.prompt(sid, uuid.NewString(), "go"); err != nil {
		t.Fatal(err)
	}
	if len(asked) != 1 || !strings.Contains(asked[0], "nope.txt") {
		t.Fatalf("want one permission prompt for the write (ls is read-only), got %v", asked)
	}
	if _, err := os.Stat(filepath.Join(e.cwd, "nope.txt")); err == nil {
		t.Fatal("file written despite rejection")
	}
	msgs := e.llm.request(1)["messages"].([]any)
	if c := msgs[3].(map[string]any)["content"].(string); !strings.Contains(c, "declined") {
		t.Fatalf("model not told about the rejection: %q", c)
	}
}

func TestSteerDuringTool(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 1"}`}}}
		case strings.Contains(lastUser(msgs), "also this") && lastRole(msgs) == "user":
			return reply{text: "got the steer"}
		}
		return reply{text: "first answer"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan acp.PromptResponse)
	go func() {
		res, err := e.prompt(sid, uuid.NewString(), "start")
		if err != nil {
			t.Error(err)
		}
		done <- res
	}()
	time.Sleep(300 * time.Millisecond) // 在 sleep 1 里面
	steerID := uuid.NewString()
	sr, err := agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: steerID, Prompt: []acp.ContentBlock{acp.TextBlock("also this")}})
	if err != nil || sr.Outcome != acpx.SteerInjected {
		t.Fatalf("steer: %v %v", sr, err)
	}
	<-done
	// Queue state reported in order (the UI keeps the bubble at the bottom until "started", not mid-text).
	var states []string
	e.h.mu.Lock()
	for _, n := range e.h.updates {
		if u := n.Update.SessionInfoUpdate; u != nil {
			if v, ok := acpx.GetMeta(u.Meta, "steer"); ok {
				if m, _ := v.(map[string]any); m["id"] == steerID {
					states = append(states, m["state"].(string))
				}
			}
		}
	}
	e.h.mu.Unlock()
	if strings.Join(states, ",") != "queued,started" {
		t.Fatalf("steer states %v", states)
	}
	// 第二次请求：工具结果之后紧跟插的话（同一次请求带上），模型回 got the steer
	msgs := e.llm.request(1)["messages"].([]any)
	if lastRole(msgs) != "user" || !strings.Contains(lastUser(msgs), "also this") {
		t.Fatalf("steer not appended after tool result: %v", msgs)
	}
	// Wrapped as a mid-turn message, or the model treats it as a new request and stops after answering it.
	if u := lastUser(msgs); !strings.Contains(u, "sent a new message while you were working") || !strings.Contains(u, "as you continue this turn") {
		t.Fatalf("steer not wrapped: %q", u)
	}
	if e.llm.count() != 2 {
		t.Fatalf("want 2 calls, got %d", e.llm.count())
	}
	// 没在跑的时候插话 → promptRequired
	sr, _ = agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, Prompt: []acp.ContentBlock{acp.TextBlock("x")}})
	if sr.Outcome != acpx.SteerPromptRequired {
		t.Fatalf("idle steer: %v", sr.Outcome)
	}
	// Rewinding to the steer cuts right before it: the turn's tool call and result stay, the steer and what
	// followed are gone.
	if _, err := agenthost.Call[acpx.RewindResponse](context.Background(), e.c, acpx.MethodRewind, acpx.RewindRequest{SessionId: sid, MessageId: steerID}); err != nil {
		t.Fatalf("rewind to steer: %v", err)
	}
	if _, err := e.prompt(sid, uuid.NewString(), "next"); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(e.llm.request(-1)["messages"])
	if s := string(b); strings.Contains(s, "also this") || strings.Contains(s, "got the steer") || !strings.Contains(s, "sleep 1") {
		t.Fatalf("after rewind to steer: %s", s)
	}
}

// A steer sent while /compact runs is answered once the summary is in, on the compacted context. It used to be
// accepted and then left in the queue: /compact returned without looking at it (user report).
func TestSteerDuringCompact(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		switch n {
		case 0:
			return reply{text: "hello"}
		case 1: // the summary, slow enough to steer into
			return reply{text: "summary of the chat", delay: 100 * time.Millisecond}
		}
		return reply{text: "answering the steer"}
	})
	sid := e.newSession(modeBypass)
	if _, err := e.prompt(sid, uuid.NewString(), "hi"); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "/compact"); close(done) }()
	time.Sleep(150 * time.Millisecond)
	sr, err := agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: uuid.NewString(), Prompt: []acp.ContentBlock{acp.TextBlock("update the layout")}})
	if err != nil || sr.Outcome != acpx.SteerInjected {
		t.Fatalf("steer: %v %v", sr, err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("turn did not finish")
	}
	if e.llm.count() != 3 {
		t.Fatalf("want hello + summary + steer answer, got %d calls", e.llm.count())
	}
	b, _ := json.Marshal(e.llm.request(2)["messages"])
	if s := string(b); !strings.Contains(s, "summary of the chat") || !strings.Contains(s, "update the layout") || strings.Contains(s, "hello") {
		t.Fatalf("steer not answered on the compacted context: %s", s)
	}
}

func TestSteerNowInterruptsGeneration(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{text: strings.Repeat("blah ", 50), delay: 40 * time.Millisecond}
		}
		return reply{text: "answering the steer"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "talk"); close(done) }()
	time.Sleep(300 * time.Millisecond)
	agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: uuid.NewString(), Now: true, Prompt: []acp.ContentBlock{acp.TextBlock("stop and do X")}})
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("turn did not finish")
	}
	msgs := e.llm.request(1)["messages"].([]any)
	// 已经说出来的半截留着（assistant），后面是插的话
	if len(msgs) != 4 || msgs[2].(map[string]any)["role"] != "assistant" || !strings.Contains(lastUser(msgs), "stop and do X") {
		t.Fatalf("unexpected: %v", msgs)
	}
}

func TestCancelKeepsHistoryValid(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 30"}`}}}
		}
		return reply{text: "fine"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan acp.PromptResponse)
	go func() {
		res, _ := e.prompt(sid, uuid.NewString(), "long")
		done <- res
	}()
	time.Sleep(500 * time.Millisecond)
	start := time.Now()
	_ = e.c.Conn.Cancel(context.Background(), acp.CancelNotification{SessionId: sid})
	res := <-done
	if res.StopReason != acp.StopReasonCancelled {
		t.Fatalf("stop %v", res.StopReason)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("cancel did not kill the command")
	}
	if _, err := e.prompt(sid, uuid.NewString(), "next"); err != nil {
		t.Fatal(err)
	}
	msgs := e.llm.request(-1)["messages"].([]any)
	// system, user, assistant(tool_call), tool(interrupted), user(next)
	if len(msgs) != 5 || msgs[3].(map[string]any)["role"] != "tool" || !strings.Contains(msgs[3].(map[string]any)["content"].(string), "nterrupted") {
		t.Fatalf("history after cancel: %v", msgs)
	}
}

func TestRewindAndResume(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply { return reply{text: fmt.Sprintf("answer %d", n)} })
	sid := e.newSession(modeBypass)
	m1, m2 := uuid.NewString(), uuid.NewString()
	e.prompt(sid, m1, "one")
	e.prompt(sid, m2, "two")
	if _, err := agenthost.Call[acpx.RewindResponse](context.Background(), e.c, acpx.MethodRewind, acpx.RewindRequest{SessionId: sid, MessageId: m2}); err != nil {
		t.Fatal(err)
	}
	// 新的 agent 实例（模拟 gerdr 重启）接回会话
	ag2 := New(slog.New(slog.NewTextHandler(io.Discard, nil)), Options{Dir: e.ag.st.dir, Config: e.ag.cfg})
	h2 := &handler{}
	c2, err := agenthost.StartInProc(context.Background(), ag2, h2, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	if _, err := c2.Conn.ResumeSession(context.Background(), acp.ResumeSessionRequest{SessionId: sid, Cwd: e.cwd}); err != nil {
		t.Fatal(err)
	}
	if _, err := c2.Conn.Prompt(context.Background(), acp.PromptRequest{SessionId: sid, MessageId: acp.Ptr(uuid.NewString()), Prompt: []acp.ContentBlock{acp.TextBlock("three")}}); err != nil {
		t.Fatal(err)
	}
	msgs := e.llm.request(-1)["messages"].([]any)
	var users []string
	for _, m := range msgs {
		if m.(map[string]any)["role"] == "user" {
			users = append(users, m.(map[string]any)["content"].(string))
		}
	}
	if strings.Join(users, ",") != "one,three" {
		t.Fatalf("after rewind + resume want one,three got %v", users)
	}
	// ListSessions 看得到
	ls, _ := c2.Conn.ListSessions(context.Background(), acp.ListSessionsRequest{})
	if len(ls.Sessions) != 1 || *ls.Sessions[0].Title != "one" {
		t.Fatalf("list: %+v", ls.Sessions)
	}
}

func TestSubagent(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		sys, _ := msgs[0].(map[string]any)["content"].(string)
		if strings.Contains(sys, "You are a sub-agent") {
			if lastRole(msgs) == "user" {
				return reply{calls: [][2]string{{"grep", `{"pattern":"needle"}`}}}
			}
			return reply{text: "found it in a.txt"}
		}
		if lastRole(msgs) == "user" {
			return reply{calls: [][2]string{{"task", `{"description":"find needle","prompt":"find the needle"}`}, {"task", `{"description":"again","prompt":"find the needle too"}`}}}
		}
		return reply{text: "sub-agents reported"}
	})
	os.WriteFile(filepath.Join(e.cwd, "a.txt"), []byte("needle"), 0o644)
	sid := e.newSession(modeDefault)
	if _, err := e.prompt(sid, uuid.NewString(), "search"); err != nil {
		t.Fatal(err)
	}
	msgs := e.llm.request(-1)["messages"].([]any)
	tr := msgs[3].(map[string]any)
	if tr["role"] != "tool" || tr["content"] != "found it in a.txt" {
		t.Fatalf("sub-agent report not returned: %v", tr)
	}
	// 子 agent 的工具调用挂在主会话的卡片下面
	e.h.mu.Lock()
	defer e.h.mu.Unlock()
	nested := 0
	for _, n := range e.h.updates {
		if tc := n.Update.ToolCall; tc != nil {
			if p, ok := acpx.GetMeta(tc.Meta, "parentToolCallId"); ok && strings.HasPrefix(p.(string), "call_0_") {
				nested++
			}
		}
	}
	if nested != 2 {
		t.Fatalf("want 2 nested tool calls, got %d", nested)
	}
}

func TestClear(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply { return reply{text: "hi"} })
	sid := e.newSession(modeBypass)
	e.prompt(sid, uuid.NewString(), "remember 42")
	e.prompt(sid, uuid.NewString(), "/clear")
	var nid string
	e.h.mu.Lock()
	for _, n := range e.h.updates {
		if u := n.Update.SessionInfoUpdate; u != nil {
			if v, ok := acpx.GetMeta(u.Meta, "sessionId"); ok {
				nid = v.(string)
			}
		}
	}
	e.h.mu.Unlock()
	if nid == "" || nid == string(sid) {
		t.Fatalf("clear did not announce a new id: %q", nid)
	}
	e.prompt(acp.SessionId(nid), uuid.NewString(), "what?")
	msgs := e.llm.request(-1)["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("context not cleared: %v", msgs)
	}
	// The old id is the cleared conversation again (the hub keeps it as its own session), not an alias of the new one
	if _, err := e.c.Conn.ResumeSession(context.Background(), acp.ResumeSessionRequest{SessionId: sid, Cwd: e.cwd}); err != nil {
		t.Fatal(err)
	}
	e.prompt(sid, uuid.NewString(), "zz-old-again")
	old := fmt.Sprint(e.llm.request(-1)["messages"])
	if !strings.Contains(old, "remember 42") || strings.Contains(old, "what?") {
		t.Fatalf("old id did not resume the cleared conversation: %s", old)
	}
	e.prompt(acp.SessionId(nid), uuid.NewString(), "again")
	if cur := fmt.Sprint(e.llm.request(-1)["messages"]); strings.Contains(cur, "remember 42") || strings.Contains(cur, "zz-old-again") {
		t.Fatalf("new id picked up the old conversation: %s", cur)
	}
}

// renames: the titles reported with renamed=true, in order.
func (h *handler) renames() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, n := range h.updates {
		if u := n.Update.SessionInfoUpdate; u != nil && u.Title != nil {
			if v, _ := acpx.GetMeta(u.Meta, "renamed"); v == true {
				out = append(out, *u.Title)
			}
		}
	}
	return out
}

// /rename steered in mid-turn (it's marked midTurn, so the hub sends it as a steer): renamed right away, while the
// turn still runs, and the model never sees it.
func TestRenameMidTurn(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 1"}`}}}
		}
		return reply{text: "done"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() {
		e.prompt(sid, uuid.NewString(), "start")
		close(done)
	}()
	time.Sleep(300 * time.Millisecond)
	sr, err := agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: uuid.NewString(), Prompt: []acp.ContentBlock{acp.TextBlock("/rename Mid turn")}})
	if err != nil || sr.Outcome != acpx.SteerInjected {
		t.Fatalf("steer: %v %v", sr, err)
	}
	for i := 0; i < 50 && len(e.h.renames()) == 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	select {
	case <-done:
		t.Fatal("the turn ended before the rename: it should run right away")
	default:
	}
	if r := e.h.renames(); len(r) != 1 || r[0] != "Mid turn" {
		t.Fatalf("renames %q", r)
	}
	<-done
	b, _ := json.Marshal(e.llm.request(-1)["messages"])
	if strings.Contains(string(b), "/rename") {
		t.Fatalf("the model saw /rename: %s", b)
	}
	// idle: back to a turn of its own (the hub sends it as a prompt then)
	sr, _ = agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, Prompt: []acp.ContentBlock{acp.TextBlock("/rename x")}})
	if sr.Outcome != acpx.SteerPromptRequired {
		t.Fatalf("idle rename steer: %v", sr.Outcome)
	}
}

func TestRename(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if strings.Contains(lastUser(msgs), "<msgs>") {
			return reply{text: "「Fix the login bug」。"}
		}
		return reply{text: "ok"}
	})
	sid := e.newSession(modeBypass)
	e.prompt(sid, uuid.NewString(), "the login page 500s, fix it")

	// a given name: no model call, reported as set by a person, kept for ListSessions
	calls := e.llm.count()
	if _, err := e.prompt(sid, uuid.NewString(), "/rename  My  name "); err != nil {
		t.Fatal(err)
	}
	if e.llm.count() != calls {
		t.Fatal("/rename <name> called the model")
	}
	if r := e.h.renames(); len(r) != 1 || r[0] != "My name" {
		t.Fatalf("renames %q", r)
	}
	ls, _ := e.c.Conn.ListSessions(context.Background(), acp.ListSessionsRequest{})
	if len(ls.Sessions) != 1 || *ls.Sessions[0].Title != "My name" {
		t.Fatalf("listed %+v", ls.Sessions)
	}

	// a bare /rename: named by the model from what the user said, and the command stays out of the context
	if _, err := e.prompt(sid, uuid.NewString(), "/rename"); err != nil {
		t.Fatal(err)
	}
	q := lastUser(e.llm.request(-1)["messages"].([]any))
	if !strings.Contains(q, "the login page 500s") || strings.Contains(q, "/rename") {
		t.Fatalf("title prompt %q", q)
	}
	if r := e.h.renames(); len(r) != 2 || r[1] != "Fix the login bug" {
		t.Fatalf("renames %q", r)
	}
	e.prompt(sid, uuid.NewString(), "next")
	if msgs := e.llm.request(-1)["messages"].([]any); len(msgs) != 4 { // system, user, assistant, user
		t.Fatalf("context %v", msgs)
	}

	// _gerdr/complete (Gerdr's auto-naming) answers with the configured model
	res, err := agenthost.Call[acpx.CompleteResponse](context.Background(), e.c, acpx.MethodComplete, acpx.CompleteRequest{Prompt: "<msgs>x</msgs>"})
	if err != nil || res.Text != "「Fix the login bug」。" {
		t.Fatalf("complete %q %v", res.Text, err)
	}
}

func TestReadOnlyCommand(t *testing.T) {
	for cmd, want := range map[string]bool{
		"ls -la":                      true,
		"git status && git diff":      true,
		"rg foo | head -20":           true,
		"cat a > b":                   false,
		"rm -rf x":                    false,
		"find . -name '*.go' -delete": false,
		"git push":                    false,
		"echo $(rm x)":                false,
		"go test ./...":               false,
		"git branch -D main":          false,
		"sed -n 1,10p file.go":        true,
		"sed -i '' s/a/b/ f":          false,
	} {
		if got := readOnlyCommand(cmd); got != want {
			t.Errorf("readOnlyCommand(%q) = %v, want %v", cmd, got, want)
		}
	}
}

// autoTurns：会话报过的 autoTurn（true / false）序列。
func (h *handler) autoTurns() []bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []bool
	for _, n := range h.updates {
		if u := n.Update.SessionInfoUpdate; u != nil {
			if v, ok := acpx.GetMeta(u.Meta, acpx.AutoTurnKey); ok {
				out = append(out, v.(bool))
			}
		}
	}
	return out
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for i := 0; i < 100; i++ {
		if cond() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestBackgroundBashAutoTurn(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 0.5; echo bg-finished","run_in_background":true}`}}}
		case strings.Contains(lastUser(msgs), "background-task-notification"):
			return reply{text: "the background job is done"}
		}
		return reply{text: "started it"}
	})
	sid := e.newSession(modeBypass)
	if _, err := e.prompt(sid, uuid.NewString(), "run it in bg"); err != nil {
		t.Fatal(err)
	}
	if e.llm.count() != 2 {
		t.Fatalf("turn should end without waiting for the command, calls=%d", e.llm.count())
	}
	// 命令跑完：自己开一轮，通知里带着输出
	waitFor(t, "auto turn", func() bool { return len(e.h.autoTurns()) == 2 })
	if got := e.h.autoTurns(); !got[0] || got[1] {
		t.Fatalf("autoTurn sequence %v", got)
	}
	if u := lastUser(e.llm.request(-1)["messages"].([]any)); !strings.Contains(u, "bg-finished") {
		t.Fatalf("notification lacks output: %q", u)
	}
}

// Closing a session (moving a task to done does) stops its background commands, without a turn for the endings;
// and the tasks bar's Stop on a task the session no longer has clears the row instead of failing.
func TestCloseSessionStopsBackgroundTasks(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 30","run_in_background":true}`}}}
		}
		return reply{text: "started it"}
	})
	sid := e.newSession(modeBypass)
	if _, err := e.prompt(sid, uuid.NewString(), "run it in bg"); err != nil {
		t.Fatal(err)
	}
	lastStatus := func() string {
		e.h.mu.Lock()
		defer e.h.mu.Unlock()
		st := ""
		for _, n := range e.h.updates {
			if u := n.Update.SessionInfoUpdate; u != nil {
				if v, ok := acpx.GetMeta(u.Meta, "tasks"); ok {
					var list []acpx.Task
					b, _ := json.Marshal(v)
					_ = json.Unmarshal(b, &list)
					st = "none"
					for _, t := range list {
						st = t.Status
					}
				}
			}
		}
		return st
	}
	if st := lastStatus(); st != "running" {
		t.Fatalf("task status %q, want running", st)
	}
	if _, err := e.c.Conn.CloseSession(context.Background(), acp.CloseSessionRequest{SessionId: sid}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "task stopped", func() bool { return lastStatus() == "killed" })
	time.Sleep(200 * time.Millisecond)
	if got := e.h.autoTurns(); len(got) != 0 {
		t.Fatalf("a closed session started a turn: %v", got)
	}
	// The hub attaches again before asking to stop
	if _, err := e.c.Conn.ResumeSession(context.Background(), acp.ResumeSessionRequest{SessionId: sid, Cwd: e.cwd}); err != nil {
		t.Fatal(err)
	}
	if _, err := agenthost.Call[map[string]any](context.Background(), e.c, acpx.MethodTaskStop, acpx.TaskStopRequest{SessionId: sid, TaskId: "call_0_0"}); err != nil {
		t.Fatalf("stopping a task the session no longer runs: %v", err)
	}
}

func TestDetachForegroundBash(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 1; echo late"}`}}}
		case strings.Contains(lastUser(msgs), "background-task-notification"):
			return reply{text: "noted"}
		}
		return reply{text: "moved on"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "go"); close(done) }()
	time.Sleep(300 * time.Millisecond)
	r, err := agenthost.Call[acpx.TaskBackgroundResponse](context.Background(), e.c, acpx.MethodTaskBackground, acpx.TaskBackgroundRequest{SessionId: sid, ToolCallId: "call_0_0"})
	if err != nil || !r.Backgrounded {
		t.Fatalf("background: %v %v", r, err)
	}
	select {
	case <-done:
	case <-time.After(700 * time.Millisecond):
		t.Fatal("turn still waiting for the detached command")
	}
	waitFor(t, "notification", func() bool { return strings.Contains(lastUser(e.llm.request(-1)["messages"].([]any)), "late") })
}

// "Send now" in the UI moves the running command to the background instead of resending a steer: every queued
// steer then goes in at that gap, in the order sent, in the same model request.
func TestQueuedSteersGoInWhenCommandMovesAside(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 2; echo late"}`}}}
		case strings.Contains(lastUser(msgs), "background-task-notification"):
			return reply{text: "noted"}
		}
		return reply{text: "read them"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "go"); close(done) }()
	time.Sleep(300 * time.Millisecond)
	for _, text := range []string{"first", "second", "third"} {
		sr, err := agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: uuid.NewString(), Prompt: []acp.ContentBlock{acp.TextBlock(text)}})
		if err != nil || sr.Outcome != acpx.SteerInjected {
			t.Fatalf("steer %s: %v %v", text, sr, err)
		}
	}
	if r, err := agenthost.Call[acpx.TaskBackgroundResponse](context.Background(), e.c, acpx.MethodTaskBackground, acpx.TaskBackgroundRequest{SessionId: sid, ToolCallId: "call_0_0"}); err != nil || !r.Backgrounded {
		t.Fatalf("background: %v %v", r, err)
	}
	select {
	case <-done:
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("the queued steers waited for the command")
	}
	// the request right after the command moved aside carries all three, in order
	b, _ := json.Marshal(e.llm.request(1)["messages"])
	s := string(b)
	i1, i2, i3 := strings.Index(s, "first"), strings.Index(s, "second"), strings.Index(s, "third")
	if i1 < 0 || i2 < i1 || i3 < i2 {
		t.Fatalf("steers not all in, in order: %s", s)
	}
	waitFor(t, "notification", func() bool { return strings.Contains(lastUser(e.llm.request(-1)["messages"].([]any)), "late") })
}

// An urgent steer gets past a running command: it moves to the background after the grace, and the batch's next
// call isn't started; the model reads the steer right away.
func TestSteerNowMovesCommandAside(t *testing.T) {
	old := urgentGrace
	urgentGrace = 200 * time.Millisecond
	t.Cleanup(func() { urgentGrace = old })
	e := setup(t, func(n int, msgs []any) reply {
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 1.5; echo late"}`}, {"bash", `{"command":"echo second"}`}}}
		case strings.Contains(lastUser(msgs), "background-task-notification"):
			return reply{text: "noted"}
		}
		return reply{text: "on it"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "go"); close(done) }()
	time.Sleep(300 * time.Millisecond)
	t0 := time.Now()
	agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: uuid.NewString(), Now: true, Prompt: []acp.ContentBlock{acp.TextBlock("wait, do Y")}})
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("urgent steer still waiting for the command")
	}
	if d := time.Since(t0); d < 150*time.Millisecond {
		t.Fatalf("no grace before moving the command aside: %v", d)
	}
	msgs := e.llm.request(1)["messages"].([]any)
	var tools []string
	for _, m := range msgs {
		if mm := m.(map[string]any); mm["role"] == "tool" {
			tools = append(tools, fmt.Sprint(mm["content"]))
		}
	}
	if len(tools) != 2 || !strings.Contains(tools[0], "Moved to the background") || !strings.Contains(tools[1], "Not run") {
		t.Fatalf("tool results %q", tools)
	}
	if !strings.Contains(lastUser(msgs), "wait, do Y") {
		t.Fatalf("steer not in the next request: %v", msgs)
	}
	waitFor(t, "notification", func() bool { return strings.Contains(lastUser(e.llm.request(-1)["messages"].([]any)), "late") })
}

// Withdrawing the urgent steer within the grace leaves the command running in the foreground.
func TestSteerNowWithdrawnKeepsCommand(t *testing.T) {
	old := urgentGrace
	urgentGrace = 300 * time.Millisecond
	t.Cleanup(func() { urgentGrace = old })
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 0.8; echo finished"}`}}}
		}
		return reply{text: "done"}
	})
	sid := e.newSession(modeBypass)
	done := make(chan struct{})
	go func() { e.prompt(sid, uuid.NewString(), "go"); close(done) }()
	time.Sleep(200 * time.Millisecond)
	id := uuid.NewString()
	agenthost.Call[acpx.SteerResponse](context.Background(), e.c, acpx.MethodSteer, acpx.SteerRequest{SessionId: sid, MessageId: id, Now: true, Prompt: []acp.ContentBlock{acp.TextBlock("never mind")}})
	w, err := agenthost.Call[acpx.WithdrawResponse](context.Background(), e.c, acpx.MethodWithdraw, acpx.WithdrawRequest{SessionId: sid, MessageIds: []string{id}})
	if err != nil || len(w.Withdrawn) != 1 {
		t.Fatalf("withdraw: %v %v", w, err)
	}
	<-done
	msgs := e.llm.request(1)["messages"].([]any)
	for _, m := range msgs {
		if mm := m.(map[string]any); mm["role"] == "tool" && !strings.Contains(fmt.Sprint(mm["content"]), "finished") {
			t.Fatalf("command didn't finish in place: %v", mm["content"])
		}
	}
}

func TestBackgroundSubagent(t *testing.T) {
	e := setup(t, func(n int, msgs []any) reply {
		sys, _ := msgs[0].(map[string]any)["content"].(string)
		if strings.Contains(sys, "You are a sub-agent") {
			return reply{text: "sub report 123", delay: 100 * time.Millisecond}
		}
		switch {
		case n == 0:
			return reply{calls: [][2]string{{"task", `{"description":"bg job","prompt":"do it","run_in_background":true}`}}}
		case strings.Contains(lastUser(msgs), "background-task-notification"):
			return reply{text: "got the report"}
		}
		return reply{text: "carrying on"}
	})
	sid := e.newSession(modeBypass)
	if _, err := e.prompt(sid, uuid.NewString(), "go"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "report delivered", func() bool {
		return strings.Contains(lastUser(e.llm.request(-1)["messages"].([]any)), "sub report 123")
	})
}

// 一个 agent 只用某家服务商：模型列表只剩那家的，默认模型不在里面就退回那家的第一个。
func TestConfigOnly(t *testing.T) {
	c := Config{Providers: []Provider{
		{ID: "a", BaseURL: "http://a", Models: []Model{{ID: "m1"}}},
		{ID: "b", BaseURL: "http://b", Models: []Model{{ID: "m2"}, {ID: "m3"}}},
	}, DefaultModel: "a/m1"}
	if n := len(c.Only(nil).models()); n != 3 {
		t.Fatalf("不限：%d", n)
	}
	o := c.Only([]string{"b"})
	if ms := o.models(); len(ms) != 2 || ms[0].Key != "b/m2" {
		t.Fatalf("只留 b：%v", ms)
	}
	if r, _ := o.find(""); r.Key != "b/m2" {
		t.Fatalf("默认模型不在 b 里应当退回 b 的第一个：%s", r.Key)
	}
	if len(c.Providers) != 2 {
		t.Fatal("Only 改了原来的配置")
	}
}

func TestAnthropicProviderDefaults(t *testing.T) {
	c := Config{Providers: []Provider{{ID: "a", API: "anthropic", BaseURL: "https://api.anthropic.com", Models: []Model{
		{ID: "claude-opus-5-5", API: "chat"}, {ID: "claude-sonnet-4-6"}, {ID: "claude-haiku-4-5"}, {ID: "glm-5"},
	}}}}
	ms := c.models()
	if ms[0].API != "anthropic" || ms[0].Thinking != "updates" || ms[0].DefaultEffort != "high" || len(ms[0].Efforts) != 5 || ms[0].MaxOutput != 64_000 {
		t.Fatalf("opus 5.5: %+v", ms[0].Model)
	}
	if len(ms[1].Efforts) != 4 || ms[1].Thinking != "adaptive" { // no xhigh before 4.7, no "updates" display
		t.Fatalf("sonnet 4.6: %+v", ms[1].Efforts)
	}
	for _, m := range ms[2:] {
		if m.API != "anthropic" || m.Thinking != "" || len(m.Efforts) != 0 || m.Window != 200_000 {
			t.Fatalf("%s: %+v", m.ID, m.Model)
		}
	}
}

func TestGeminiProviderDefaults(t *testing.T) {
	c := Config{Providers: []Provider{{ID: "g", API: "gemini", BaseURL: "https://generativelanguage.googleapis.com", Models: []Model{
		{ID: "gemini-4-neon-medium", API: "chat"}, {ID: "models/gemini-3-pro-preview"}, {ID: "gemini-2.0-flash"}, {ID: "claude-opus-5-5"},
	}}}}
	ms := c.models()
	if m := ms[0]; m.API != "gemini" || m.Thinking != "gemini" || m.DefaultEffort != "high" || len(m.Efforts) != 3 || m.Efforts[0] != "low" || m.Window != 1_048_576 {
		t.Fatalf("gemini 4: %+v", m.Model)
	}
	if m := ms[1]; len(m.Efforts) != 2 || m.Thinking != "gemini" { // 3 Pro: low / high only
		t.Fatalf("3 pro: %+v", m.Model)
	}
	if m := ms[2]; m.Thinking != "" || len(m.Efforts) != 0 || m.Window != 1_048_576 {
		t.Fatalf("2.0 flash: %+v", m.Model)
	}
	if m := ms[3]; m.API != "gemini" || m.Thinking != "" || m.Window != 200_000 {
		t.Fatalf("claude behind Google: %+v", m.Model)
	}
	if effortFor(ms[0], "off") != "off" {
		t.Fatal("off not passed through to the Gemini client")
	}
}

// The fake reports 100 input tokens per request: with a 120-token window compaction is at 108 and the notice
// at 86, so the second request carries the notice, and only that one (once per compaction cycle).
func TestContextNote(t *testing.T) {
	e := setupModel(t, Model{ID: "fake-model", API: "chat", Window: 120}, func(n int, msgs []any) reply {
		if n < 2 {
			return reply{calls: [][2]string{{"bash", `{"command":"echo hi"}`}}}
		}
		return reply{text: "done"}
	})
	sid := e.newSession(modeBypass)
	if _, err := e.prompt(sid, uuid.NewString(), "go"); err != nil {
		t.Fatal(err)
	}
	if e.llm.count() != 3 {
		t.Fatalf("want 3 model calls, got %d", e.llm.count())
	}
	notes := func(i int) int {
		b, _ := json.Marshal(e.llm.request(i)["messages"])
		return strings.Count(string(b), "Context usage: about 100 of 120 tokens")
	}
	if notes(0) != 0 {
		t.Fatal("first request already has the notice")
	}
	msgs := e.llm.request(1)["messages"].([]any)
	if lastRole(msgs) != "user" || !strings.Contains(lastUser(msgs), "compacted automatically at about 108") {
		t.Fatalf("second request should end with the notice: %v", msgs[len(msgs)-1])
	}
	if notes(2) != 1 {
		t.Fatalf("the notice should be given once, got %d in the third request", notes(2))
	}
}

func TestNotedResetsOnCompact(t *testing.T) {
	es := []entry{{T: "msg", ContextNote: true}, {T: "msg"}}
	if !noted(es) {
		t.Fatal("notice after the last compaction not seen")
	}
	if noted(append(es, entry{T: "compact"}, entry{T: "msg"})) {
		t.Fatal("a compaction should start a new cycle")
	}
}

// A command that leaves something running (`server &`) returns once it exits, not when what it started lets go of
// the output; and commands get a plain-output environment.
func TestBashLeftRunning(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("sh syntax")
	}
	old := childWait
	childWait = 200 * time.Millisecond
	t.Cleanup(func() { childWait = old })
	e := setup(t, func(n int, msgs []any) reply {
		if n == 0 {
			return reply{calls: [][2]string{{"bash", `{"command":"sleep 3 & echo started $NO_COLOR $GIT_PAGER"}`}}}
		}
		return reply{text: "ok"}
	})
	sid := e.newSession(modeBypass)
	start := time.Now()
	if _, err := e.prompt(sid, uuid.NewString(), "go"); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("waited %s for the process left running", d)
	}
	b, _ := json.Marshal(e.llm.request(1)["messages"])
	s := string(b)
	if !strings.Contains(s, "started 1 cat") || !strings.Contains(s, "still running") || strings.Contains(s, "exit code") {
		t.Fatalf("tool result: %s", s)
	}
}
