package server

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/work"
)

// Two sessions: default has w1 (a split tab t1 with A | B, a tab t3 with C) and w3 (empty); s2 has w2 with D.
const opsLayout = `{"version":1,"active":"w1","spaces":[{"id":"default","name":"default"},{"id":"s2","name":"other"}],"workspaces":[
 {"id":"w1","name":"a","cwd":"/r","activeTab":"t1","tabs":[
   {"id":"t1","focus":"p1","root":{"type":"split","id":"x","dir":"row","ratio":0.5,
     "a":{"type":"pane","id":"p1","sessionId":"A"},"b":{"type":"pane","id":"p2","sessionId":"B"}}},
   {"id":"t3","name":"tests","focus":"p4","root":{"type":"pane","id":"p4","sessionId":"C"}}]},
 {"id":"w2","name":"b","space":"s2","activeTab":"t2","tabs":[{"id":"t2","focus":"p3","root":{"type":"pane","id":"p3","sessionId":"D"}}]},
 {"id":"w3","name":"empty","activeTab":"t9","tabs":[{"id":"t9","focus":"p9","root":{"type":"pane","id":"p9"}}]}
]}`

var opsSessions = []LayoutSession{
	{ID: "A", Title: "me", Cwd: "/r/gerdr"}, {ID: "B", Title: "reviewer", Cwd: "/r/gerdr"}, {ID: "C", Title: "runner", Cwd: "/r/x"}, {ID: "D", Title: "other"},
}

// apply runs a chain of calls as agent A, feeding each result layout into the next.
func apply(t *testing.T, raw string, calls ...func() (string, LayoutParams)) (string, any) {
	t.Helper()
	var res any
	for _, f := range calls {
		m, p := f()
		out, r, err := ApplyLayout(json.RawMessage(raw), opsSessions, "A", SessionSpaces(json.RawMessage(raw))["A"], m, p)
		if err != nil {
			t.Fatalf("%s %+v: %v", m, p, err)
		}
		if out != nil {
			raw = string(out)
		}
		res = r
	}
	return raw, res
}

func call(m string, p LayoutParams) func() (string, LayoutParams) {
	return func() (string, LayoutParams) { return m, p }
}

// shape: workspace name → tab split expressions, for comparing layouts.
func shape(t *testing.T, raw string) map[string][]string {
	t.Helper()
	var l node
	_ = json.Unmarshal([]byte(raw), &l)
	out := map[string][]string{}
	for _, w := range nodes(l["workspaces"]) {
		var tabs []string
		for _, tb := range tabsOf(w) {
			tabs = append(tabs, splitExpr(asNode(tb["root"])))
		}
		out[str(w, "name")] = tabs
	}
	return out
}

func eq(t *testing.T, got map[string][]string, ws string, want ...string) {
	t.Helper()
	if strings.Join(got[ws], " ; ") != strings.Join(want, " ; ") {
		t.Errorf("%s: got %v, want %v", ws, got[ws], want)
	}
}

func TestLayoutListScopedToCallersSession(t *testing.T) {
	_, res := apply(t, opsLayout, call("workspace.list", LayoutParams{}))
	b, _ := json.Marshal(res)
	if strings.Contains(string(b), `"w2"`) || !strings.Contains(string(b), `"w3"`) {
		t.Errorf("list should hold w1, w3 but not w2: %s", b)
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", SessionSpaces(json.RawMessage(opsLayout))["A"], "pane.move", LayoutParams{ID: "D", Workspace: "a"}); err == nil {
		t.Error("an agent reached a pane in another session")
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "", "", "pane.move", LayoutParams{ID: "p3", Workspace: "a"}); err == nil {
		t.Error("an unknown caller moved a pane across sessions")
	}
}

func TestPaneLayoutShowsCurrentPageBesideCaller(t *testing.T) {
	raw := strings.Replace(opsLayout, `"sessionId":"B"`, `"panel":{"key":"default/demo","home":"/list","path":"/items/42","title":"Example"}`, 1)
	_, result := apply(t, raw, call("pane.layout", LayoutParams{}))
	panes := result.(node)["panes"].([]node)
	me, other := panes[0], panes[1]
	if me["self"] != true || me["kind"] != "agent" || asNode(me["session"])["id"] != "A" {
		t.Fatalf("caller missing: %v", me)
	}
	if other["self"] != nil || other["pane_id"] != "p2" || asNode(other["rect"])["x"] != 0.5 {
		t.Fatalf("wrong neighbor: %v", other)
	}
	_, got := apply(t, raw, call("pane.get", LayoutParams{ID: "p2"}))
	for _, pane := range []node{other, asNode(got.(node)["pane"])} {
		page := asNode(pane["panel"])
		if pane["kind"] != "panel" || page["key"] != "default/demo" || page["path"] != "/items/42" || page["title"] != "Example" || page["home"] != "/list" {
			t.Errorf("wrong page: %v", pane)
		}
	}
}

