package server

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/zbysir/dialhome/relay"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/hub"
	"github.com/gerdr-dev/gerdr/internal/peer"
	"github.com/gerdr-dev/gerdr/internal/remote"
	"github.com/gerdr-dev/gerdr/internal/term"
)

// A console and a host, both real servers: the host on its peer port (self-signed TLS, peer devices only), the
// console pinning that certificate from the invite (docs/dev/MULTIHOST.md). No remote access on the host.
func hostPair(t *testing.T) (console *Server, ch http.Handler, hostSrv *Server) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	rm, err := remote.Open(t.TempDir(), config.Remote{DeviceTTL: 24 * time.Hour, ReauthAfter: 24 * time.Hour,
		PeerPort: port, PeerAddrs: []string{"127.0.0.1:1", net.JoinHostPort("127.0.0.1", fmt.Sprint(port))}},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rm.Close)
	hostSrv = &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t), Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`),
		Terms: term.New(os.Environ, slog.New(slog.NewTextHandler(io.Discard, nil)))}
	t.Cleanup(hostSrv.Terms.Close)
	hh := hostSrv.Handler()
	rm.Start(RemoteHandler(hh))

	// The peer code is minted on the host's local port, by a person (token). The first address is a dead one: the
	// console must move on to the next.
	w := do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"peer":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var code struct{ URL string }
	if json.Unmarshal(w.Body.Bytes(), &code); w.Code != 200 || !strings.HasPrefix(code.URL, "gerdr://127.0.0.1:1/?peer=") {
		t.Fatalf("peer code: %d %s", w.Code, w.Body)
	}

	// The console has sessions of its own too (same ids as the host's: they must not get mixed up)
	ch2 := reportHub(t)
	pm, err := peer.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	console = &Server{Token: "console-token-console-token-console", Hub: ch2, Peers: pm, Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	ch = console.Handler()
	w = do(ch, "POST", "/api/hosts", strings.NewReader(`{"invite":`+mustJSON(code.URL)+`,"name":"mini"}`), hdr("Authorization", "Bearer "+console.Token), csrf)
	if w.Code != 200 {
		t.Fatalf("add host: %d %s", w.Code, w.Body)
	}
	return console, ch, hostSrv
}

func mustJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

func TestHostSessionsAndOps(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)

	// The host sees the console as a peer device that is never asked for a passkey
	devs := hostSrv.Remote.Auth.Devices()
	if len(devs) != 1 || !devs[0].Peer || devs[0].Temp || !strings.Contains(devs[0].Label, "Gerdr") {
		t.Fatalf("host's device list: %+v", devs)
	}

	w := do(ch, "GET", "/api/sessions", nil, auth)
	var list []struct {
		ID       string
		ReportTo string
		Host     *peer.HostRef
	}
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	byID := map[string]int{}
	for i, s := range list {
		byID[s.ID] = i
	}
	i, ok := byID["mini:w1"]
	if !ok {
		t.Fatalf("host sessions not merged: %s", w.Body)
	}
	if s := list[i]; s.Host == nil || s.Host.ID != "mini" || s.ReportTo != "mini:boss" {
		t.Fatalf("summary not rewritten: %+v", s)
	}

	w = do(ch, "GET", "/api/sessions/mini:w1/events", nil, auth)
	var evs []map[string]any
	if json.Unmarshal(w.Body.Bytes(), &evs); w.Code != 200 || len(evs) != 3 {
		t.Fatalf("events through the console: %d %s", w.Code, w.Body)
	}

	w = do(ch, "POST", "/api/sessions/mini:w2/rename", strings.NewReader(`{"Title":"from the console"}`), auth, csrf)
	if w.Code != 200 {
		t.Fatalf("rename: %d %s", w.Code, w.Body)
	}
	if s, _ := hostSrv.Hub.Session("w2"); s.Summary().Title != "from the console" {
		t.Fatalf("rename didn't reach the host: %q", s.Summary().Title)
	}

	w = do(ch, "GET", "/api/sessions/mini:w1", nil, auth)
	if !strings.Contains(w.Body.String(), `"id":"mini:w1"`) {
		t.Fatalf("one summary not rewritten: %s", w.Body)
	}
	// The proxy paths need this computer's credential like /api/ does
	for _, p := range []string{"/h/mini/api/sessions", "/api/sessions/mini:w1", "/api/fs/dirs?host=mini"} {
		if w := do(ch, "GET", p, nil); w.Code != 401 {
			t.Fatalf("%s without a token: %d", p, w.Code)
		}
	}
	if w := do(ch, "POST", "/h/mini/api/sessions/w1/cancel", nil, auth); w.Code != 403 {
		t.Fatalf("a write through /h/ without the CSRF header: %d", w.Code)
	}
	if w := do(ch, "GET", "/h/mini/api/sessions?local=1", nil, auth); !strings.Contains(w.Body.String(), `"mini:w1"`) {
		t.Fatalf("/h/ proxy: %s", w.Body)
	}
	if w := do(ch, "GET", "/api/sessions/nope:w1", nil, auth); w.Code != 404 {
		t.Fatalf("unknown host: %d", w.Code)
	}
	// Removing the host here forgets it
	if w := do(ch, "DELETE", "/api/hosts/mini", nil, auth, csrf); w.Code != 200 {
		t.Fatalf("remove: %d", w.Code)
	}
	if w := do(ch, "GET", "/api/sessions", nil, auth); strings.Contains(w.Body.String(), "mini:") {
		t.Fatalf("removed host still listed: %s", w.Body)
	}
}

// The console's /ws carries a host session's log: watched through the upstream, ids prefixed.
func TestHostWS(t *testing.T) {
	console, ch, _ := hostPair(t)
	cs := httptest.NewServer(ch)
	defer cs.Close()
	hdrs := http.Header{"Authorization": {"Bearer " + console.Token}}
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(cs.URL, "http")+"/ws", hdrs)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.WriteJSON(map[string]any{"t": "watch", "ids": []string{"mini:w1"}})
	deadline := time.Now().Add(10 * time.Second)
	_ = conn.SetReadDeadline(deadline)
	for time.Now().Before(deadline) {
		_, b, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		var batch []struct {
			T      string
			ID     string
			Events []map[string]any
		}
		_ = json.Unmarshal(b, &batch)
		for _, m := range batch {
			if m.T == "events" && m.ID == "mini:w1" && len(m.Events) == 3 {
				return
			}
		}
	}
	t.Fatal("no events for the host session")
}

// A host session reporting to a console session: kept on the console (the host can't reach it), shown on the
// summary here, the host's own same-host target cleared; the reporter can read the host session for the report.
func TestHostReportTo(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	w := do(ch, "POST", "/api/sessions/mini:w1/meta", strings.NewReader(`{"reportTo":"boss"}`), auth, csrf)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"reportTo":"boss"`) {
		t.Fatalf("meta: %d %s", w.Code, w.Body)
	}
	if got := console.Peers.ReportTo("mini:w1"); got != "boss" {
		t.Fatalf("console-side target: %q", got)
	}
	if s, _ := hostSrv.Hub.Session("w1"); s.Summary().ReportTo != "" {
		t.Fatalf("the host's own target should give way, got %q", s.Summary().ReportTo)
	}
	rp := newReporter(console)
	sum, evs, err := rp.source("mini:w1")
	if err != nil || sum.ID != "mini:w1" || len(evs) != 3 || lastReply(evs) == "" {
		t.Fatalf("source: %+v %d %v", sum.ID, len(evs), err)
	}
	if st, ok := rp.state("mini:w2"); !ok || st == "" {
		t.Fatalf("state of a host session: %q %v", st, ok)
	}
	// A console session may report to a host session too (Hub.Elsewhere)
	if w := do(ch, "POST", "/api/sessions/w2/meta", strings.NewReader(`{"reportTo":"mini:boss"}`), auth, csrf); w.Code != 200 {
		t.Fatalf("console → host target: %d %s", w.Code, w.Body)
	}
	// A target on the same host goes back to the host
	w = do(ch, "POST", "/api/sessions/mini:w1/meta", strings.NewReader(`{"reportTo":"mini:boss"}`), auth, csrf)
	if w.Code != 200 || console.Peers.ReportTo("mini:w1") != "" {
		t.Fatalf("same-host target: %d %s", w.Code, w.Body)
	}
	if s, _ := hostSrv.Hub.Session("w1"); s.Summary().ReportTo != "boss" {
		t.Fatalf("host target: %q", s.Summary().ReportTo)
	}
}

