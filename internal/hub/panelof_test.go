package hub

import "testing"

// A bot's conversation works for the panel it lives in: bots have no memory of their own, so the panel's is theirs.
func TestPanelOfBot(t *testing.T) {
	h, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		tags map[string]string
		want string
	}{
		{map[string]string{"panel": "lb/superagent"}, "lb/superagent"},
		{map[string]string{"bot": "default/content:video"}, "default/content"},
		{map[string]string{"panel": "lb/superagent", "bot": "default/content:video"}, "lb/superagent"},
		{map[string]string{"bot": "broken"}, ""},
		{nil, ""},
	} {
		if got := h.panelOf(Record{Tags: tc.tags}); got != tc.want {
			t.Errorf("%v: got %q, want %q", tc.tags, got, tc.want)
		}
	}
}