func TestPaneLayoutContentKinds(t *testing.T) {
	for _, tt := range []struct{ fields, kind string }{
		{`"panel":{"key":"default/demo"}`, "panel"},
		{`"browser":{"project":"default","tab":42,"fit":"mobile"}`, "browser"},
		{`"term":{"id":"term1","cwd":"/tmp"}`, "terminal"},
		{`"file":{"path":"/tmp/a"}`, "file"},
		{`"sub":{"sessionId":"A"}`, "subagent"},
		{`"draft":{}`, "empty"},
	} {
		raw := strings.Replace(opsLayout, `"sessionId":"B"`, tt.fields, 1)
		_, result := apply(t, raw, call("pane.layout", LayoutParams{}))
		pane := result.(node)["panes"].([]node)[1]
		if pane["kind"] != tt.kind {
			t.Errorf("%s: %v", tt.kind, pane)
		}
		if tt.kind == "panel" && asNode(pane["panel"])["path"] != "/" {
			t.Errorf("missing default path: %v", pane)
		}
		if tt.kind == "browser" && (pane["fit"] != "mobile" || asNode(pane["browser"])["tab"] != float64(42)) {
			t.Errorf("missing browser details: %v", pane)
		}
	}
}

func TestPaneMoveIntoWorkspaceDropsPlaceholder(t *testing.T) {
	// By title, into the empty workspace by label: its placeholder tab goes away; A takes all of t1.
	raw, _ := apply(t, opsLayout, call("pane.move", LayoutParams{ID: "reviewer", Workspace: "empty", TabLabel: "review"}))
	s := shape(t, raw)
	eq(t, s, "a", "p1", "p4")
	eq(t, s, "empty", "p2")
	if !strings.Contains(raw, `"name":"review"`) {
		t.Error("tab label not set")
	}
}

func TestPaneMoveSplitsAndTabsTravel(t *testing.T) {
	// C (alone in t3) split below A: t3 disappears, no empty tab left behind.
	raw, _ := apply(t, opsLayout, call("pane.move", LayoutParams{ID: "C", TargetPane: "p1", Split: "down"}))
	s := shape(t, raw)
	eq(t, s, "a", "row(col(p1, p4), p2)")

	// Moving a lone pane to a new workspace takes its tab (and its label) along.
	raw, _ = apply(t, opsLayout, call("pane.move", LayoutParams{ID: "p4", NewWorkspace: true}))
	s = shape(t, raw)
	eq(t, s, "a", "row(p1, p2)")
	eq(t, s, "tests", "p4")
}

func TestTabMoveByNumberCountsOwnSessionOnly(t *testing.T) {
	// The caller sees w1 = 1 and w3 = 2 (w2 is another session's), so "2" is w3 and "3" is nothing.
	raw, _ := apply(t, opsLayout, call("tab.move", LayoutParams{ID: "t1", Workspace: "2"}))
	s := shape(t, raw)
	eq(t, s, "empty", "row(p1, p2)")
	eq(t, s, "a", "p4")
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", SessionSpaces(json.RawMessage(opsLayout))["A"], "tab.move", LayoutParams{ID: "t1", Workspace: "3"}); err == nil {
		t.Error("workspace 3 shouldn't resolve")
	}
}

func TestTabMergeAndWorkspaceClose(t *testing.T) {
	raw, _ := apply(t, opsLayout,
		call("tab.move", LayoutParams{ID: "tests", Tab: "t1", Split: "left", Ratio: 0.3}),
		call("workspace.close", LayoutParams{ID: "empty"}),
	)
	s := shape(t, raw)
	eq(t, s, "a", "row(p4, row(p1, p2))")
	if _, ok := s["empty"]; ok {
		t.Error("empty workspace not closed")
	}
	if !strings.Contains(raw, `"ratio":0.3`) {
		t.Errorf("merged tab should take 0.3: %s", raw)
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", SessionSpaces(json.RawMessage(opsLayout))["A"], "workspace.close", LayoutParams{ID: "a"}); err == nil {
		t.Error("closed a workspace that still shows conversations")
	}
}