// Files cross as they are: an upload lands on the host (even one that looks like JSON) and reads back through /h/.
func TestHostFiles(t *testing.T) {
	console, ch, _ := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	content := `{"from":"x","reportTo":"y"}`
	w := do(ch, "POST", "/api/fs/upload?host=mini&name=a.json", strings.NewReader(content), auth, csrf, hdr("Content-Type", "application/json"))
	var up struct{ Path string }
	if json.Unmarshal(w.Body.Bytes(), &up); w.Code != 200 || up.Path == "" {
		t.Fatalf("upload: %d %s", w.Code, w.Body)
	}
	w = do(ch, "GET", "/h/mini/api/fs/raw?path="+url.QueryEscape(up.Path), nil, auth)
	if w.Code != 200 || w.Body.String() != content {
		t.Fatalf("raw: %d %q", w.Code, w.Body.String())
	}
	w = do(ch, "GET", "/api/fs/stat?host=mini&path="+url.QueryEscape(up.Path), nil, auth)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "a.json") {
		t.Fatalf("stat: %d %s", w.Code, w.Body)
	}
}

// `gerdr session open` on a host session opens it on this computer's screen
func TestHostOpenHere(t *testing.T) {
	console, ch, _ := hostPair(t)
	sub := console.Hub.Subscribe()
	defer console.Hub.Unsubscribe(sub)
	if w := do(ch, "POST", "/api/sessions/mini:w2/open", strings.NewReader(`{"near":"x"}`), hdr("Authorization", "Bearer "+console.Token), csrf); w.Code != 200 {
		t.Fatalf("open: %d %s", w.Code, w.Body)
	}
	for {
		select {
		case m := <-sub.C():
			if b, _ := json.Marshal(m); m.T == "open" && strings.Contains(string(b), "mini:w2") {
				return
			}
		case <-time.After(3 * time.Second):
			t.Fatal("no open broadcast here")
		}
	}
}

// A WebSocket to another computer goes through as is (the remote screen's stream does this; tested with the host's
// /ws, since the screen would capture this machine's real display).
func TestHostWSProxy(t *testing.T) {
	console, ch, _ := hostPair(t)
	cs := httptest.NewServer(ch)
	defer cs.Close()
	base := "ws" + strings.TrimPrefix(cs.URL, "http")
	if _, resp, err := websocket.DefaultDialer.Dial(base+"/h/mini/ws", nil); err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("no token should be a 401, got %v %v", resp, err)
	}
	conn, _, err := websocket.DefaultDialer.Dial(base+"/h/mini/ws", http.Header{"Authorization": {"Bearer " + console.Token}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// Straight through: the host's own ids, not rewritten (this is the host's /ws, not the console's)
	_ = conn.WriteJSON(map[string]any{"t": "watch", "ids": []string{"w1"}})
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		_, b, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `"t":"events"`) && strings.Contains(string(b), `"id":"w1"`) {
			return
		}
	}
}

