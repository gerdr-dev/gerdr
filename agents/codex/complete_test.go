package codex

import (
	"reflect"
	"strings"
	"testing"
)

// What `codex exec --json` prints (2026-12-24, codex 0.177.3), cut to what is read.
func TestCompleteEvents(t *testing.T) {
	r := completeEvents([]byte(strings.Join([]string{
		`{"type":"thread.started","thread_id":"x"}`,
		`{"type":"item.started","item":{"id":"i5","type":"web_search","query":"","action":{"type":"other"}}}`,
		`{"type":"item.completed","item":{"id":"i5","type":"web_search","query":"https://go.dev/dl/","action":{"type":"open_page","url":"https://go.dev/dl/"},"results":[{"url":"https://go.dev/dl/"}]}}`,
		`{"type":"item.completed","item":{"id":"i6","type":"web_search","query":"go release","action":{"type":"search"},"results":[{"url":"https://b.example"}]}}`,
		`{"type":"item.completed","item":{"id":"i7","type":"web_search","query":"","action":{"type":"other"}}}`,
		`{"type":"item.completed","item":{"id":"i8","type":"agent_message","text":"hi"}}`,
		`{"type":"turn.completed","usage":{"input_tokens":40,"output_tokens":2}}`,
	}, "\n")))
	if r.Tokens != 42 || len(r.Searches) != 2 {
		t.Fatalf("%+v", r)
	}
	if s := r.Searches[0]; s.Type != "open_page" || s.URL != "https://go.dev/dl/" || len(s.Queries) != 0 {
		t.Fatalf("%+v", s)
	}
	if s := r.Searches[1]; s.Type != "search" || !reflect.DeepEqual(s.Queries, []string{"go release"}) || !reflect.DeepEqual(s.Sources, []string{"https://b.example"}) {
		t.Fatalf("%+v", s)
	}
}
