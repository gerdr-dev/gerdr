package codex

import (
	"encoding/json"
	"testing"
)

// item/started has no query (Codex 0.166); item/completed has it, in query and/or action.
func TestWebSearchCard(t *testing.T) {
	cases := []struct{ raw, title string }{
		{`{"id":"1","query":"","action":{"type":"other"}}`, "Web search"},
		{`{"id":"1","query":"alipay notify","action":{"type":"search","query":"alipay notify","queries":null}}`, "Search: alipay notify"},
		{`{"id":"1","query":"","action":{"type":"search","query":null,"queries":["a","b"]}}`, "Search: a | b"},
		{`{"id":"1","query":"","action":{"type":"openPage","url":"https://x.dev/p"}}`, "Open page: https://x.dev/p"},
		{`{"id":"1","query":"","action":{"type":"findInPage","url":"https://x.dev/p","pattern":"notify"}}`, "Find in page: notify"},
	}
	for _, c := range cases {
		var it webSearchItem
		if err := json.Unmarshal([]byte(c.raw), &it); err != nil {
			t.Fatal(err)
		}
		if got, _ := it.card(); got != c.title {
			t.Errorf("%s: got %q, want %q", c.raw, got, c.title)
		}
	}
}