// Carrying a conversation on on another computer: the log comes along (plus the move notice), both ways, and the
// images it shows are copied to the computer it moves to.
func TestHostMoveConversation(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	here := t.TempDir()
	w := do(ch, "POST", "/api/sessions", strings.NewReader(`{"continueFrom":"mini:w1","cwd":`+mustJSON(here)+`}`), auth, csrf)
	if w.Code != 200 {
		t.Fatalf("host → here: %d %s", w.Code, w.Body)
	}
	var sum struct{ ID, Agent, Title string }
	_ = json.Unmarshal(w.Body.Bytes(), &sum)
	moved, err := console.Hub.Session(sum.ID)
	if err != nil || sum.Agent != "claude" {
		t.Fatalf("new session here: %+v %v", sum, err)
	}
	if evs := moved.Events(); len(evs) != 4 || evs[3].Kind != hub.EvNotice || !strings.Contains(evs[3].Text, "mini") {
		t.Fatalf("moved log: %d events", len(evs))
	}
	there := t.TempDir()
	w = do(ch, "POST", "/api/sessions", strings.NewReader(`{"continueFrom":"w1","host":"mini","cwd":`+mustJSON(there)+`}`), auth, csrf)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"id":"mini:`) {
		t.Fatalf("here → host: %d %s", w.Code, w.Body)
	}
	_ = json.Unmarshal(w.Body.Bytes(), &sum)
	_, rest := peer.Split(sum.ID)
	if s, err := hostSrv.Hub.Session(rest); err != nil || len(s.Events()) != 4 {
		t.Fatalf("moved there: %v", err)
	}

	img := base64.StdEncoding.EncodeToString([]byte("not really a png"))
	u := hostSrv.Hub.SaveBlob(img)
	hash := strings.TrimPrefix(u, hub.BlobURL)
	evs := []*hub.Event{{Kind: hub.EvUser, Content: []json.RawMessage{json.RawMessage(`{"type":"image","blob":"` + u + `"}`)}}}
	if err := console.copyBlobs(context.Background(), "mini:w1", "", evs); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(console.Hub.BlobPath(hash)); err != nil || string(b) != "not really a png" {
		t.Fatalf("image not copied: %v", err)
	}
}

// Artifact folders through the console: list a folder on the host, write a file only if it's still the version we
// had (412 with the current one when it isn't), and a new file only if it isn't there yet.
func TestHostFolderAPI(t *testing.T) {
	console, ch, _ := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "out"), 0o755)
	os.WriteFile(filepath.Join(dir, "out", "a.txt"), []byte("one"), 0o644)
	os.WriteFile(filepath.Join(dir, ".gerdrignore"), []byte("*.tmp\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "x.tmp"), []byte("skip"), 0o644)
	w := do(ch, "GET", "/api/fs/tree?host=mini&path="+url.QueryEscape(dir), nil, auth)
	var tree struct {
		Files []struct{ Path, Sha256 string }
	}
	if json.Unmarshal(w.Body.Bytes(), &tree); w.Code != 200 || len(tree.Files) != 2 || tree.Files[1].Path != "out/a.txt" {
		t.Fatalf("tree: %d %s", w.Code, w.Body)
	}
	sha := tree.Files[1].Sha256
	put := func(name, match, body string) *httptest.ResponseRecorder {
		q := url.Values{"host": {"mini"}, "path": {filepath.Join(dir, name)}, "ifMatch": {match}}
		return do(ch, "PUT", "/api/fs/file?"+q.Encode(), strings.NewReader(body), auth, csrf, hdr("Content-Type", "application/json"))
	}
	if w := put("out/a.txt", sha, "two"); w.Code != 200 {
		t.Fatalf("put on the right base: %d %s", w.Code, w.Body)
	}
	if w := put("out/a.txt", sha, "three"); w.Code != http.StatusPreconditionFailed || !strings.Contains(w.Body.String(), "current") {
		t.Fatalf("put on a stale base: %d %s", w.Code, w.Body)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "out", "a.txt")); string(b) != "two" {
		t.Fatalf("content: %q", b)
	}
	if w := put("new/b.json", "none", `{"from":"x"}`); w.Code != 200 {
		t.Fatalf("new file: %d %s", w.Code, w.Body)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "new", "b.json")); string(b) != `{"from":"x"}` {
		t.Fatalf("a json file must pass as is: %q", b)
	}
	if w := put("new/b.json", "none", "again"); w.Code != http.StatusPreconditionFailed {
		t.Fatalf("none on an existing file: %d", w.Code)
	}

	// What `gerdr host cp` uses: every file (all=1, ignores off but exclude=), modes, and a write that keeps the mode
	os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
	os.WriteFile(filepath.Join(dir, ".git", "HEAD"), []byte("ref"), 0o644)
	os.WriteFile(filepath.Join(dir, "run.sh"), []byte("#!/bin/sh"), 0o755)
	w = do(ch, "GET", "/api/fs/tree?host=mini&all=1&exclude=new&path="+url.QueryEscape(dir), nil, auth)
	var all struct {
		All   bool
		Files []struct {
			Path string
			Mode uint32
		}
	}
	got := map[string]uint32{}
	if json.Unmarshal(w.Body.Bytes(), &all); w.Code == 200 {
		for _, f := range all.Files {
			got[f.Path] = f.Mode
		}
	}
	if !all.All || got[".git/HEAD"] != 0o644 || got["run.sh"] != 0o755 || got["x.tmp"] == 0 || got[".gerdrignore"] == 0 || got["new/b.json"] != 0 {
		t.Fatalf("tree all=1: %d %s", w.Code, w.Body)
	}
	q := url.Values{"host": {"mini"}, "path": {filepath.Join(dir, "bin", "tool")}, "ifMatch": {"*"}, "mode": {"755"}}
	w = do(ch, "PUT", "/api/fs/file?"+q.Encode(), strings.NewReader("\x00\xff"), auth, csrf, hdr("Content-Type", "application/octet-stream"))
	if st, err := os.Stat(filepath.Join(dir, "bin", "tool")); w.Code != 200 || err != nil || st.Mode().Perm() != 0o755 || !strings.Contains(w.Body.String(), `"mode":493`) {
		t.Fatalf("put with mode: %d %s", w.Code, w.Body)
	}
}

