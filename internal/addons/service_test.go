//go:build !windows

package addons

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/events"
)

// echoService: says it is up, then sends every stdin line back as a message's data. Exits when stdin closes and
// leaves a marker, so the test can tell it was asked to stop rather than killed.
const echoService = `#!/bin/sh
echo '{"type":"status","text":"starting","links":{"panel":"http://127.0.0.1:7858","bad":"javascript:alert(1)"}}'
echo '{"type":"scopes","scopes":[{"kind":"mail","key":"a@x.com/*","title":"a"},{"key":""}]}'
echo '{"type":"status","text":"up"}'
echo 'not json, goes to the log'
echo '{"type":"event","event":{"kind":"ping","key":"k"}}'
while IFS= read -r line; do
  printf '{"type":"message","data":%s}\n' "$line"
  case "$line" in *crash*) exit 3;; esac
done
touch exited # cwd: the add-on folder
`

type recorder struct {
	mu       sync.Mutex
	msgs     []string
	statuses []ServiceStatus
}

func (r *recorder) waitMsg(t *testing.T, sub string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r.mu.Lock()
		for _, m := range r.msgs {
			if strings.Contains(m, sub) {
				r.mu.Unlock()
				return
			}
		}
		r.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	t.Fatalf("no message containing %q; got %q", sub, r.msgs)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestService(t *testing.T) {
	dir := t.TempDir()
	pdir := filepath.Join(dir, "addons", "band")
	_ = os.MkdirAll(pdir, 0o755)
	if err := os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(echoService), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{"command":"./svc.sh","events":["ci/*"]},"settings":[{"key":"token","type":"secret","default":"d0"},{"key":"open","type":"link","url":"https://x"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	m := New(dir, slog.Default())
	// A service-only add-on is listed, with nothing to build and no error
	list := m.List()
	if len(list) != 1 || list[0].ID != "band" || list[0].Error != "" || list[0].Code != "" {
		t.Fatalf("list = %+v", list)
	}

	rec := &recorder{}
	s := NewServices(m, slog.Default())
	s.Greeting = func(id string) [][]byte { return [][]byte{[]byte(`{"type":"hello","addon":"` + id + `"}`)} }
	s.OnMessage = func(id string, data json.RawMessage) {
		rec.mu.Lock()
		rec.msgs = append(rec.msgs, id+":"+string(data))
		rec.mu.Unlock()
	}
	s.OnStatus = func(id string, st ServiceStatus) {
		rec.mu.Lock()
		rec.statuses = append(rec.statuses, st)
		rec.mu.Unlock()
	}
	var evs []string
	s.OnEvent = func(id string, e json.RawMessage) {
		rec.mu.Lock()
		evs = append(evs, id+":"+string(e))
		rec.mu.Unlock()
	}
	s.Sync()
	defer s.Close()

	rec.waitMsg(t, `band:{"type":"hello","addon":"band"}`) // greeting reached stdin
	// then its settings: defaults, no link
	rec.waitMsg(t, `band:{"settings":{"token":"d0"},"type":"settings"}`)
	waitFor(t, "the service's event", func() bool {
		rec.mu.Lock()
		defer rec.mu.Unlock()
		return len(evs) == 1 && evs[0] == `band:{"kind":"ping","key":"k"}`
	})
	// A changed setting reaches the running service on the next Sync (the state file is watched)
	if err := m.SetSettings("band", "", map[string]any{"token": "t1"}); err != nil {
		t.Fatal(err)
	}
	s.Sync()
	rec.waitMsg(t, `"token":"t1"`)
	// Events go only to services whose patterns pick them
	s.SendWhere(func(p []string) bool { return len(p) == 1 && p[0] == "ci/*" }, []byte(`{"type":"event","n":"yes"}`), nil)
	rec.waitMsg(t, `"n":"yes"`)
	waitFor(t, "status text", func() bool {
		st := s.Status("band")
		// a status line without "links" keeps the last ones; a non-http address is dropped
		return st != nil && st.Text == "up" && st.State == "running" &&
			len(st.Links) == 1 && st.Links["panel"] == "http://127.0.0.1:7858" &&
			len(st.Scopes) == 1 && st.Scopes[0].Key == "a@x.com/*"
	})
	if err := s.Send("band", []byte(`{"type":"message","data":{"n":1}}`)); err != nil {
		t.Fatal(err)
	}
	rec.waitMsg(t, `"n":1`)
	s.Broadcast([]byte(`{"type":"sessions","sessions":[]}`))
	rec.waitMsg(t, `"sessions":[]`)

	// Dies → restarted after a second, the reason kept
	_ = s.Send("band", []byte(`{"type":"crash"}`))
	waitFor(t, "restart", func() bool { st := s.Status("band"); return st != nil && st.Restarts == 1 && st.State == "running" })
	if err := s.Send("band", []byte(`{"type":"message","data":"again"}`)); err != nil {
		t.Fatal(err)
	}
	rec.waitMsg(t, `"again"`)

	// Installed again (an update: same folder, same service block): the new code runs, not the old process
	pid := s.Status("band").PID
	if err := m.recordInstall("band", Installed{Store: "s", Hash: "h2"}); err != nil {
		t.Fatal(err)
	}
	s.Sync()
	waitFor(t, "restart after install", func() bool {
		st := s.Status("band")
		return st != nil && st.State == "running" && st.PID != 0 && st.PID != pid
	})
	s.Sync() // nothing changed since: left running
	if st := s.Status("band"); st.PID == pid || st.State != "running" {
		t.Fatalf("status after a second Sync = %+v", st)
	}

	// Switched off: stopped politely — stdin closed, the script exits on its own
	if err := m.SetEnabled("band", false); err != nil {
		t.Fatal(err)
	}
	s.Sync()
	if s.Status("band") != nil {
		t.Fatal("still has a service")
	}
	if _, err := os.Stat(filepath.Join(pdir, "exited")); err != nil {
		t.Fatal("service was not given the chance to exit on its own")
	}
	if err := s.Send("band", []byte(`{}`)); err == nil {
		t.Fatal("send to a removed service succeeded")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "logs", "addons", "band.log")); !strings.Contains(string(b), "start") {
		t.Fatalf("log = %q", b)
	}
}

func TestServiceBadManifest(t *testing.T) {
	dir := t.TempDir()
	pdir := filepath.Join(dir, "addons", "x")
	_ = os.MkdirAll(pdir, 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{}}`), 0o644)
	m := New(dir, slog.Default())
	if l := m.List(); len(l) != 1 || !strings.Contains(l[0].Error, "command") {
		t.Fatalf("list = %+v", l)
	}
	if len(m.services()) != 0 {
		t.Fatal("broken addon.json started a service")
	}
}

func TestServiceCommandNotFound(t *testing.T) {
	dir := t.TempDir()
	pdir := filepath.Join(dir, "addons", "x")
	_ = os.MkdirAll(pdir, 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{"command":"no-such-cmd-gerdr"}}`), 0o644)
	s := NewServices(New(dir, slog.Default()), slog.Default())
	s.Sync()
	defer s.Close()
	waitFor(t, "error", func() bool {
		st := s.Status("x")
		return st != nil && st.State == "exited" && strings.Contains(st.Error, "not found")
	})
}

