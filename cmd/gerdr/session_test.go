package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// A conversation shown in a panel's own layout is open, the same as one in Code's, and belongs to the panel's project.
// The list once read Code's layout only: the Superagent's running tasks, on screen, came out as closed.
func TestSessionListPanelPanes(t *testing.T) {
	t.Setenv("GERDR_DIR", t.TempDir())
	t.Setenv("GERDR_TERM", "")
	t.Setenv("CODEX_THREAD_ID", "")
	t.Setenv("GERDR_NATIVE_SESSION_ID", "")
	t.Setenv("CLAUDE_CODE_SESSION_ID", "claude-self")
	pane := func(id string) string {
		return `{"version":1,"workspaces":[{"id":"w` + id + `","tabs":[{"id":"t","root":{"type":"pane","id":"p","sessionId":"` + id + `"}}]}]}`
	}
	self := "task"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/resolve":
			_, _ = w.Write([]byte(`{"id":"` + self + `"}`))
		case "/api/hello":
			_, _ = w.Write([]byte(`{"sessions":[{"id":"code"},{"id":"task"},{"id":"gone"},{"id":"other"}],
				"layout":` + pane("code") + `,
				"panelLayouts":{"default/superagent":` + pane("task") + `,"lb/superagent":` + pane("other") + `}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	open := func() map[string]bool {
		t.Helper()
		list, err := (&apiClient{base: srv.URL, http: srv.Client()}).list()
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]bool{}
		for _, s := range list {
			out[s.ID] = *s.inUI
			if closed := s.view("")["closed"] == true; closed == *s.inUI {
				t.Errorf("%s: closed %v, but shown in a pane %v", s.ID, closed, *s.inUI)
			}
		}
		return out
	}
	check := func(got, want map[string]bool) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		for id, o := range want {
			if g, ok := got[id]; !ok || g != o {
				t.Fatalf("got %v, want %v", got, want)
			}
		}
	}
	// From a pane in the default project's panel: its project's panes and the closed ones, not another project's
	check(open(), map[string]bool{"code": true, "task": true, "gone": false})
	// From no pane (the caller can't be placed): every project's
	self = "gone"
	check(open(), map[string]bool{"code": true, "task": true, "gone": false, "other": true})
}