// Report loops of any length are refused, wherever each step is kept (here, on the host, or here for a host
// session). Both hubs start with w1 → boss and w2 → boss (reportHub).
func TestHostReportLoops(t *testing.T) {
	console, ch, _ := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	meta := func(id, to string) *httptest.ResponseRecorder {
		return do(ch, "POST", "/api/sessions/"+id+"/meta", strings.NewReader(`{"reportTo":`+mustJSON(to)+`}`), auth, csrf)
	}
	// b ↔ c across two computers: c → b is fine, then b → c closes the loop (either side may be asked last)
	if w := meta("w2", "mini:w2"); w.Code != 200 {
		t.Fatalf("here w2 → mini:w2: %d %s", w.Code, w.Body)
	}
	if w := meta("mini:w2", "w2"); w.Code != 400 || !strings.Contains(w.Body.String(), "绕回") {
		t.Fatalf("mini:w2 → w2 should be a loop: %d %s", w.Code, w.Body)
	}
	if w := meta("mini:w2", "boss"); w.Code != 200 {
		t.Fatalf("mini:w2 → boss (no loop): %d %s", w.Code, w.Body)
	}
	// a → b → c → a over three places: mini:w1 → boss (kept here), boss → mini:boss (here), mini:boss → mini:w1
	// (on the host: the host alone sees no loop, mini:w1's target is kept here)
	if w := meta("mini:w1", "boss"); w.Code != 200 {
		t.Fatalf("mini:w1 → boss: %d %s", w.Code, w.Body)
	}
	if w := meta("boss", "mini:boss"); w.Code != 200 {
		t.Fatalf("boss → mini:boss: %d %s", w.Code, w.Body)
	}
	if w := meta("mini:boss", "mini:w1"); w.Code != 400 || !strings.Contains(w.Body.String(), "绕回") {
		t.Fatalf("mini:boss → mini:w1 closes a three-step loop: %d %s", w.Code, w.Body)
	}
	// And from the other end: a session here asked to report into a chain that comes back to it
	if w := meta("w1", "mini:w2"); w.Code != 200 {
		t.Fatalf("w1 → mini:w2 → boss → mini:boss (no loop): %d %s", w.Code, w.Body)
	}
	if w := meta("boss", "w1"); w.Code != 400 || !strings.Contains(w.Body.String(), "绕回") {
		t.Fatalf("boss → w1 → mini:w2 → boss is a loop: %d %s", w.Code, w.Body)
	}
}

// A terminal on another computer: made through this one, its id comes back as "<host>:<id>", and its WebSocket
// (input and output) goes through the proxy.
func TestHostTerminal(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	dir := t.TempDir()
	w := do(ch, "POST", "/api/terms", strings.NewReader(`{"host":"mini","cwd":`+mustJSON(dir)+`}`), auth, csrf)
	var info struct{ ID, Cwd string }
	if json.Unmarshal(w.Body.Bytes(), &info); w.Code != 200 || !strings.HasPrefix(info.ID, "mini:") {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	_, rest := peer.Split(info.ID)
	if hostSrv.Terms.Get(rest) == nil {
		t.Fatal("the shell isn't on the host")
	}
	if w := do(ch, "GET", "/api/terms/"+info.ID, nil, auth); w.Code != 200 || !strings.Contains(w.Body.String(), `"id":"`+info.ID+`"`) {
		t.Fatalf("info: %d %s", w.Code, w.Body)
	}
	cs := httptest.NewServer(ch)
	defer cs.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(cs.URL, "http")+"/api/terms/"+info.ID+"/ws", http.Header{"Authorization": {"Bearer " + console.Token}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.WriteMessage(websocket.BinaryMessage, []byte("echo hello-from-$((40+2))\r"))
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var got strings.Builder
	for !strings.Contains(got.String(), "hello-from-42") {
		typ, b, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("no output from the host's shell: %v (%q)", err, got.String())
		}
		if typ == websocket.BinaryMessage {
			got.Write(b)
		}
	}
	if w := do(ch, "DELETE", "/api/terms/"+info.ID, nil, auth, csrf); w.Code != 200 {
		t.Fatalf("kill: %d %s", w.Code, w.Body)
	}
}

// A panel's conversation (a board's worker) can `gerdr session new` only a helper reporting back to it (panelCaller),
// here or on another computer; the helper is the panel's and isn't placed in Code. Any other conversation still can.
func TestPanelConversationSessionNew(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	if w := do(ch, "POST", "/api/sessions/w2/meta", strings.NewReader(`{"tags":{"panel":"default/board"}}`), auth, csrf); w.Code != 200 {
		t.Fatalf("tag: %d %s", w.Code, w.Body)
	}
	here := t.TempDir()
	for _, body := range []string{
		`{"cwd":` + mustJSON(here) + `,"open":{"near":"w2"}}`,
		`{"cwd":` + mustJSON(here) + `,"reportTo":"w1","open":{"near":"w2"}}`,
		`{"cwd":` + mustJSON(here) + `,"open":{"near":"w2","workspace":"new"}}`,
		`{"host":"mini","cwd":` + mustJSON(here) + `,"open":{"near":"w2"}}`,
	} {
		if w := do(ch, "POST", "/api/sessions", strings.NewReader(body), auth, csrf); w.Code != 400 || !strings.Contains(w.Body.String(), "default/board") {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body)
		}
	}
	w := do(ch, "POST", "/api/sessions", strings.NewReader(`{"host":"mini","cwd":`+mustJSON(here)+`,"reportTo":"w2","open":{"near":"w2"}}`), auth, csrf)
	var sum struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(w.Body.Bytes(), &sum); w.Code != 200 || !strings.HasPrefix(sum.ID, "mini:") {
		t.Fatalf("helper on a host: %d %s", w.Code, w.Body)
	}
	if s, err := hostSrv.Hub.Session(strings.TrimPrefix(sum.ID, "mini:")); err != nil || s.Summary().Tags["panel"] != "default/board" {
		t.Fatalf("host helper not the panel's: %v %v", err, s)
	}
	w = do(ch, "POST", "/api/sessions", strings.NewReader(`{"cwd":`+mustJSON(here)+`,"reportTo":"w2","open":{"near":"w2","workspace":"new"}}`), auth, csrf)
	if json.Unmarshal(w.Body.Bytes(), &sum); w.Code != 200 {
		t.Fatalf("helper here: %d %s", w.Code, w.Body)
	}
	if s, err := console.Hub.Session(sum.ID); err != nil || s.Summary().Tags["panel"] != "default/board" || s.Summary().ReportTo != "w2" || s.Summary().Parent != "w2" {
		t.Fatalf("helper here not the panel's, reporting to its caller: %v %+v", err, s)
	}
	if w := do(ch, "POST", "/api/sessions", strings.NewReader(`{"cwd":`+mustJSON(here)+`,"open":{"near":"w1"}}`), auth, csrf); w.Code != 200 {
		t.Fatalf("plain caller: %d %s", w.Code, w.Body)
	}
}