// answerService answers a request at once, then echoes stdin back like echoService (so the test sees "answered").
const answerService = `#!/bin/sh
echo '{"type":"answer","session":"S","reqId":"R1","optionId":"allow"}'
while IFS= read -r line; do
  printf '{"type":"message","data":%s}\n' "$line"
done
`

// Only a service whose addon.json asks for "pending" gets the pending list and may answer; the others are told no.
func TestServicePending(t *testing.T) {
	dir := t.TempDir()
	for id, spec := range map[string]string{"asker": `"pending":true`, "plain": `"events":["x/*"]`} {
		pdir := filepath.Join(dir, "addons", id)
		_ = os.MkdirAll(pdir, 0o755)
		if err := os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(answerService), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{"command":"./svc.sh",`+spec+`}}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := New(dir, slog.Default())
	rec := &recorder{}
	var answered []string
	s := NewServices(m, slog.Default())
	s.PendingLine = func() []byte { return []byte(`{"type":"pending","pending":["first"]}`) }
	s.OnAnswer = func(id string, line json.RawMessage) error {
		rec.mu.Lock()
		answered = append(answered, id+":"+string(line))
		rec.mu.Unlock()
		return nil
	}
	s.OnMessage = func(id string, data json.RawMessage) {
		rec.mu.Lock()
		rec.msgs = append(rec.msgs, id+":"+string(data))
		rec.mu.Unlock()
	}
	s.Sync()
	defer s.Close()

	rec.waitMsg(t, `asker:{"type":"pending","pending":["first"]}`) // after its greeting
	rec.waitMsg(t, `asker:{"reqId":"R1","type":"answered"}`)       // taken: no error
	rec.waitMsg(t, `plain:{"error":"add-on \"plain\" may not answer`)
	s.SendPending([]byte(`{"type":"pending","pending":["second"]}`))
	rec.waitMsg(t, `asker:{"type":"pending","pending":["second"]}`)
	rec.mu.Lock()
	defer rec.mu.Unlock()
	if len(answered) != 1 || !strings.HasPrefix(answered[0], `asker:{"type":"answer"`) {
		t.Fatalf("answers given = %q", answered)
	}
	for _, m := range rec.msgs {
		if strings.HasPrefix(m, "plain:") && strings.Contains(m, `"pending"`) {
			t.Fatalf("plain got the pending list: %s", m)
		}
	}
}

