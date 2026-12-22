package hub

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func userEv(text string) *Event {
	b, _ := json.Marshal(map[string]string{"type": "text", "text": text})
	return &Event{Kind: EvUser, Content: []json.RawMessage{b}}
}

// clear 之后从头数；斜杠命令不算
func TestPromptsSinceClear(t *testing.T) {
	s := &Session{loaded: true, events: []*Event{
		userEv("修一下登录页"), userEv("再看看注册"), userEv("/clear"),
		{Kind: EvNotice, Level: "clear"},
		userEv("/model haiku"), userEv("给侧栏加个搜索框"), userEv("  "),
		userEv("/Users/me/docs/TEAM.md 你看这个文件"), // a pasted path is what they said, not a command
	}}
	got := s.Prompts()
	if len(got) != 2 || got[0] != "给侧栏加个搜索框" || got[1] != "/Users/me/docs/TEAM.md 你看这个文件" {
		t.Fatalf("prompts = %q", got)
	}
}

// 超长时丢前面的、留后面的
func TestBuildTitlePrompt(t *testing.T) {
	long := strings.Repeat("前", 700)
	p := buildTitlePrompt([]string{"最早那句", long, long, long, long, long, "最后一句"})
	if strings.Contains(p, "最早那句") || !strings.Contains(p, "最后一句") {
		t.Fatalf("prompt 没按「留后面的」裁: %d 字", len([]rune(p)))
	}
	if !strings.HasSuffix(p, "</msgs>") {
		t.Fatal("没收尾")
	}
}

func TestCleanTitle(t *testing.T) {
	for in, want := range map[string]string{
		"「修登录页」。":               "修登录页",
		"ok\n我来帮你":              "",
		strings.Repeat("长", 61): "",
		"superage worker agent 状态显示在标题栏，与 code 模式保持一致，带绿色、黄色小圆点": "superage worker agent 状态显示在标题栏，与 code 模式保持一致，带绿色、黄色小圆点",
		"[Image #1] 修登录页":   "修登录页",
		"Ε":                 "",
		"「E」":               "",
		"Title: 实时语音对话模型选型": "实时语音对话模型选型",
		"**标题：** 修登录页":      "修登录页",
		"title:Fix login":   "Fix login",
		"Titles of tabs":    "Titles of tabs",
	} {
		if got := cleanTitle(in); got != want {
			t.Errorf("cleanTitle(%q) = %q, want %q", in, got, want)
		}
	}
}

// The "[Image #n]" labels the composer puts in front of each image aren't what the person said: a title or prompt list
// made from the message leaves them out, the same text in the message itself stays.
func TestContentTextSkipsImageLabels(t *testing.T) {
	blocks := []json.RawMessage{
		json.RawMessage(`{"type":"text","text":"compare [Image #3] with [Image #5]"}`),
		json.RawMessage(`{"type":"text","text":"[Image #3]"}`),
		json.RawMessage(`{"type":"image","data":"x","mimeType":"image/png"}`),
		json.RawMessage(`{"type":"text","text":"[Image #5]"}`),
		json.RawMessage(`{"type":"image","data":"y","mimeType":"image/png"}`),
	}
	if got := contentText(blocks); got != "compare [Image #3] with [Image #5]" {
		t.Fatalf("got %q", got)
	}
}

// A conversation opened with only a screenshot is named from the image, not left untitled until words come; the first
// words name it again.
func TestImageOnlyAutoTitle(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	answer := func(key, title string) { // ready in Complete's cache: no agent is run
		c := &completeCall{done: make(chan struct{}), text: title, at: time.Now()}
		close(c.done)
		completeMu.Lock()
		completeCache["claude\x00"+key] = c
		completeMu.Unlock()
	}
	s := newSession(h, Record{ID: "img", Agent: "claude", AgentSessionID: "a1", Cwd: "/tmp"})
	h.register(s)
	const data = "bm90IGEgcmVhbCBpbWFnZQ==" // not decodable: FitImage passes it through
	s.emit(&Event{Kind: EvUser, Content: []json.RawMessage{
		json.RawMessage(`{"type":"text","text":"[Image #1]"}`),
		json.RawMessage(`{"type":"image","mimeType":"image/png","data":"` + data + `"}`),
	}})
	answer(imageTitlePrompt+fmt.Sprintf("\x00%x", sha256.Sum256([]byte(data))), "登录页报 500")
	s.autoTitle()
	if s.rec.Title != "登录页报 500" {
		t.Fatalf("from the image: %+v", s.rec)
	}
	s.emit(userEv("修一下注册页"))
	answer(buildTitlePrompt([]string{"修一下注册页"}), "修注册页")
	s.autoTitle()
	if s.rec.Title != "修注册页" {
		t.Fatalf("from the words: %+v", s.rec)
	}
}