// `gerdr host exec`: a command run on the host through this one, its output and exit code back; a timeout stops it.
// `gerdr pane read / send` on a terminal pane showing a host's terminal reach that terminal.
func TestHostExecAndTerminalPane(t *testing.T) {
	console, ch, hostSrv := hostPair(t)
	auth := hdr("Authorization", "Bearer "+console.Token)
	dir := t.TempDir()
	exec := func(body string) (int, hub.ExecResult, string) {
		w := do(ch, "POST", "/api/exec?host=mini", strings.NewReader(body), auth, csrf)
		var r hub.ExecResult
		_ = json.Unmarshal(w.Body.Bytes(), &r)
		return w.Code, r, w.Body.String()
	}
	code, r, raw := exec(`{"command":"echo out-$((40+2)); echo err >&2; echo /api/blobs/x; exit 3","cwd":` + mustJSON(dir) + `}`)
	if code != 200 || r.Code != 3 || !strings.Contains(r.Output, "out-42") || !strings.Contains(r.Output, "err") || r.Cwd != dir {
		t.Fatalf("exec: %d %s", code, raw)
	}
	if !strings.Contains(r.Output, "\n/api/blobs/x") {
		t.Fatalf("a command's output must pass untouched, not as a URL to rewrite: %q", r.Output)
	}
	start := time.Now()
	code, r, raw = exec(`{"command":"sleep 30","timeout":300}`)
	if code != 200 || !r.TimedOut || time.Since(start) > 10*time.Second {
		t.Fatalf("timeout: %d %s after %s", code, raw, time.Since(start))
	}
	if code, _, raw = exec(`{"command":"true","cwd":"/no/such/dir"}`); code != 400 {
		t.Fatalf("missing directory: %d %s", code, raw)
	}
	// Raw stdin through the proxy: bytes (NUL, invalid UTF-8) and size (past the old 32 MB cut) arrive unchanged
	bin := bytes.Repeat([]byte{0x00, 0xff, 0xc3, 0x28, '"', '\\', 'u', 0x80}, 5<<20)
	q := url.Values{"host": {"mini"}, "stdin": {"1"}, "command": {"cat > in.bin"}, "cwd": {dir}}
	w0 := do(ch, "POST", "/api/exec?"+q.Encode(), bytes.NewReader(bin), auth, csrf, hdr("Content-Type", "application/octet-stream"))
	_ = json.Unmarshal(w0.Body.Bytes(), &r)
	sum := sha256.Sum256(bin)
	if got, _ := os.ReadFile(filepath.Join(dir, "in.bin")); w0.Code != 200 || r.Code != 0 || !bytes.Equal(got, bin) ||
		r.Stdin == nil || r.Stdin.Bytes != int64(len(bin)) || r.Stdin.Sha256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("raw stdin: %d %+v, wrote %d of %d bytes", w0.Code, r.Stdin, len(got), len(bin))
	}
	if w := do(ch, "POST", "/api/exec?host=nope", strings.NewReader(`{"command":"true"}`), auth, csrf); w.Code != 404 {
		t.Fatalf("unknown host: %d %s", w.Code, w.Body)
	}

	// A terminal pane in this computer's layout showing the host's terminal
	w := do(ch, "POST", "/api/terms", strings.NewReader(`{"host":"mini","cwd":`+mustJSON(dir)+`}`), auth, csrf)
	var info struct{ ID string }
	if json.Unmarshal(w.Body.Bytes(), &info); w.Code != 200 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	layout := `{"version":1,"active":"w1","spaces":[{"id":"default","name":"default"}],"workspaces":[{"id":"w1","name":"a","activeTab":"t1",` +
		`"tabs":[{"id":"t1","focus":"p1","root":{"type":"pane","id":"p1","term":{"id":"` + info.ID + `","cwd":"/r"}}}]}]}`
	if err := console.Layout.Set(json.RawMessage(layout)); err != nil {
		t.Fatal(err)
	}
	op := func(method, params string) (int, string) {
		w := do(ch, "POST", "/api/layout/op", strings.NewReader(`{"method":"`+method+`","project":"default","params":`+params+`}`), auth, csrf)
		return w.Code, w.Body.String()
	}
	if c, b := op("pane.send", `{"id":"p1","text":"echo typed-$((6*7))"}`); c != 200 {
		t.Fatalf("send: %d %s", c, b)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		c, b := op("pane.read", `{"id":"p1","lines":-1}`)
		if c == 200 && strings.Contains(b, "typed-42") && strings.Contains(b, `"host":"mini"`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("read: %d %s", c, b)
		}
		time.Sleep(100 * time.Millisecond)
	}
	_, rest := peer.Split(info.ID)
	_ = hostSrv.Terms.Kill(rest)
	if c, b := op("pane.read", `{"id":"p1"}`); c != 404 {
		t.Fatalf("a gone terminal: %d %s", c, b)
	}
}