func TestWorkspaceCreateMoveAndSwap(t *testing.T) {
	raw, res := apply(t, opsLayout, call("workspace.create", LayoutParams{Label: "lb", Position: 1}))
	id := res.(node)["workspace"].(node)["workspace_id"].(string)
	raw, _ = apply(t, raw,
		call("tab.move", LayoutParams{ID: "t3", Workspace: id}),
		call("pane.swap", LayoutParams{ID: "p1", TargetPane: "p4"}),
	)
	var l node
	_ = json.Unmarshal([]byte(raw), &l)
	ws := nodes(l["workspaces"])
	if str(ws[0], "name") != "lb" {
		t.Errorf("new workspace should be first: %v", str(ws[0], "name"))
	}
	s := shape(t, raw)
	eq(t, s, "lb", "p1")
	eq(t, s, "a", "row(p4, p2)")
	// The swapped leaves carry their ids: p1 still shows A.
	c := layoutCall{l: l}
	_, _, p, err := c.pane("p1")
	if err != nil || str(p, "sessionId") != "A" {
		t.Errorf("p1 should still show A: %v %v", p, err)
	}
}

// pane.read with no pane picks the terminal in the caller's tab (focused one first); it never reaches into another tab.
func TestPaneReadFindsTerminalNextToCaller(t *testing.T) {
	read := func(raw, ref string) (string, error) {
		_, r, err := ApplyLayout(json.RawMessage(raw), opsSessions, "A", "default", "pane.read", LayoutParams{ID: ref})
		if err != nil {
			return "", err
		}
		return str(asNode(asNode(r)["pane"]), "term_id"), nil
	}
	if _, err := read(opsLayout, ""); err == nil {
		t.Fatal("no terminal in the caller's tab: want an error")
	}
	if _, err := read(opsLayout, "p2"); err == nil {
		t.Fatal("a conversation pane isn't readable: want an error")
	}
	two := strings.Replace(opsLayout, `"b":{"type":"pane","id":"p2","sessionId":"B"}`,
		`"b":{"type":"split","id":"y","dir":"col","ratio":0.5,"a":{"type":"pane","id":"p5","term":{"id":"T1","cwd":"/r"}},"b":{"type":"pane","id":"p6","term":{"id":"T2","cwd":"/r"}}}`, 1)
	if id, err := read(two, ""); err != nil || id != "T2" {
		t.Fatalf("no focused terminal: want the last one T2, got %q %v", id, err)
	}
	focused := strings.Replace(two, `"focus":"p1"`, `"focus":"p5"`, 1)
	if id, err := read(focused, ""); err != nil || id != "T1" {
		t.Fatalf("want the focused terminal T1, got %q %v", id, err)
	}
	if id, err := read(two, "p5"); err != nil || id != "T1" {
		t.Fatalf("by pane id: want T1, got %q %v", id, err)
	}
}

// A pane floats only with another one left docked; moving it away forgets its float box.
func TestPaneFloatDockAndCleanup(t *testing.T) {
	floats := func(raw string) node {
		var l node
		_ = json.Unmarshal([]byte(raw), &l)
		return asNode(tabsOf(nodes(l["workspaces"])[0])[0]["float"])
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", "default", "pane.float", LayoutParams{ID: "p2"}); err == nil {
		t.Fatal("floated a conversation pane: only Browser panes float")
	}
	browser := strings.Replace(opsLayout, `"id":"p2","sessionId":"B"`, `"id":"p2","browser":{"project":"default"}`, 1)
	raw, _ := apply(t, browser, call("pane.float", LayoutParams{ID: "p2"}))
	if f := floats(raw); f["p2"] == nil {
		t.Fatalf("p2 not floating: %v", f)
	}
	if _, _, err := ApplyLayout(json.RawMessage(raw), opsSessions, "A", "default", "pane.float", LayoutParams{ID: "p1"}); err == nil {
		t.Fatal("floated the last docked pane")
	}
	// --fit on a floating pane changes its page's size; anything but pc / pad / mobile is refused
	phone, _ := apply(t, raw, call("pane.float", LayoutParams{ID: "p2", Fit: "mobile"}))
	if b := asNode(floats(phone)["p2"]); b["fit"] != "mobile" || b["w"] == nil {
		t.Fatalf("fit not set on the floating box: %v", b)
	}
	if _, _, err := ApplyLayout(json.RawMessage(raw), opsSessions, "A", "default", "pane.float", LayoutParams{ID: "p2", Fit: "tv"}); err == nil {
		t.Fatal("took an unknown fit")
	}
	docked, _ := apply(t, raw, call("pane.dock", LayoutParams{ID: "p2"}))
	if f := floats(docked); f != nil {
		t.Fatalf("still floating after dock: %v", f)
	}
	moved, _ := apply(t, raw, call("pane.move", LayoutParams{ID: "p2", NewTab: true}))
	if f := floats(moved); f != nil {
		t.Fatalf("float box left behind: %v", f)
	}
}

