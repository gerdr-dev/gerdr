package server

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
)

// openPages: the pages open now, "" or the session that opened each.
func openPages(sessions map[int]string) (out []chromeext.Tab) {
	for id := 1; id < 10; id++ {
		if sess, ok := sessions[id]; ok {
			out = append(out, chromeext.Tab{ID: id, Project: "default", Session: sess, URL: "http://p" + itoa(id)})
		}
	}
	return out
}

// × means closed: a Browser pane's pages all go with it, those it showed before and its agent's too, except what another
// pane or window shows.
func TestBrowserPanesClosePages(t *testing.T) {
	lay := func(panes string) json.RawMessage {
		return json.RawMessage(`{"workspaces":[{"id":"w","tabs":[{"id":"t","root":` + panes + `}]}]}`)
	}
	split := func(a, b string) string { return `{"type":"split","id":"x","a":` + a + `,"b":` + b + `}` }
	br := func(id string, page int) string {
		return `{"type":"pane","id":"` + id + `","browser":{"project":"default","tab":` + itoa(page) + `}}`
	}
	chat := `{"type":"pane","id":"c","sessionId":"S"}`
	alive := map[string]bool{"S": true, "A": true}
	is := func(s string) bool { return alive[s] }
	want := func(what string, got []int, pages ...int) {
		t.Helper()
		if !slices.Equal(got, pages) {
			t.Fatalf("%s: closed %v, want %v", what, got, pages)
		}
	}

	var bp browserPanes
	tabs := openPages(map[int]string{1: "", 2: "", 3: "", 4: "A", 5: "S", 6: "S"})
	got, _ := bp.seen(lay(split(chat, split(br("p1", 1), br("p2", 2)))), is, tabs)
	want("first layout", got)
	got, _ = bp.seen(lay(split(chat, split(br("p1", 3), br("p2", 2)))), is, tabs)
	want("p1 switched pages", got)
	// p2 closed: its page only; S's pages are still in p1's list
	got, _ = bp.seen(lay(split(chat, br("p1", 3))), is, tabs)
	want("p2 closed", got, 2)
	tabs = openPages(map[int]string{1: "", 3: "", 4: "A", 5: "S", 6: "S"})
	// p1 closed: 3, 1 which it showed before, S's 5; not another conversation's 4, nor 6, in a window of its own
	bp.view(6, 1)
	got, _ = bp.seen(lay(chat), is, tabs)
	want("p1 closed", got, 1, 3, 5)
	if c := bp.closed["p1"]; len(c) != 3 || c[0].url != "http://p1" || !c[1].shown || c[2].session != "S" {
		t.Fatalf("remembered to reopen: %+v", c)
	}

	// The conversation's pane goes too while its agent works on (a panel puts it away): kept, until it is shut down
	bp = browserPanes{}
	tabs = openPages(map[int]string{5: "S", 6: "S"})
	bp.seen(lay(split(split(chat, br("p1", 5)), `{"type":"pane","id":"o"}`)), is, tabs)
	got, kept := bp.seen(lay(`{"type":"pane","id":"o"}`), is, tabs)
	want("put away", got)
	if !kept {
		t.Fatal("not said to be kept")
	}
	alive["S"] = false
	got, _ = bp.seen(lay(`{"type":"pane","id":"o"}`), is, tabs)
	want("then shut down", got, 5, 6)
}

// An agent closing one of its pages turns the pane to another one it has; the pane closing would close them all.
func TestBrowserPanesNext(t *testing.T) {
	var bp browserPanes
	tabs := openPages(map[int]string{5: "S", 6: "S", 7: "A"})
	bp.seen(json.RawMessage(`{"workspaces":[{"id":"w","tabs":[{"id":"t","root":{"type":"split","id":"x","a":{"type":"pane","id":"c","sessionId":"S"},"b":{"type":"pane","id":"p1","browser":{"project":"default","tab":6}}}}]}]}`),
		func(string) bool { return true }, tabs)
	if n := bp.nextPages(6, tabs); len(n) != 1 || n["p1"] != 5 {
		t.Fatalf("next: %v", n)
	}
	if n := bp.nextPages(6, openPages(map[int]string{6: "S", 7: "A"})); len(n) != 0 {
		t.Fatalf("no other page of its own, yet: %v", n)
	}
}

// A Browser section showing a page (a layout's "slots", ui/src/core/sections.tsx) holds it like a pane: a page moved
// there from a pane stays open, and goes when the section goes.
func TestBrowserPanesSlots(t *testing.T) {
	code := func(panes string) json.RawMessage {
		return json.RawMessage(`{"workspaces":[{"id":"w","tabs":[{"id":"t","root":` + panes + `}]}]}`)
	}
	chat := `{"type":"pane","id":"c","sessionId":"S"}`
	br := `{"type":"pane","id":"p1","browser":{"project":"default","tab":5}}`
	panel := func(slots string) json.RawMessage { return json.RawMessage(`{"workspaces":[],"slots":` + slots + `}`) }
	var bp browserPanes
	no := func(string) bool { return false }
	tabs := openPages(map[int]string{5: ""})
	if got, _ := bp.seen(code(`{"type":"split","id":"x","a":`+chat+`,"b":`+br+`}`), no, tabs, panel(`{}`)); got != nil {
		t.Fatalf("first layout closed %v", got)
	}
	// the pane went, its page now in a block of a panel's layout: kept
	if got, _ := bp.seen(code(chat), no, tabs, panel(`{"b1":{"tab":5}}`)); got != nil {
		t.Fatalf("a page moved into a block closed %v", got)
	}
	// the block closed: its page goes
	if got, _ := bp.seen(code(chat), no, tabs, panel(`{}`)); len(got) != 1 || got[0] != 5 {
		t.Fatalf("closing the block: %v", got)
	}
}
