package peer

import (
	"encoding/json"
	"strings"
	"testing"
)

// A sender that isn't on the host survives the round trip: marked on the way there, restored on the way back; a
// sender on the host gets its prefix.
func TestFromRoundTrip(t *testing.T) {
	b := RewriteBody("mini", []byte(`{"from":"c0ffee","near":"c0ffee"}`))
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	if m["from"] != "console:c0ffee" || m["near"] != nil {
		t.Fatalf("to the host: %s", b)
	}
	if b := RewriteBody("mini", []byte(`{"from":"mini:w1"}`)); !strings.Contains(string(b), `"from":"w1"`) {
		t.Fatalf("same-host sender: %s", b)
	}
	evs := RewriteEvents("mini", []byte(`[{"seq":1,"from":"console:c0ffee"},{"seq":2,"from":"w1"},{"seq":3,"blob":"/api/blobs/ab"}]`))
	if !strings.Contains(string(evs), `"from":"c0ffee"`) || !strings.Contains(string(evs), `"from":"mini:w1"`) || !strings.Contains(string(evs), `"/h/mini/api/blobs/ab"`) {
		t.Fatalf("back: %s", evs)
	}
}

func TestSplitTyped(t *testing.T) {
	for in, want := range map[string][2]string{
		"10.20.95.117 DPK4-NH5K":   {"10.20.95.117", "DPK4-NH5K"},
		" 10.0.0.2  DPK4 NH5K ":    {"10.0.0.2", "DPK4NH5K"},
		"mini.local:7877/ABCDEFGH": {"mini.local:7877", "ABCDEFGH"},
	} {
		a, c, ok := SplitTyped(in)
		if !ok || a != want[0] || c != want[1] {
			t.Errorf("SplitTyped(%q) = %q %q %v", in, a, c, ok)
		}
	}
	for _, in := range []string{"gerdr://1.2.3.4/?peer=X", "justone", ""} {
		if _, _, ok := SplitTyped(in); ok {
			t.Errorf("SplitTyped(%q) should fail", in)
		}
	}
}