// getService answers each get: a state for h/a!1, an error for anything else (with the request's id).
const getService = `#!/bin/sh
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  case "$line" in
    *'"key":"h/a!1"'*) echo '{"type":"state","id":"'"$id"'","key":"h/a!1","state":{"state":"opened"}}';;
    *'"type":"get"'*) echo '{"type":"error","id":"'"$id"'","reason":"no such MR","retry":false}';;
  esac
done
`

// Get asks a service of an add-on with states and returns its answer; Reporters lists it for its source only.
func TestServiceGet(t *testing.T) {
	dir := t.TempDir()
	pdir := filepath.Join(dir, "addons", "gl")
	_ = os.MkdirAll(pdir, 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(getService), 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{"command":"./svc.sh"},"states":[{"source":"gitlab","fields":{"state":"opened / merged"}}]}`), 0o644)
	s := NewServices(New(dir, slog.Default()), slog.Default())
	s.Sync()
	defer s.Close()
	waitFor(t, "running", func() bool { st := s.Status("gl"); return st != nil && st.State == "running" })
	r, err := s.Get("gl", "gitlab", "h/a!1", 5*time.Second)
	if err != nil || !strings.Contains(string(r), `"state":{"state":"opened"}`) {
		t.Fatalf("get: %s %v", r, err)
	}
	r, err = s.Get("gl", "gitlab", "h/b!2", 5*time.Second)
	if err != nil || !strings.Contains(string(r), `"type":"error"`) {
		t.Fatalf("get error: %s %v", r, err)
	}
	if _, err := s.Get("nope", "gitlab", "x", time.Second); err == nil {
		t.Fatal("get from no service")
	}
	if rs := s.Reporters("gitlab"); len(rs) != 1 || !rs[0].Running {
		t.Fatalf("reporters %+v", rs)
	}
	if rs := s.Reporters("jira"); len(rs) != 0 {
		t.Fatalf("reporters of another source %+v", rs)
	}
}

func TestScoped(t *testing.T) {
	sts := map[string]*ServiceStatus{"email": {Scopes: cleanScopes([]Scope{
		{Kind: "mail", Key: "a@x.com/*", Title: "a@x.com"},
		{Key: " b@y.com/* ", Title: "b@y.com"},
		{Kind: "other", Key: "c/*"},
		{Key: ""},
	})}}
	list := Scoped([]events.Source{{On: "email/mail", Addon: "email"}, {On: "slack/dm", Addon: "slack"}, {On: "gitlab/mr.note"}},
		func(id string) *ServiceStatus { return sts[id] })
	if got := list[0].Scopes; len(got) != 2 || got[0].Key != "a@x.com/*" || got[1].Key != "b@y.com/*" || got[1].Title != "b@y.com" {
		t.Fatalf("email scopes: %+v", got)
	}
	if list[1].Scopes != nil || list[2].Scopes != nil {
		t.Fatalf("others got scopes: %+v", list)
	}
}

// receiptService answers every event it gets: delivered, or (an event whose text says "fail") an error.
const receiptService = `#!/bin/sh
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  [ -z "$id" ] && continue
  case "$line" in
    *fail*) printf '{"type":"handled","event":"%s","error":"refused"}\n' "$id";;
    *) printf '{"type":"handled","event":"%s","data":{"ts":"1.2"}}\n' "$id";;
  esac
