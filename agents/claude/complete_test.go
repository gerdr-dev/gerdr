package claude

import (
	"reflect"
	"strings"
	"testing"
)

// What `claude -p --tools WebSearch` prints (2026-12-24, claude 2.1.354), cut to what is read.
func TestCompleteResultSearches(t *testing.T) {
	out := strings.Join([]string{
		`{"type":"system","subtype":"init"}`,
		`{"type":"assistant","message":{"model":"claude-haiku-5-5","content":[{"type":"tool_use","id":"t1","name":"WebSearch","input":{"query":"go release"}}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"tool_use_id":"t1","type":"tool_result","content":"Web search results for query: \"go release\"\n\nLinks: [{\"title\":\"A\",\"url\":\"https://go.dev/doc\"},{\"title\":\"B\",\"url\":\"https://b.example\"}]\n\nREMINDER"}]}}`,
		`{"type":"assistant","message":{"model":"claude-haiku-5-5","content":[{"type":"tool_use","id":"t2","name":"WebFetch","input":{"url":"https://go.dev/dl","prompt":"x"}}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"tool_use_id":"t2","type":"tool_result","content":"Go 1.27"}]}}`,
		`{"type":"user","message":{"role":"user","content":"plain"}}`,
		`{"type":"result","is_error":false,"result":" Go 1.27 \n","usage":{"input_tokens":6,"cache_creation_input_tokens":4,"cache_read_input_tokens":5,"output_tokens":7}}`,
	}, "\n")
	r, err := completeResult([]byte(out))
	if err != nil || r.Text != "Go 1.27" || r.Tokens != 22 || r.Model != "claude-haiku-5-5" || len(r.Searches) != 2 {
		t.Fatalf("%+v %v", r, err)
	}
	if s := r.Searches[0]; s.Type != "search" || !reflect.DeepEqual(s.Queries, []string{"go release"}) || !reflect.DeepEqual(s.Sources, []string{"https://go.dev/doc", "https://b.example"}) {
		t.Fatalf("%+v", s)
	}
	if s := r.Searches[1]; s.Type != "open_page" || s.URL != "https://go.dev/dl" {
		t.Fatalf("%+v", s)
	}
	if _, err := completeResult([]byte(`{"type":"result","is_error":true,"result":"Not logged in"}`)); err == nil || err.Error() != "Not logged in" {
		t.Fatal(err)
	}
}