// Minimize floats a docked Browser pane and folds it; restore puts it back where it was: docked in the split, or
// floating when it floated before.
func TestPaneMinimizeRestore(t *testing.T) {
	box := func(raw string) node {
		var l node
		_ = json.Unmarshal([]byte(raw), &l)
		return asNode(asNode(tabsOf(nodes(l["workspaces"])[0])[0]["float"])["p2"])
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", "default", "pane.minimize", LayoutParams{ID: "p2"}); err == nil {
		t.Fatal("minimized a conversation pane: only Browser panes float")
	}
	browser := strings.Replace(opsLayout, `"id":"p2","sessionId":"B"`, `"id":"p2","browser":{"project":"default"}`, 1)
	if _, _, err := ApplyLayout(json.RawMessage(browser), opsSessions, "A", "default", "pane.restore", LayoutParams{ID: "p2"}); err == nil {
		t.Fatal("restored a pane that wasn't minimized")
	}
	min, _ := apply(t, browser, call("pane.minimize", LayoutParams{ID: "p2"}))
	if b := box(min); b["min"] != true || b["w"] == nil {
		t.Fatalf("not floating and folded: %v", b)
	}
	back, _ := apply(t, min, call("pane.restore", LayoutParams{ID: "p2"}))
	if b := box(back); b != nil {
		t.Fatalf("minimized from docked: restore should dock it again, got %v", b)
	}
	floated, _ := apply(t, browser, call("pane.float", LayoutParams{ID: "p2"}))
	fmin, _ := apply(t, floated, call("pane.minimize", LayoutParams{ID: "p2"}))
	fback, _ := apply(t, fmin, call("pane.restore", LayoutParams{ID: "p2"}))
	if b := box(fback); b == nil || b["min"] != nil || b["docked"] != nil || b["unchipped"] != true {
		t.Fatalf("minimized from floating: restore should leave it floating, unfolded: %v", b)
	}
	docked, _ := apply(t, min, call("pane.dock", LayoutParams{ID: "p2"}))
	if b := box(docked); b != nil {
		t.Fatalf("still floating after dock: %v", b)
	}
}

// A floating Browser pane is docked once a docked one comes into its tab (the docked one's page would cover it), and
// one can't float over a docked one. Two docked ones in a tab are fine.
func TestFloatDocksUnderBrowser(t *testing.T) {
	floats := func(raw string) node {
		var l node
		_ = json.Unmarshal([]byte(raw), &l)
		return asNode(tabsOf(nodes(l["workspaces"])[0])[0]["float"])
	}
	base := strings.Replace(opsLayout, `"id":"p2","sessionId":"B"`, `"id":"p2","browser":{"project":"default"}`, 1)
	base = strings.Replace(base, `"id":"p4","sessionId":"C"`, `"id":"p4","browser":{"project":"default"}`, 1)
	raw, _ := apply(t, base, call("pane.float", LayoutParams{ID: "p2"}))
	if floats(raw)["p2"] == nil {
		t.Fatal("p2 didn't float")
	}
	moved, _ := apply(t, raw, call("pane.move", LayoutParams{ID: "p4", TargetPane: "p1", Split: "down"}))
	if f := floats(moved); f != nil {
		t.Fatalf("still floating over a docked Browser pane: %v", f)
	}
	if _, _, err := ApplyLayout(json.RawMessage(moved), opsSessions, "A", "default", "pane.float", LayoutParams{ID: "p2"}); err == nil {
		t.Fatal("floated over a docked Browser pane")
	}
}