// A host with remote access can still be paired at its remote address ("https://<name>/?peer=CODE", what an older
// Gerdr's invite says), through the relay path's rules.
func TestHostPairRemoteAddress(t *testing.T) {
	t.Run("old invite", func(t *testing.T) { testHostPairRemote(t, false) })
	t.Run("peer invite, falling back", func(t *testing.T) { testHostPairRemote(t, true) })
}

func testHostPairRemote(t *testing.T, viaPeerInvite bool) {
	rm, err := remote.Open(t.TempDir(), config.Remote{RelayURL: "https://relay.example.com", Host: testHost, DeviceTTL: 24 * time.Hour, ReauthAfter: 24 * time.Hour},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	hostSrv := &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t), Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	hh := hostSrv.Handler()
	ts := httptest.NewUnstartedServer(RemoteHandler(hh))
	ts.EnableHTTP2 = true
	ts.StartTLS()
	t.Cleanup(ts.Close)
	code := rm.Auth.MintPeerCode
	c, _ := code()

	pm, err := peer.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	addr := ts.Listener.Addr().String()
	pm.Route(func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}, &tls.Config{InsecureSkipVerify: true})
	console := &Server{Token: "console-token-console-token-console", Hub: reportHub(t), Peers: pm, Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	ch := console.Handler()
	// A peer port invite whose addresses don't answer (away from home): the console falls back to the remote address
	inv := "gerdr://127.0.0.1:1/?peer=" + c + "&fp=" + strings.Repeat("a", 52) + "&name=mini&remote=" + url.QueryEscape("https://"+testHost)
	if !viaPeerInvite {
		inv = "https://" + testHost + "/?peer=" + c
	}
	w := do(ch, "POST", "/api/hosts", strings.NewReader(`{"invite":`+mustJSON(inv)+`,"name":"mini"}`), hdr("Authorization", "Bearer "+console.Token), csrf)
	if w.Code != 200 {
		t.Fatalf("add host: %d %s", w.Code, w.Body)
	}
	w = do(ch, "GET", "/api/sessions", nil, hdr("Authorization", "Bearer "+console.Token))
	if !strings.Contains(w.Body.String(), `"mini:w1"`) {
		t.Fatalf("host sessions not merged: %s", w.Body)
	}
	if h, _ := pm.Host("mini"); viaPeerInvite && (h.Pin == "" || h.URL != "https://"+testHost) {
		t.Fatalf("not kept with its remote address: %+v", h)
	}
	// Its peer port isn't open (never asked for), so nothing else listens
	if devs := rm.Auth.Devices(); len(devs) != 1 || !devs[0].Peer {
		t.Fatalf("devices: %+v", devs)
	}
}