done
`

// A "receipts" service is named before an event reaches it, and its answers come back by event id: the sender of
// an event can wait to know it went out (events/receipts.go).
func TestServiceReceipts(t *testing.T) {
	dir := t.TempDir()
	for id, spec := range map[string]string{
		"mailer": `{"service":{"command":"./svc.sh","events":["*/mail.send"],"receipts":true}}`,
		"quiet":  `{"service":{"command":"./svc.sh","events":["*/mail.send"]}}`, // answers too, but never said it would
	} {
		pdir := filepath.Join(dir, "addons", id)
		_ = os.MkdirAll(pdir, 0o755)
		_ = os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(receiptService), 0o755)
		_ = os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(spec), 0o644)
	}
	m := New(dir, slog.Default())
	if p, err := CheckDir(filepath.Join(dir, "addons", "mailer")); err != nil || len(p) != 0 {
		t.Fatalf("receipts should be a known field: %+v", p)
	}
	s := NewServices(m, slog.Default())
	var mu sync.Mutex
	got := map[string]string{}
	s.OnHandled = func(id, event, errText string, data json.RawMessage) {
		mu.Lock()
		got[event] = id + "|" + errText + "|" + string(data)
		mu.Unlock()
	}
	s.Sync()
	defer s.Close()
	waitFor(t, "both running", func() bool {
		a, b := s.Status("mailer"), s.Status("quiet")
		return a != nil && a.State == "running" && b != nil && b.State == "running"
	})
	send := func(id, text string) []string {
		var named []string
		line, _ := json.Marshal(map[string]any{"type": "event", "event": map[string]any{"id": id, "kind": "mail.send", "text": text}})
		s.SendWhere(func(p []string) bool { return p[0] == "*/mail.send" }, line, func(r []string) { named = r })
		return named
	}
	if n := send("e1", "hi"); len(n) != 1 || n[0] != "mailer" {
		t.Fatalf("receipt services named before sending: %v", n)
	}
	send("e2", "please fail")
	waitFor(t, "both answers", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) == 2
	})
	time.Sleep(100 * time.Millisecond) // the quiet one's answers, ignored
	mu.Lock()
	defer mu.Unlock()
	if got["e1"] != `mailer||{"ts":"1.2"}` || got["e2"] != "mailer|refused|" || len(got) != 2 {
		t.Fatalf("answers: %v", got)
	}
}

// demandService echoes stdin, exits well on "quit" and badly on "crash".
const demandService = `#!/bin/sh
while IFS= read -r line; do
  printf '{"type":"message","data":%s}\n' "$line"
  case "$line" in *quit*) exit 0;; *crash*) echo boom >&2; exit 3;; esac