// pane.fit: a docked Browser pane's page size is kept on the pane (auto removes it); on a floating one it is the box's.
func TestPaneFit(t *testing.T) {
	browserOf := func(raw string) node {
		var l node
		_ = json.Unmarshal([]byte(raw), &l)
		for _, p := range leaves(asNode(tabsOf(nodes(l["workspaces"])[0])[0]["root"])) {
			if p["id"] == "p2" {
				return asNode(p["browser"])
			}
		}
		return nil
	}
	if _, _, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", "default", "pane.fit", LayoutParams{ID: "p2", Fit: "pc"}); err == nil {
		t.Fatal("set a page size on a conversation pane")
	}
	browser := strings.Replace(opsLayout, `"id":"p2","sessionId":"B"`, `"id":"p2","browser":{"project":"default"}`, 1)
	pc, _ := apply(t, browser, call("pane.fit", LayoutParams{ID: "p2", Fit: "pc"}))
	if b := browserOf(pc); b["fit"] != "pc" || b["project"] != "default" {
		t.Fatalf("fit not on the pane: %v", b)
	}
	auto, _ := apply(t, pc, call("pane.fit", LayoutParams{ID: "p2", Fit: "auto"}))
	if b := browserOf(auto); b["fit"] != nil {
		t.Fatalf("auto kept a size: %v", b)
	}
	if _, _, err := ApplyLayout(json.RawMessage(browser), opsSessions, "A", "default", "pane.fit", LayoutParams{ID: "p2", Fit: "tv"}); err == nil {
		t.Fatal("took an unknown fit")
	}
}

func TestProjectNew(t *testing.T) {
	raw, res := apply(t, opsLayout, call("project.new", LayoutParams{ID: " lb ", Cwd: "/r/lb"}))
	b, _ := json.Marshal(res)
	if !strings.Contains(string(b), `"id":"lb"`) || !strings.Contains(string(b), `"restored":false`) {
		t.Fatalf("result: %s", b)
	}
	var l node
	_ = json.Unmarshal([]byte(raw), &l)
	if n := len(nodes(l["spaces"])); n != 3 {
		t.Errorf("spaces: %d, want 3", n)
	}
	var found node
	for _, w := range nodes(l["workspaces"]) {
		if spaceOfWs(w) == "lb" {
			found = w
		}
	}
	if found == nil || str(found, "cwd") != "/r/lb" {
		t.Errorf("no workspace in lb with its cwd: %v", found)
	}
	if str(l, "active") != "w1" {
		t.Errorf("switched to the new project: active %v", l["active"])
	}
	// Taken (also by another project's shown name, case-insensitively), bad characters, reserved
	for _, name := range []string{"LB", "Other", "a/b", "x.y", "api", ""} {
		if _, _, err := ApplyLayout(json.RawMessage(raw), opsSessions, "A", "default", "project.new", LayoutParams{ID: name}); err == nil {
			t.Errorf("%q was accepted", name)
		}
	}
	_, res = apply(t, raw, call("project.list", LayoutParams{}))
	b, _ = json.Marshal(res)
	if !strings.Contains(string(b), `"id":"lb"`) || !strings.Contains(string(b), `"current":true`) {
		t.Errorf("list: %s", b)
	}
}

func TestProjectNewBringsSavedWorkspacesBack(t *testing.T) {
	saved := func(p string) (*work.ProjectLayout, error) {
		if p != "old" {
			return nil, nil
		}
		return &work.ProjectLayout{Workspaces: []json.RawMessage{
			json.RawMessage(`{"id":"wold","name":"repo","activeTab":"tx","tabs":[{"id":"tx","focus":"px","root":{"type":"pane","id":"px","sessionId":"Z"}}]}`),
			json.RawMessage(`{"id":"w1","name":"clash","tabs":[{"id":"ty","root":{"type":"pane","id":"py"}}]}`),
		}}, nil
	}
	out, res, err := ApplyLayout(json.RawMessage(opsLayout), opsSessions, "A", "default", "project.new", LayoutParams{ID: "old"}, LayoutOpts{SavedLayout: saved})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(res)
	if !strings.Contains(string(b), `"restored":true`) {
		t.Errorf("result: %s", b)
	}
	var l node
	_ = json.Unmarshal(out, &l)
	var in []string
	for _, w := range nodes(l["workspaces"]) {
		if spaceOfWs(w) == "old" {
			in = append(in, str(w, "id"))
		}
	}
	if strings.Join(in, ",") != "wold" {
		t.Errorf("old's workspaces: %v (w1 already exists and must be skipped)", in)
	}
}
