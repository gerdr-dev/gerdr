package server

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

// Once for the whole run: a server's push loop outlives its test, so changing it back would race with the loop.
func init() { pushRetry = []time.Duration{time.Millisecond, time.Millisecond} }

var pushTestKey = bytes.Repeat([]byte{9}, auth.PushKeyLen)

const pushTestToken = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

type pushed struct{ Token, Box, Lang, Collapse string }

// open is what the phone's notification extension does.
func (p pushed) open(t *testing.T) pushNotice {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(p.Box)
	if err != nil {
		t.Fatal(err)
	}
	c, _ := aes.NewCipher(pushTestKey)
	g, _ := cipher.NewGCM(c)
	plain, err := g.Open(nil, b[:12], b[12:], nil)
	if err != nil {
		t.Fatalf("the phone can't open it: %v", err)
	}
	var n pushNotice
	if err := json.Unmarshal(plain, &n); err != nil {
		t.Fatal(err)
	}
	return n
}

// pushRelay stands in for dialhome's /connect/push; answer gives the status of the nth notice (nil: all 200).
func pushRelay(t *testing.T, answer func(n int) int) <-chan pushed {
	t.Helper()
	got := make(chan pushed, 100)
	var mu sync.Mutex
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var p pushed
		if r.URL.Path != "/connect/push" || json.NewDecoder(r.Body).Decode(&p) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		n++
		st := http.StatusOK
		if answer != nil {
			st = answer(n)
		}
		mu.Unlock()
		w.WriteHeader(st)
		_, _ = w.Write([]byte(`{"error":"no luck"}`))
		got <- p
	}))
	t.Cleanup(srv.Close)
	t.Setenv("GERDR_CONNECT_SERVER", srv.URL)
	return got
}

func nextPush(t *testing.T, got <-chan pushed) pushed {
	t.Helper()
	select {
	case p := <-got:
		return p
	case <-time.After(5 * time.Second):
		t.Fatal("no notice arrived")
		return pushed{}
	}
}

func noPush(t *testing.T, got <-chan pushed) {
	t.Helper()
	select {
	case p := <-got:
		t.Fatalf("a notice nobody should get: %+v", p.open(t))
	case <-time.After(200 * time.Millisecond):
	}
}

// pushServer: a server whose session "s1" the test moves through its states, and an iPhone paired with it.
func pushServer(t *testing.T) (s *Server, rh http.Handler, phone reqOpt, id string, state func(status, waiting string)) {
	s, _, rh = remoteServerWithPasskey(t)
	d, tok := s.Remote.Auth.NewDevice("iPhone GerdrApp/1", "203.0.113.9", "")
	w := &s.appWatch
	w.last = map[string]watchState{"s1": {status: hub.StIdle}}
	w.bell = make(chan struct{})
	w.once.Do(func() { go s.pushLoop() })
	state = func(status, waiting string) {
		s.onSession(hub.Summary{Record: hub.Record{ID: "s1", Agent: "claude", Cwd: "/x/proj", Title: "Ship the release"}, Status: status, Waiting: waiting})
	}
	return s, rh, cookie(&http.Cookie{Name: auth.CookieName, Value: tok}), d.ID, state
}

func registerPush(t *testing.T, rh http.Handler, phone reqOpt) {
	t.Helper()
	reg, _ := json.Marshal(auth.Push{Token: pushTestToken, Key: pushTestKey, Lang: "zh"})
	if w := do(rh, "POST", "/api/app/push", bytes.NewReader(reg), phone, csrf); w.Code != 200 {
		t.Fatalf("register: %d %s", w.Code, w.Body)
	}
}

func TestPushRegister(t *testing.T) {
	got := pushRelay(t, nil)
	s, rh, phone, _, _ := pushServer(t)
	on := func() bool {
		return strings.Contains(do(rh, "GET", "/api/app/push", nil, phone).Body.String(), `"on":true`)
	}
	if on() {
		t.Error("on before the phone asked")
	}
	if w := do(rh, "POST", "/api/app/push/test", nil, phone, csrf); w.Code != 404 {
		t.Errorf("a test with notifications off: %d", w.Code)
	}
	if w := do(rh, "POST", "/api/app/push", strings.NewReader(`{"token":"x","key":"AAAA"}`), phone, csrf); w.Code != 400 {
		t.Errorf("a broken registration: %d", w.Code)
	}
	if w := do(rh, "GET", "/api/app/push", nil); w.Code != 401 {
		t.Errorf("a phone that isn't paired: %d", w.Code)
	}
	registerPush(t, rh, phone)
	if !on() {
		t.Error("registered, but off")
	}
	if w := do(rh, "GET", "/api/remote/devices", nil, phone); !strings.Contains(w.Body.String(), `"push"`) || strings.Contains(w.Body.String(), pushTestToken) {
		t.Errorf("the device list: %s", w.Body)
	}

	if w := do(rh, "POST", "/api/app/push/test", nil, phone, csrf); w.Code != 200 {
		t.Fatalf("test: %d %s", w.Code, w.Body)
	}
	p := nextPush(t, got)
	if n := p.open(t); n.Status != "test" || p.Token != pushTestToken || p.Lang != "zh" {
		t.Errorf("%+v %+v", p, n)
	}

	if w := do(rh, "DELETE", "/api/app/push", nil, phone, csrf); w.Code != 200 || on() {
		t.Errorf("off: %d", w.Code)
	}
	if len(s.Remote.Auth.PushDevices()) != 0 {
		t.Error("still kept")
	}
}

