package hub

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

func TestAgentVariants(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir(), ExtraAgents: []AgentDef{
		{ID: "claude-2", Name: "Claude 2", Base: "claude", Env: map[string]string{"CLAUDE_CONFIG_DIR": "~/.claude-2", "A": "1"}},
		{ID: "claude", Base: "codex"},       // a built-in id on another engine: dropped
		{ID: "bad", Base: "gemini"},         // 不认识的底子：丢掉
		{ID: "ext", Command: []string{"x"}}, // 外部 agent
		{ID: "reviewer", Base: "native", Prompt: "只读代码、挑毛病", Skills: []string{}}, // 基于 Gerdr Agent 的角色
	}})
	if err != nil {
		t.Fatal(err)
	}
	if n := len(h.extra()); n != 3 {
		t.Fatalf("应当留下 3 个，实际 %d", n)
	}
	if h.Base("reviewer") != "native" {
		t.Fatal("基于 native 的角色 Base 不对")
	}
	if h.Base("claude-2") != "claude" || h.Base("ext") != "ext" || h.Base("codex") != "codex" {
		t.Fatal("Base 不对")
	}
	home, _ := os.UserHomeDir()
	env := h.extra()[0].envList()
	if env[0] != "A=1" || env[1] != "CLAUDE_CONFIG_DIR="+filepath.Join(home, ".claude-2") {
		t.Fatalf("env 没排序或 ~ 没展开：%v", env)
	}
	// agent 跑的 `gerdr session current` 只知道自己是 claude：变体里的会话也要找得到
	s := &Session{rec: Record{ID: "g1", Agent: "claude-2", AgentSessionID: "abc"}, h: h}
	h.byAgent["claude-2:abc"] = s
	if h.FindByAgent("claude", "abc") != s || h.FindByAgent("claude-2", "abc") != s || h.FindByAgent("codex", "abc") != nil {
		t.Fatal("FindByAgent 没按底子找变体")
	}
	h.SetAgents(nil)
	if h.Base("claude-2") != "claude-2" {
		t.Fatal("删掉之后不该再认")
	}
}

// agy is listed by itself once `agy` is on PATH, unless a role already runs it; an entry with its id edits or hides it.
func TestPresetAgent(t *testing.T) {
	installed := true
	findPresetBin = func(name string) (string, error) {
		if installed && name == "agy" {
			return "/bin/agy", nil
		}
		return "", os.ErrNotExist
	}
	defer func() { findPresetBin = noPresets }()
	listed := func(h *Hub) map[string]map[string]any {
		ids := map[string]map[string]any{}
		for _, m := range h.Agents() {
			ids[m["id"].(string)] = m
		}
		return ids
	}
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if m := listed(h)["agy"]; m == nil || m["name"] != "Antigravity" || m["icon"] != "spark" {
		t.Fatalf("preset not listed: %v", m)
	}
	if d, ok := h.agentDef("agy"); !ok || !slices.Equal(d.Command, []string{"agy", "acp"}) {
		t.Fatalf("preset definition: %+v %v", d, ok)
	}
	h.SetAgents([]AgentDef{{ID: "mine", Command: []string{"/opt/bin/agy", "acp"}}})
	if ids := listed(h); ids["agy"] != nil || ids["mine"] == nil {
		t.Fatalf("a role running agy should stand in for the preset: %v", ids)
	}
	h.SetAgents([]AgentDef{{ID: "agy", Name: "AG", Env: map[string]string{"A": "1"}}})
	if d, _ := h.agentDef("agy"); d.Name != "AG" || !slices.Equal(d.Command, []string{"agy", "acp"}) || d.Env["A"] != "1" {
		t.Fatalf("edit: %+v", d)
	}
	if ids := listed(h); ids["agy"] == nil || ids["agy"]["name"] != "AG" {
		t.Fatalf("edited preset: %v", ids)
	}
	h.SetAgents([]AgentDef{{ID: "agy", Hidden: true}})
	if listed(h)["agy"] != nil {
		t.Fatal("hidden preset listed")
	}
	if d, ok := h.agentDef("agy"); !ok || len(d.Command) == 0 {
		t.Fatal("a hidden preset must stay usable")
	}
	installed = false
	h.SetAgents(nil)
	if listed(h)["agy"] != nil {
		t.Fatal("listed without agy installed")
	}
}

// An entry with a built-in id edits that agent; hidden takes it off the list but keeps it usable.
func TestBuiltinOverride(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir(), ExtraAgents: []AgentDef{
		{ID: "claude", Name: "Main", Prompt: "be brief", Icon: "hex"},
		{ID: "codex", Hidden: true},
		{ID: "r", Base: "claude", Hidden: true}, // only built-in ones hide
	}})
	if err != nil {
		t.Fatal(err)
	}
	d, _ := h.agentDef("claude")
	if d.Base != "claude" || d.Name != "Main" || d.Prompt != "be brief" {
		t.Fatalf("override not applied: %+v", d)
	}
	if d, ok := h.agentDef("codex"); !ok || d.Name != "Codex" || d.Base != "codex" {
		t.Fatalf("a hidden built-in one must stay usable: %+v %v", d, ok)
	}
	ids := map[string]map[string]any{}
	for _, m := range h.Agents() {
		ids[m["id"].(string)] = m
	}
	if _, ok := ids["codex"]; ok {
		t.Fatal("hidden codex listed")
	}
	if ids["claude"]["name"] != "Main" || ids["claude"]["icon"] != "hex" || ids["claude"]["base"] != nil {
		t.Fatalf("claude entry: %v", ids["claude"])
	}
	if _, ok := ids["r"]; !ok {
		t.Fatal("a role can't be hidden")
	}
	if h.Base("claude") != "claude" || h.Base("r") != "claude" {
		t.Fatal("Base")
	}
}