// The peer port serves paired consoles and the phone App (both pin its certificate): no credential → 401, a phone's
// pairing code pairs a device that is then served, local-only routes stay local, and a console pinning another
// certificate can't even connect.
func TestPeerPortDevices(t *testing.T) {
	console, _, hostSrv := hostPair(t)
	h, _ := console.Peers.Host("mini")
	if h.Pin == "" || len(h.Addrs) < 2 {
		t.Fatalf("not pinned: %+v", h)
	}
	insecure := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	base := "https://" + h.Addrs[1]
	get := func(cookie string) int {
		req, _ := http.NewRequest("GET", base+"/api/sessions", nil)
		if cookie != "" {
			req.Header.Set("Cookie", "gerdr_dev="+cookie)
		}
		resp, err := insecure.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if c := get(""); c != 401 {
		t.Fatalf("no credential: %d", c)
	}
	if c := get(h.Token); c != 200 {
		t.Fatalf("the console's credential: %d", c)
	}
	// The phone App pairs here with a phone's code (docs/dev/MULTIHOST.md "Phones without a domain"), under a name
	// of its own (Host isn't checked on this port), and its device is served
	code, _ := hostSrv.Remote.Auth.MintCode()
	req, _ := http.NewRequest("POST", base+"/api/remote/pair", strings.NewReader(`{"code":"`+code+`"}`))
	req.Host = "abc.gerdr.invalid"
	req.Header.Set("X-Gerdr", "1")
	resp, err := insecure.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	var phone string
	for _, c := range resp.Cookies() {
		if c.Name == "gerdr_dev" {
			phone = c.Value
		}
	}
	if resp.StatusCode != 200 || phone == "" {
		t.Fatalf("phone code on the peer port: %d %v", resp.StatusCode, resp.Cookies())
	}
	if c := get(phone); c != 200 {
		t.Fatalf("the phone's device on the peer port: %d", c)
	}
	// The App key (Face ID / fingerprint) works there too, bound to the name the App opened: without it a pinned
	// phone would stay a temporary device and drop out after 30 minutes
	req, _ = http.NewRequest("POST", base+"/api/remote/appkey/challenge", strings.NewReader(`{}`))
	req.Host = "abc.gerdr.invalid"
	req.Header.Set("X-Gerdr", "1")
	req.Header.Set("Cookie", "gerdr_dev="+phone)
	if resp, err = insecure.Do(req); err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode == 409 {
		t.Fatalf("App key refused on the peer port: %s", body)
	}
	// Without remote access, the pairing code for a phone is the App's link to the peer port
	hh := hostSrv.Handler()
	w := do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var pc struct {
		URL, QR string
		AppOnly bool
	}
	if json.Unmarshal(w.Body.Bytes(), &pc); w.Code != 200 || !pc.AppOnly || !strings.Contains(pc.URL, "?") || !strings.Contains(pc.URL, "pair=") ||
		!strings.Contains(pc.URL, "host="+h.Pin[:20]+".gerdr.invalid") || !strings.HasPrefix(pc.QR, "data:image/png") {
		t.Fatalf("app pairing code: %d %s", w.Code, w.Body)
	}
	// Its candidates are the peer port's addresses
	req, _ = http.NewRequest("GET", base+"/api/remote/lan", nil)
	req.Header.Set("Cookie", "gerdr_dev="+phone)
	if resp, err = insecure.Do(req); err != nil {
		t.Fatal(err)
	}
	var lan struct {
		Origins []string
		Pinned  bool
	}
	_ = json.NewDecoder(resp.Body).Decode(&lan)
	resp.Body.Close()
	if !lan.Pinned || len(lan.Origins) == 0 || !strings.HasPrefix(lan.Origins[0], "https://127.0.0.1:") {
		t.Fatalf("candidates on the peer port: %+v", lan)
	}
	// Local-only things stay local even for the console
	req, _ = http.NewRequest("POST", base+"/api/remote/pair-code", strings.NewReader(`{"peer":true}`))
	req.Header.Set("X-Gerdr", "1")
	req.Header.Set("Cookie", "gerdr_dev="+h.Token)
	if resp, err = insecure.Do(req); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Fatalf("pair-code from the console: %d", resp.StatusCode)
	}

	// Another certificate at the same address: the pinned dial refuses it
	pm, _ := peer.Open(t.TempDir())
	inv := "gerdr://" + h.Addrs[1] + "/?peer=ABCDEFGH&fp=" + strings.Repeat("a", 52)
	if _, err := pm.Add(context.Background(), inv, "", "x"); err == nil || !strings.Contains(err.Error(), "certificate") {
		t.Fatalf("wrong pin accepted: %v", err)
	}
}

// "Nearby computers": the host answers discovery only while a typeable code is live, and the console pairs with the
// code typed by hand, proving it rather than sending it.
func TestHostNearby(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	rm, err := remote.Open(t.TempDir(), config.Remote{DeviceTTL: 24 * time.Hour, PeerPort: port, PeerAddrs: []string{fmt.Sprintf("127.0.0.1:%d", port)}},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rm.Close)
	hostSrv := &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t), Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	hh := hostSrv.Handler()
	rm.Start(RemoteHandler(hh))
	if err := rm.EnsurePeerPort(); err != nil {
		t.Fatal(err)
	}
	ask := func() (remote.Nearby, bool) {
		c, err := net.Dial("udp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		_, _ = c.Write([]byte(remote.DiscoverHello))
		_ = c.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
		buf := make([]byte, 1024)
		n, err := c.Read(buf)
		if err != nil {
			return remote.Nearby{}, false
		}
		var nb remote.Nearby
		_ = json.Unmarshal(buf[:n], &nb)
		return nb, true
	}
	if _, ok := ask(); ok {
		t.Fatal("answered discovery with no live code")
	}
	w := do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"peer":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var inv struct{ Code string }
	if json.Unmarshal(w.Body.Bytes(), &inv); w.Code != 200 || inv.Code == "" {
		t.Fatalf("peer code: %d %s", w.Code, w.Body)
	}
	nb, ok := ask()
	if !ok || nb.Gerdr != 1 || len(nb.FP) < 32 || nb.Port != port {
		t.Fatalf("discovery: %v %+v", ok, nb)
	}

	pm, _ := peer.Open(t.TempDir())
	near := peer.Nearby{Name: nb.Name, FP: nb.FP, Addr: fmt.Sprintf("127.0.0.1:%d", port)}
	if _, err := pm.AddNearby(context.Background(), near, "WRONGCDE", "mini"); err == nil {
		t.Fatal("wrong code accepted")
	}
	info, err := pm.AddNearby(context.Background(), near, strings.ToLower(inv.Code[:4])+"-"+inv.Code[4:], "mini")
	if err != nil || !info.Online {
		t.Fatalf("pair nearby: %v %+v", err, info)
	}
	// Used up: no more answers
	if _, ok := ask(); ok {
		t.Fatal("still answering after pairing")
	}

	// A dialog closed: its code is dropped and discovery stops answering at once
	w = do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"peer":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	json.Unmarshal(w.Body.Bytes(), &inv)
	if _, ok := ask(); !ok {
		t.Fatal("not answering with a live code")
	}
	do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"replace":"`+inv.Code+`","drop":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	if _, ok := ask(); ok {
		t.Fatal("still answering after the dialog dropped its code")
	}

	// By a typed address (discovery didn't get through): the certificate is read off the address, the code proved
	// bound to it; the port defaults to the peer port's
	w = do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"peer":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	json.Unmarshal(w.Body.Bytes(), &inv)
	pm2, _ := peer.Open(t.TempDir())
	if _, err := pm2.AddByAddress(context.Background(), "127.0.0.1", inv.Code, "mini", port); err != nil {
		t.Fatalf("pair by address: %v", err)
	}
	if _, err := pm2.AddByAddress(context.Background(), "127.0.0.1", "WRNGCDE2", "mini", port); err == nil {
		t.Fatal("wrong code accepted by address")
	}
}

