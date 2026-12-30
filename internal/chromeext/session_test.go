package chromeext

import (
	"context"
	"encoding/json"
	"testing"
)

// A page knows the agent session that opened it, and so do the pages it opens (a panel shows them beside that
// conversation: ui/src/core/SessionBrowser.tsx).
func TestTabSession(t *testing.T) {
	b := New(nil)
	send := func(context.Context, string, json.RawMessage) (json.RawMessage, error) { return nil, nil }
	page := func(opener int) int {
		return b.Adopt(Page{Project: "p", URL: "about:blank", Opener: opener, Send: send, Close: func() {}}).ID()
	}
	session := func(id int) string {
		for _, x := range b.Tabs() {
			if x.ID == id {
				return x.Session
			}
		}
		t.Fatalf("no tab %d", id)
		return ""
	}
	a := page(0)
	early := page(a) // opened during the first load, before the session was recorded
	b.SetSession(a, "s1")
	late := page(a)
	other := page(0)
	if session(a) != "s1" || session(early) != "s1" || session(late) != "s1" {
		t.Fatalf("sessions: %q %q %q", session(a), session(early), session(late))
	}
	if session(other) != "" {
		t.Fatalf("an unrelated page got %q", session(other))
	}
}

// A page's sound shows in the page list, also said before the page was registered (a popup that plays at once), and
// goes with it.
func TestTabAudio(t *testing.T) {
	b := New(nil)
	b.setAudio(ownedBase+b.nextOwned+1, audio{audible: true})
	id := b.Adopt(Page{Project: "p", URL: "about:blank", Close: func() {}}).ID()
	if x := b.Tabs()[0]; !x.Audible || x.Muted {
		t.Fatalf("%+v", x)
	}
	b.setAudio(id, audio{audible: true, muted: true})
	if x := b.Tabs()[0]; !x.Audible || !x.Muted {
		t.Fatalf("muted: %+v", x)
	}
	if b.Mute(context.Background(), id, true) == nil {
		t.Fatal("muted a page that isn't the App's")
	}
	b.Close(id, false)
	if len(b.audio) != 0 {
		t.Fatal("kept a closed page's sound")
	}
}
