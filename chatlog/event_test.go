package chatlog

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestChunkMerge(t *testing.T) {
	a := json.RawMessage(`{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"Hel"}}`)
	b := json.RawMessage(`{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"lo"}}`)
	c := json.RawMessage(`{"sessionUpdate":"agent_thought_chunk","messageId":"m1","content":{"type":"text","text":"x"}}`)
	withMeta := json.RawMessage(`{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":""},"_meta":{"gerdr":{"quickReplies":[]}}}`)
	ka, _, ok := chunkKey(a)
	kb, tb, _ := chunkKey(b)
	kc, _, _ := chunkKey(c)
	if !ok || ka != kb || ka == kc {
		t.Fatalf("keys: %q %q %q", ka, kb, kc)
	}
	if _, _, ok := chunkKey(withMeta); ok {
		t.Fatal("chunk with _meta must not merge (it carries quick replies)")
	}
	var m struct {
		Content struct{ Text string } `json:"content"`
	}
	_ = json.Unmarshal(mergeChunk(a, tb), &m)
	if m.Content.Text != "Hello" {
		t.Fatalf("merged = %q", m.Content.Text)
	}
}

func TestRetryWaits(t *testing.T) {
	var sum time.Duration
	for i, d := range RetryWaits {
		if d > time.Minute || (i > 0 && d > 2*RetryWaits[i-1]) {
			t.Fatalf("第 %d 次等 %v", i, d)
		}
		sum += d
	}
	if sum != 5*time.Minute {
		t.Fatalf("总共等 %v，应该是 5 分钟：%v", sum, RetryWaits)
	}
}

func TestRetryable(t *testing.T) {
	for _, c := range []struct {
		msg  string
		want bool
	}{
		{"API Error: Connection error.", true},
		{"stream disconnected before completion", true},
		{"claude 进程意外退出：exit status 1", true},
		{"API Error: 529 overloaded_error", true},
		{"model API error: Streaming response failed: [server_error] unknown error, 722 (1000)", true},
		{"You've hit your usage limit", false},
		{"rate limit exceeded", false},
		{"Invalid model name", false},
		{"the message was too large (over 10MB, likely an image), and the agent dropped the connection", false},
		{"消息太大（超过 10MB，多半是图片太大），agent 断开了连接", false},
		{"Failed to authenticate. API Error: 403 Request not allowed", true},
		{"Failed to authenticate. API Error: 401 Invalid authentication credentials", false},
	} {
		if got := Retryable(c.msg); got != c.want {
			t.Errorf("%q: got %v", c.msg, got)
		}
	}
}

// ReplaceTail leaves the file exactly as WriteAll would, without touching the lines before the change, and falls back
// to a full write when the file isn't what the caller thinks.
func TestReplaceTail(t *testing.T) {
	var evs []*Event
	for i := range 200 {
		// Lines long enough that the search crosses its read blocks
		evs = append(evs, &Event{Seq: int64(i + 1), Kind: EvNotice, Text: strings.Repeat("é", 1000+i)})
	}
	without := func(i int) []*Event { return append(append([]*Event(nil), evs[:i]...), evs[i+1:]...) }
	added := append(append([]*Event(nil), evs...), &Event{Seq: 900, Kind: EvNotice})
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for name, c := range map[string]struct {
		written, events []*Event
		spoil           string // appended to the file behind the caller's back
		inPlace         bool
	}{
		"one near the end":  {evs, without(197), "", true},
		"the last":          {evs, evs[:199], "", true},
		"far back":          {evs, without(120), "", true},
		"cut":               {evs, evs[:150], "", true},
		"nothing written":   {evs, added, "", true},
		"unflushed dropped": {evs[:199], evs[:199], "", true},
		"one line kept":     {evs[:1], evs[:1], "", true},
		"mostly new":        {evs, without(3), "", false},
		"emptied":           {evs, nil, "", false},
		"cut-off line":      {evs, without(197), `{"seq":`, false},
		"extra line":        {evs, without(197), "{\"seq\":\n", false},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			l, want := &File{Path: filepath.Join(dir, "log")}, &File{Path: filepath.Join(dir, "want")}
			if err := l.WriteAll(c.written); err != nil {
				t.Fatal(err)
			}
			if c.spoil != "" {
				if err := os.WriteFile(l.Path, []byte(read(l.Path)+c.spoil), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			before, _ := os.Stat(l.Path)
			if err := l.ReplaceTail(c.written, c.events); err != nil {
				t.Fatal(err)
			}
			if err := want.WriteAll(c.events); err != nil {
				t.Fatal(err)
			}
			if read(l.Path) != read(want.Path) {
				t.Fatal("not what a full write gives")
			}
			after, _ := os.Stat(l.Path)
			if os.SameFile(before, after) != c.inPlace { // WriteAll renames a new file into place
				t.Fatalf("in place = %v", !c.inPlace)
			}
		})
	}
}