func TestPushNotices(t *testing.T) {
	got := pushRelay(t, nil)
	_, rh, phone, _, state := pushServer(t)
	state(hub.StRunning, "")
	state(hub.StIdle, "") // before the phone registered: not for it
	time.Sleep(50 * time.Millisecond)
	registerPush(t, rh, phone)

	state(hub.StRunning, "")
	state(hub.StWaiting, "Deploy to production?")
	p1 := nextPush(t, got)
	if n := p1.open(t); n != (pushNotice{Status: "waiting", Session: "s1", Agent: "claude", Title: "Ship the release", Text: "Deploy to production?"}) {
		t.Errorf("%+v", n)
	}
	state(hub.StRunning, "")
	state(hub.StIdle, "")
	p2 := nextPush(t, got)
	if n := p2.open(t); n.Status != "done" {
		t.Errorf("%+v", n)
	}
	// The relay learns that both are about the same conversation, not which
	if p1.Collapse == "" || p1.Collapse != p2.Collapse || strings.Contains(p1.Collapse, "s1") || p1.Box == p2.Box {
		t.Errorf("collapse %q / %q", p1.Collapse, p2.Collapse)
	}
	noPush(t, got)
}

// A phone due to verify again is told so once and sees nothing more until it has, as its page would.
func TestPushVerifyFirst(t *testing.T) {
	got := pushRelay(t, nil)
	s, rh, phone, id, state := pushServer(t)
	registerPush(t, rh, phone)
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub, _ := k.PublicKey.Bytes()
	if err := s.Remote.Auth.SetAppKey(id, pub); err != nil { // Face ID on: such a device re-verifies every day
		t.Fatal(err)
	}
	s.Remote.Auth.RequireReverify(id)
	state(hub.StWaiting, "a secret")
	if n := nextPush(t, got).open(t); n != (pushNotice{Status: "verify"}) {
		t.Errorf("%+v", n)
	}
	for range 2 {
		state(hub.StRunning, "")
		state(hub.StWaiting, "a secret") // left waiting while looked for: one answered at once isn't sent at all
		noPush(t, got)
	}
	state(hub.StRunning, "")
	s.Remote.Auth.MarkVerified(id)
	state(hub.StWaiting, "go on?")
	if n := nextPush(t, got).open(t); n.Text != "go on?" {
		t.Errorf("%+v", n)
	}
}

// The relay is down for a moment: tried again. Apple says the App is gone: forgotten, not tried again.
func TestPushRetryAndGone(t *testing.T) {
	got := pushRelay(t, func(n int) int {
		switch n {
		case 1:
			return http.StatusBadGateway
		case 2:
			return http.StatusOK
		}
		return http.StatusGone
	})
	s, rh, phone, _, state := pushServer(t)
	registerPush(t, rh, phone)
	state(hub.StWaiting, "one")
	if a, b := nextPush(t, got).open(t), nextPush(t, got).open(t); a != b || a.Text != "one" {
		t.Errorf("%+v %+v", a, b)
	}
	state(hub.StRunning, "")
	state(hub.StWaiting, "two")
	if n := nextPush(t, got).open(t); n.Text != "two" {
		t.Errorf("%+v", n)
	}
	time.Sleep(50 * time.Millisecond)
	if len(s.Remote.Auth.PushDevices()) != 0 {
		t.Error("Apple said gone, still kept")
	}
	state(hub.StRunning, "")
	state(hub.StWaiting, "three")
	noPush(t, got)
}

// The longest notice still fits what the relay takes, whatever is in it.
func TestPushFits(t *testing.T) {
	for _, r := range []string{"a", "字", "😀", "<", "\x01", `"`} {
		b, err := sealNotice(pushTestKey, pushNotice{Status: "waiting", Session: "0193a1b2-0000-7000-8000-000000000000", Agent: "claude",
			Title: strings.Repeat(r, 5000), Text: strings.Repeat(r, 5000)})
		if err != nil || len(b) > 3700 {
			t.Errorf("%q: %d bytes, %v", r, len(b), err)
		}
	}
}