func TestFirstBuiltinOverrideRestartsRunningHost(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)
	ctx := context.Background()
	original, err := h.host(ctx, "codex")
	if err != nil {
		t.Fatal(err)
	}
	override := AgentDef{ID: "codex", Prompt: "Use the configured prompt."}
	h.SetAgents([]AgentDef{override})
	updated, err := h.host(ctx, "codex")
	if err != nil {
		t.Fatal(err)
	}
	if updated == original {
		t.Fatal("the first prompt override left the host running with the default definition")
	}
	override.Name = "My Codex"
	h.SetAgents([]AgentDef{override})
	renamed, err := h.host(ctx, "codex")
	if err != nil {
		t.Fatal(err)
	}
	if renamed != updated {
		t.Fatal("renaming the agent restarted the host")
	}
}

// A rename or UI display tweak is display-only: it must not close the running host (that cuts off every turn on it).
func TestSameProcessIgnoresName(t *testing.T) {
	a := AgentDef{ID: "r", Name: "Old", Base: "native", Prompt: "p"}
	b := a
	b.Name = "New"
	b.ShowThinking = "latest"
	if !sameProcess(a, b) {
		t.Fatal("rename / showThinking change should keep the host")
	}
	b.Prompt = "q"
	if sameProcess(a, b) {
		t.Fatal("a prompt change should restart the host")
	}
}

// agentOrder controls the display order of Agents(), mixing built-in agents and custom roles; unknown ids are
// ignored and unlisted agents follow in their default order.
func TestAgentOrder(t *testing.T) {
	h, err := New(Options{
		Dir: t.TempDir(),
		ExtraAgents: []AgentDef{
			{ID: "r1", Name: "Role 1", Base: "claude"},
			{ID: "r2", Name: "Role 2", Command: []string{"x"}},
		},
		AgentOrder: []string{"r2", "codex", "missing", "r2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	ids := func() []string {
		var out []string
		for _, m := range h.Agents() {
			out = append(out, m["id"].(string))
		}
		return out
	}
	if got := ids(); !slices.Equal(got, []string{"r2", "codex", "claude", "r1"}) {
		t.Fatalf("initial order = %v, want [r2 codex claude r1]", got)
	}
	h.SetAgentOrder([]string{"r1", "claude", "r2", "codex"})
	if got := ids(); !slices.Equal(got, []string{"r1", "claude", "r2", "codex"}) {
		t.Fatalf("updated order = %v, want [r1 claude r2 codex]", got)
	}
	h.SetAgentOrder(nil)
	if got := ids(); !slices.Equal(got, []string{"claude", "codex", "r1", "r2"}) {
		t.Fatalf("default order = %v, want [claude codex r1 r2]", got)
	}
}

func TestReadBranch(t *testing.T) {
	d := t.TempDir()
	_ = os.MkdirAll(filepath.Join(d, ".git"), 0o755)
	_ = os.WriteFile(filepath.Join(d, ".git", "HEAD"), []byte("ref: refs/heads/feat/x\n"), 0o644)
	sub := filepath.Join(d, "a", "b")
	_ = os.MkdirAll(sub, 0o755)
	if b := readBranch(sub); b != "feat/x" {
		t.Fatalf("子目录：%q", b)
	}
	// worktree：.git 是个文件
	wt, gd := t.TempDir(), t.TempDir()
	_ = os.WriteFile(filepath.Join(gd, "HEAD"), []byte("0123456789abcdef\n"), 0o644)
	_ = os.WriteFile(filepath.Join(wt, ".git"), []byte("gitdir: "+gd+"\n"), 0o644)
	if b := readBranch(wt); b != "0123456" {
		t.Fatalf("worktree / detached：%q", b)
	}
	if b := readBranch(t.TempDir()); b != "" {
		t.Fatalf("不是仓库：%q", b)
	}
}

// noPresets: tests see no preset agent installed, whatever this computer has (agy on PATH would add one to every list).
func noPresets(string) (string, error) { return "", os.ErrNotExist }

func init() { findPresetBin = noPresets }

type failingNew struct{ fakeAgent }

func (*failingNew) NewSession(context.Context, acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	return acp.NewSessionResponse{}, acp.NewInternalError(map[string]any{"error": "no disk space"})
}

// What the agent says went wrong is what the person reads, not the protocol's JSON around it; the error itself is still
// there for code that asks for it.
func TestFailedStartSaysWhy(t *testing.T) {
	src, _ := startFake(t, false)
	h := src.h
	host, err := agenthost.StartInProc(context.Background(), &failingNew{}, &agentHandler{h: h, agent: "claude"}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { host.Close() })
	h.mu.Lock()
	h.hosts["claude"] = host
	h.mu.Unlock()
	_, err = h.Create(context.Background(), CreateOptions{Agent: "claude", Cwd: t.TempDir()})
	if err == nil || err.Error() != "no disk space" {
		t.Fatalf("got %v", err)
	}
	var re *acp.RequestError
	if !errors.As(err, &re) {
		t.Fatalf("the agent's own error is gone: %T", err)
	}
}
