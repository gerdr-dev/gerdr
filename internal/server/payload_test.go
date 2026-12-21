package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

func TestSlimSessionsDropsInternalFields(t *testing.T) {
	s := hub.Summary{
		Record: hub.Record{
			ID:             "s1",
			Agent:          "claude",
			AgentSessionID: "as1",
			Cwd:            "/tmp/repo",
			Title:          "Test",
			CreatedAt:      100,
			UpdatedAt:      200,
			SkillDirs:      []string{"/secret/skills"},
			SystemFile:     "/tmp/sys.md",
			TitleKey:       "k1",
			CtxTokens:      1200,
			CtxWindow:      200000,
			GerdrOnly:      true,
			Tags:           map[string]string{"panel": "p1"},
			ArtifactsDir:   "/tmp/art",
		},
		Status:     hub.StRunning,
		LastText:   strings.Repeat("x", 500),
		StopReason: "end_turn",
		Context:    &hub.ContextInfo{Tokens: 1200, Window: 200000},
		Base:       "claude",
		Branch:     "main",
	}
	hostItem := map[string]any{
		"id":         "h:s2",
		"title":      "Remote",
		"lastText":   "big text",
		"systemFile": "/sys",
		"status":     "idle",
	}

	out := slimSessions([]any{s, hostItem})
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded) != 2 {
		t.Fatalf("got %d items, want 2", len(decoded))
	}
	for _, drop := range []string{"lastText", "skillDirs", "systemFile", "titleKey", "ctxTokens", "ctxWindow", "gerdrOnly", "stopReason"} {
		if _, ok := decoded[0][drop]; ok {
			t.Errorf("local summary still contains %q", drop)
		}
	}
	for _, keep := range []string{"id", "agent", "title", "status", "context", "tags", "artifactsDir", "branch"} {
		if _, ok := decoded[0][keep]; !ok {
			t.Errorf("local summary missing %q", keep)
		}
	}
	if _, ok := decoded[1]["lastText"]; ok {
		t.Errorf("host summary still contains lastText")
	}
	if decoded[1]["title"] != "Remote" {
		t.Errorf("host summary title = %v", decoded[1]["title"])
	}
}

func TestRecentSessionsKeepsLayoutUnreadActiveAndParents(t *testing.T) {
	items := []any{
		hub.Summary{Record: hub.Record{ID: "old-idle", UpdatedAt: 10}, Status: hub.StIdle},
		hub.Summary{Record: hub.Record{ID: "old-layout", UpdatedAt: 20}, Status: hub.StIdle},
		hub.Summary{Record: hub.Record{ID: "old-unread", UpdatedAt: 30}, Status: hub.StIdle},
		hub.Summary{Record: hub.Record{ID: "old-running", UpdatedAt: 40}, Status: hub.StRunning},
		hub.Summary{Record: hub.Record{ID: "old-parent", UpdatedAt: 50}, Status: hub.StIdle},
		hub.Summary{Record: hub.Record{ID: "child-of-old", UpdatedAt: 900, Parent: "old-parent"}, Status: hub.StIdle},
		hub.Summary{Record: hub.Record{ID: "newest", UpdatedAt: 1000}, Status: hub.StIdle},
	}
	keep := layoutSessionIDs(
		json.RawMessage(`{"workspaces":[{"tabs":[{"root":{"type":"pane","sessionId":"old-layout"}}]}]}`),
		nil,
		map[string]bool{"old-unread": true},
	)
	got, partial := recentSessions(items, 2, keep)
	if !partial {
		t.Fatalf("expected partial=true")
	}
	ids := map[string]bool{}
	for _, item := range got {
		ids[item.(hub.Summary).ID] = true
	}
	for _, want := range []string{"newest", "child-of-old", "old-parent", "old-layout", "old-unread", "old-running"} {
		if !ids[want] {
			t.Errorf("missing expected session %q (got %v)", want, ids)
		}
	}
	if ids["old-idle"] {
		t.Errorf("unexpectedly kept old-idle")
	}
}

func TestWriteJSONETagReturns304(t *testing.T) {
	payload := []map[string]any{{"id": "a", "title": "hello"}}
	req1 := httptest.NewRequest("GET", "/api/sessions?slim=1", nil)
	rec1 := httptest.NewRecorder()
	writeJSONETag(rec1, req1, payload)
	if rec1.Code != http.StatusOK {
		t.Fatalf("first status = %d", rec1.Code)
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("missing ETag header")
	}

	req2 := httptest.NewRequest("GET", "/api/sessions?slim=1", nil)
	req2.Header.Set("If-None-Match", etag)
	rec2 := httptest.NewRecorder()
	writeJSONETag(rec2, req2, payload)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("second status = %d, want 304", rec2.Code)
	}
	if rec2.Body.Len() != 0 {
		t.Fatalf("expected empty 304 body, got %d bytes", rec2.Body.Len())
	}
}

func TestAddonCodeSplitAndCache(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "addons", "demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.js"), []byte(`export default { setup() {} };`), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := &Server{Addons: addons.New(root, nil)}
	mux := http.NewServeMux()
	srv.addonRoutes(mux)

	// Default GET /api/addons still includes inline code for backward compatibility.
	recFull := httptest.NewRecorder()
	mux.ServeHTTP(recFull, httptest.NewRequest("GET", "/api/addons", nil))
	var full []map[string]any
	if err := json.Unmarshal(recFull.Body.Bytes(), &full); err != nil || len(full) != 1 {
		t.Fatalf("full list err=%v len=%d", err, len(full))
	}
	if full[0]["code"] == nil || full[0]["code"] == "" {
		t.Fatalf("expected inline code in default /api/addons")
	}
	hash, _ := full[0]["hash"].(string)

	// ?code=0 strips code and marks hasCode=true.
	recSlim := httptest.NewRecorder()
	mux.ServeHTTP(recSlim, httptest.NewRequest("GET", "/api/addons?code=0", nil))
	var slim []map[string]any
	if err := json.Unmarshal(recSlim.Body.Bytes(), &slim); err != nil || len(slim) != 1 {
		t.Fatalf("slim list err=%v len=%d", err, len(slim))
	}
	if slim[0]["code"] != nil {
		t.Fatalf("expected code omitted with ?code=0")
	}
	if slim[0]["hasCode"] != true {
		t.Fatalf("expected hasCode=true with ?code=0")
	}

	// /api/addons/demo/code.js?v=<hash> serves JS with immutable cache control.
	recCode := httptest.NewRecorder()
	mux.ServeHTTP(recCode, httptest.NewRequest("GET", "/api/addons/demo/code.js?v="+hash, nil))
	if recCode.Code != http.StatusOK {
		t.Fatalf("code status = %d", recCode.Code)
	}
	if !strings.Contains(recCode.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable cache-control, got %q", recCode.Header().Get("Cache-Control"))
	}
	if !strings.Contains(recCode.Body.String(), "setup") {
		t.Fatalf("unexpected code body: %q", recCode.Body.String())
	}
}

func TestRescueCacheControl(t *testing.T) {
	srv := &Server{}
	mux := http.NewServeMux()
	srv.rescueRoutes(mux)

	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, httptest.NewRequest("GET", "/rescue/app.js?v="+rescueHash, nil))
	if rec1.Code != http.StatusOK || !strings.Contains(rec1.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("versioned rescue status=%d cc=%q", rec1.Code, rec1.Header().Get("Cache-Control"))
	}

	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest("GET", "/rescue/app.js", nil))
	if rec2.Code != http.StatusOK || rec2.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("unversioned rescue status=%d cc=%q", rec2.Code, rec2.Header().Get("Cache-Control"))
	}
}