// Through a dialhome relay, no domain: the host registers a name nothing resolves, the relay routes the console's
// connection by the name in its TLS handshake, and the console pins the peer port's certificate.
func TestHostThroughPeerRelay(t *testing.T) {
	// The relay, its control plane on a self-signed certificate the host trusts in this test
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{"relay.test"}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, IsCA: true,
		BasicConstraintsValid: true, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, _ := x509.CreateCertificate(rand.Reader, tpl, tpl, &k.PublicKey, k)
	leaf, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	rl := &relay.Relay{Domain: "relay.test", TLS: &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: k}}},
		Store: relay.Store{Dir: t.TempDir()}, Log: t.Logf}
	rln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rln.Close() })
	go rl.Serve(rln)
	relayAddr := rln.Addr().String()
	invite, err := rl.Store.NewInvite("mini.h.test")
	if err != nil {
		t.Fatal(err)
	}

	l, _ := net.Listen("tcp", "127.0.0.1:0")
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	rm, err := remote.Open(t.TempDir(), config.Remote{DeviceTTL: 24 * time.Hour, PeerPort: port, PeerRelayAddr: relayAddr,
		PeerAddrs: []string{fmt.Sprintf("127.0.0.1:%d", port)}},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rm.Close)
	rm.RelayTLS = &tls.Config{RootCAs: pool}
	rm.RelayDial = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, relayAddr)
	}
	hostSrv := &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t), Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	hh := hostSrv.Handler()
	rm.Start(RemoteHandler(hh))
	w := do(hh, "POST", "/api/remote/peer-relay", strings.NewReader(`{"relayURL":"https://relay.test","host":"mini.h.test","invite":"`+invite+`","addr":"`+relayAddr+`"}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	if w.Code != 200 {
		t.Fatalf("peer relay: %d %s", w.Code, w.Body)
	}
	for i := 0; i < 50 && !strings.Contains(rm.PeerRelay().State, "连上") && !strings.Contains(rm.PeerRelay().State, "onnected"); i++ {
		time.Sleep(100 * time.Millisecond)
	}

	w = do(hh, "POST", "/api/remote/pair-code", strings.NewReader(`{"peer":true}`), hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var inv struct{ URL, Relay string }
	if json.Unmarshal(w.Body.Bytes(), &inv); w.Code != 200 || inv.Relay != relayAddr || !strings.Contains(inv.URL, "&sni=mini.h.test") {
		t.Fatalf("invite: %d %s", w.Code, w.Body)
	}
	// Away from home: none of its own addresses answer, only the relay entry is left
	u, _ := url.Parse(inv.URL)
	q := u.Query()
	q.Del("also")
	away := "gerdr://127.0.0.1:1/?" + q.Encode()

	pm, _ := peer.Open(t.TempDir())
	console := &Server{Token: "console-token-console-token-console", Hub: reportHub(t), Peers: pm, Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	ch := console.Handler()
	w = do(ch, "POST", "/api/hosts", strings.NewReader(`{"invite":`+mustJSON(away)+`,"name":"mini"}`), hdr("Authorization", "Bearer "+console.Token), csrf)
	if w.Code != 200 {
		t.Fatalf("add host through the relay: %d %s", w.Code, w.Body)
	}
	w = do(ch, "GET", "/api/sessions", nil, hdr("Authorization", "Bearer "+console.Token))
	if !strings.Contains(w.Body.String(), `"mini:w1"`) {
		t.Fatalf("host sessions through the relay: %s", w.Body)
	}
	if h, _ := pm.Host("mini"); len(h.Addrs) != 2 || h.Addrs[1] != "mini.h.test@"+relayAddr {
		t.Fatalf("relay entry not kept: %+v", h.Addrs)
	}
	if i := pm.Infos()[0]; !i.Relay {
		t.Fatalf("not shown as through the relay: %+v", i)
	}

	// Back on the same network: the console asks the host where it is now (its address from pairing was dead),
	// finds a direct one that answers and drops the relayed connections, like the Android App
	pm.Recheck(context.Background())
	h, _ := pm.Host("mini")
	if h.Addrs[0] != fmt.Sprintf("127.0.0.1:%d", port) || h.Addrs[len(h.Addrs)-1] != "mini.h.test@"+relayAddr {
		t.Fatalf("addresses not refreshed: %+v", h.Addrs)
	}
	w = do(ch, "GET", "/api/sessions", nil, hdr("Authorization", "Bearer "+console.Token))
	if !strings.Contains(w.Body.String(), `"mini:w1"`) {
		t.Fatalf("after moving back: %s", w.Body)
	}
	if i := pm.Infos()[0]; !i.Direct || i.Relay {
		t.Fatalf("not direct again: %+v", i)
	}
}