done
`

// An "onDemand" service runs from a message to its own exit: not started with Gerdr, not restarted.
func TestServiceOnDemand(t *testing.T) {
	dir := t.TempDir()
	pdir := filepath.Join(dir, "addons", "asr")
	_ = os.MkdirAll(pdir, 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(demandService), 0o755)
	_ = os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(`{"service":{"command":"./svc.sh","onDemand":true},"settings":[{"key":"k","type":"string","default":"d0"}]}`), 0o644)
	m := New(dir, slog.Default())
	rec := &recorder{}
	s := NewServices(m, slog.Default())
	s.OnMessage = func(id string, data json.RawMessage) {
		rec.mu.Lock()
		rec.msgs = append(rec.msgs, string(data))
		rec.mu.Unlock()
	}
	runs := 0
	s.OnStatus = func(id string, st ServiceStatus) {
		rec.mu.Lock()
		if st.State == "running" {
			runs++
		}
		rec.mu.Unlock()
	}
	ran := func() int {
		rec.mu.Lock()
		defer rec.mu.Unlock()
		return runs
	}
	send := func(line string) {
		t.Helper()
		if err := s.Send("asr", []byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	idle := func() bool { return s.Status("asr").State == "idle" }
	s.Sync()
	defer s.Close()

	// Neither starting Gerdr, a line for everyone nor a changed setting starts it
	s.Broadcast([]byte(`{"n":"all"}`))
	if err := m.SetSettings("asr", "", map[string]any{"k": "v1"}); err != nil {
		t.Fatal(err)
	}
	s.Sync()
	time.Sleep(100 * time.Millisecond)
	if ran() != 0 || !idle() {
		t.Fatalf("started without a message: runs %d, %+v", ran(), s.Status("asr"))
	}

	// A message does, and comes after the settings as they are now
	send(`{"n":"first"}`)
	rec.waitMsg(t, `"first"`)
	rec.mu.Lock()
	if len(rec.msgs) != 2 || !strings.Contains(rec.msgs[0], `"k":"v1"`) {
		t.Errorf("got %q", rec.msgs)
	}
	rec.mu.Unlock()
	send(`{"n":"second"}`)
	rec.waitMsg(t, `"second"`)
	if ran() != 1 {
		t.Fatalf("runs = %d, want 1", ran())
	}

	// It leaves: idle, not restarted, until the next message
	send(`{"n":"quit"}`)
	waitFor(t, "idle after quitting", idle)
	time.Sleep(1200 * time.Millisecond) // longer than a kept service's first restart
	if ran() != 1 || s.Status("asr").Error != "" {
		t.Fatalf("runs = %d, %+v", ran(), s.Status("asr"))
	}
	send(`{"n":"crash"}`)
	waitFor(t, "idle after crashing, with the reason", func() bool { return idle() && strings.Contains(s.Status("asr").Error, "boom") })
	if ran() != 2 {
		t.Fatalf("runs = %d, want 2", ran())
	}
	send(`{"n":"back"}`)
	rec.waitMsg(t, `"back"`)
	if st := s.Status("asr"); st.State != "running" || st.Error != "" {
		t.Fatalf("status = %+v", st)
	}
}

// One that dies before taking anything isn't started over and over for the message it never took, and one that can't
// start says so to the sender.
func TestServiceOnDemandBroken(t *testing.T) {
	dir := t.TempDir()
	for id, cmd := range map[string]string{"dies": "false", "gone": "no-such-cmd-gerdr"} {
		_ = os.MkdirAll(filepath.Join(dir, "addons", id), 0o755)
		_ = os.WriteFile(filepath.Join(dir, "addons", id, "addon.json"), []byte(`{"service":{"command":"`+cmd+`","onDemand":true}}`), 0o644)
	}
	s := NewServices(New(dir, slog.Default()), slog.Default())
	var mu sync.Mutex
	runs := 0
	s.OnStatus = func(id string, st ServiceStatus) {
		mu.Lock()
		defer mu.Unlock()
		if st.State == "running" {
			runs++
		}
	}
	s.Sync()
	defer s.Close()
	if err := s.Send("gone", []byte(`{}`)); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Errorf("err = %v", err)
	}
	if err := s.Send("dies", []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the reason", func() bool { return s.Status("dies").Error != "" })
	time.Sleep(200 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if runs != 1 {
		t.Errorf("runs = %d, want 1", runs)
	}
}
