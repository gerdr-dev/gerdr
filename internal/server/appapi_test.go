package server

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/hub"
	"github.com/gerdr-dev/gerdr/internal/remote"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// 带一把（假的）passkey 的远程服务端：device flow 在一把都没有时直接拒。
func remoteServerWithPasskey(t *testing.T, edit ...func(*config.Remote)) (*Server, http.Handler, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	rd := config.RemoteDir(dir)
	_ = os.MkdirAll(rd, 0o700)
	if err := os.WriteFile(filepath.Join(rd, "passkeys.json"), []byte(`{"v":2,"handle":"aGFuZGxl","keys":[{"id":"k1","label":"test"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := config.Remote{RelayURL: "https://relay.example.com", Host: testHost, DeviceTTL: 24 * time.Hour, ReauthAfter: 24 * time.Hour,
		AndroidCerts: []string{config.OfficialAndroidCert}}
	for _, f := range edit {
		f(&cfg)
	}
	rm, err := remote.Open(dir, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	if rm.Passkeys.Count() != 1 {
		t.Fatalf("假 passkey 没读进来：%d", rm.Passkeys.Count())
	}
	s := &Server{Token: "local-token-local-token-local-token", Remote: rm}
	h := s.Handler()
	return s, h, RemoteHandler(h)
}

func TestAssetLinks(t *testing.T) {
	_, _, rh := remoteServerWithPasskey(t)
	w := do(rh, "GET", "/.well-known/assetlinks.json", nil)
	if w.Code != 200 {
		t.Fatalf("没认证也该拿得到 assetlinks：%d %s", w.Code, w.Body)
	}
	var out []struct {
		Relation []string
		Target   struct {
			Namespace   string
			PackageName string   `json:"package_name"`
			Certs       []string `json:"sha256_cert_fingerprints"`
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || len(out) != 1 {
		t.Fatalf("格式不对：%v %s", err, w.Body)
	}
	tg := out[0].Target
	if tg.PackageName != config.AndroidPackage || len(tg.Certs) != 1 || tg.Certs[0] != config.OfficialAndroidCert ||
		out[0].Relation[0] != "delegate_permission/common.get_login_creds" {
		t.Fatalf("内容不对：%s", w.Body)
	}
}

func TestAndroidOrigin(t *testing.T) {
	got := auth.AndroidOrigins(config.OfficialAndroidCert)
	const pre = "android:apk-key-hash:"
	if len(got) != 4 || got[0] != pre+strings.NewReplacer("+", "-", "/", "_").Replace(strings.TrimRight(got[2][len(pre):], "=")) {
		t.Fatalf("origins wrong: %q", got)
	}
	if !strings.HasPrefix(got[0], pre) || len(got[0]) != len(pre)+43 {
		t.Fatalf("base64url origin wrong: %q", got[0])
	}
	if auth.AndroidOrigins("zz:zz") != nil {
		t.Fatal("unparsable fingerprint should give nil")
	}
}

// device flow：App 发起（不认证）→ 远程批准要先过 passkey（stepup）→ 本机口凭令牌能批 → App 领走凭据、拿它进得去。
func TestCLIFlow(t *testing.T) {
	s, lh, rh := remoteServerWithPasskey(t)
	ua := hdr("User-Agent", "Mozilla/5.0 (Linux; Android 15) Chrome/130 GerdrApp/0.1.0")
	w := do(rh, "POST", "/api/remote/cli/start", body("{}")(), csrf, ua)
	var st struct{ ID, Poll, Code, URL string }
	_ = json.Unmarshal(w.Body.Bytes(), &st)
	if w.Code != 200 || st.Code == "" || st.URL != "https://"+testHost+"/?cli" {
		t.Fatalf("发起：%d %s", w.Code, w.Body)
	}
	if w := do(rh, "POST", "/api/remote/cli/start", body("{}")()); w.Code != 403 {
		t.Fatalf("没带 X-Gerdr 的发起该 403，得到 %d", w.Code)
	}
	poll := func() map[string]any {
		w := do(rh, "POST", "/api/remote/cli/poll", body(`{"id":"`+st.ID+`","poll":"`+st.Poll+`"}`)(), csrf)
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	if m := poll(); m["state"] != "pending" {
		t.Fatalf("还没批该 pending：%v", m)
	}
	if w := do(rh, "POST", "/api/remote/cli/approve", body(`{"code":"`+st.Code+`"}`)(), csrf); w.Code != 401 {
		t.Fatalf("没认证不能批，得到 %d", w.Code)
	}

	// A remote device with no recent passkey (nor a fresh pairing code): step-up
	_, tok := s.Remote.Auth.NewDevice("iPhone · Safari", "", "")
	c := cookie(&http.Cookie{Name: auth.CookieName, Value: tok})
	if w := do(rh, "POST", "/api/remote/cli/peek", body(`{"code":"`+st.Code+`"}`)(), c, csrf); w.Code != 200 || !strings.Contains(w.Body.String(), "Android · App") {
		t.Fatalf("peek 该看到发起方：%d %s", w.Code, w.Body)
	}
	if w := do(rh, "POST", "/api/remote/cli/approve", body(`{"code":"`+st.Code+`"}`)(), c, csrf); w.Code != 403 || !strings.Contains(w.Body.String(), "stepup") {
		t.Fatalf("远程批准没过 passkey 该 stepup，得到 %d %s", w.Code, w.Body)
	}

	// 本机口（令牌）能直接批
	r := httptest.NewRequest("POST", "http://127.0.0.1:7870/api/remote/cli/approve", strings.NewReader(`{"code":"`+st.Code+`"}`))
	r.Header.Set("Authorization", "Bearer "+s.Token)
	r.Header.Set("X-Gerdr", "1")
	lw := httptest.NewRecorder()
	lh.ServeHTTP(lw, r)
	if lw.Code != 200 {
		t.Fatalf("本机批准：%d %s", lw.Code, lw.Body)
	}
	m := poll()
	tokNew, _ := m["token"].(string)
	if m["state"] != "approved" || tokNew == "" {
		t.Fatalf("批了该领到凭据：%v", m)
	}
	if m := poll(); m["state"] != nil {
		t.Fatalf("领过一次就该没了：%v", m)
	}
	if w := do(rh, "GET", "/api/remote/whoami", nil, cookie(&http.Cookie{Name: auth.CookieName, Value: tokNew})); !strings.Contains(w.Body.String(), `"authed":true`) {
		t.Fatalf("新凭据该进得去：%s", w.Body)
	}

	// 带着不认的 cookie 发起 = 401（App 据此退成新设备）
	if w := do(rh, "POST", "/api/remote/cli/start", body("{}")(), csrf, cookie(&http.Cookie{Name: auth.CookieName, Value: "nope"})); w.Code != 401 {
		t.Fatalf("不认的 cookie 发起该 401，得到 %d", w.Code)
	}
}

func TestCLINoPasskey(t *testing.T) {
	_, _, rh := remoteServer(t)
	if w := do(rh, "POST", "/api/remote/cli/start", body("{}")(), csrf); w.Code != 409 || !strings.Contains(w.Body.String(), "nopasskey") {
		t.Fatalf("一把 passkey 都没有该 409 nopasskey，得到 %d %s", w.Code, w.Body)
	}
}

// 提示的口径：变成「等你」、在跑 → 空闲。第一拍（不带 since）只对底。
func TestAppNotices(t *testing.T) {
	s := &Server{}
	w := &s.appWatch
	w.last = map[string]watchState{}
	w.bell = make(chan struct{})
	w.once.Do(func() {}) // 不起订阅那条循环：这里直接喂摘要
	sum := func(st string) hub.Summary {
		return hub.Summary{Record: hub.Record{ID: "s1", Agent: "claude", Cwd: "/x/proj"}, Status: st}
	}
	w.last["s1"] = watchState{status: hub.StIdle}
	s.onSession(sum(hub.StRunning))
	s.onSession(sum(hub.StWaiting))
	s.onSession(sum(hub.StRunning))
	s.onSession(sum(hub.StRunning)) // 状态没变：不算
	s.onSession(sum(hub.StIdle))
	// Answered, so the first notice is gone (seq 1 made, 2 taken back); the turn's end is the third
	if len(w.notices) != 1 || w.notices[0].Status != "done" || w.notices[0].Title != "proj" {
		t.Fatalf("提示不对：%+v", w.notices)
	}
	if w.ver != 4 {
		t.Fatalf("一览版本该是 4（四次真变化），得到 %d", w.ver)
	}

	get := func(q string) map[string]any {
		r := httptest.NewRequest("GET", "/api/app/notices"+q, nil)
		rw := httptest.NewRecorder()
		s.appNotices(rw, r)
		var m map[string]any
		_ = json.Unmarshal(rw.Body.Bytes(), &m)
		return m
	}
	if m := get(""); m["seq"] != float64(3) || len(m["notices"].([]any)) != 0 || fmt.Sprint(m["open"]) != "[s1]" {
		t.Fatalf("第一拍只对底：%v", m)
	}
	if m := get("?since=1&wait=0"); len(m["notices"].([]any)) != 1 {
		t.Fatalf("since=1 该拿到后一条：%v", m)
	}
	// 挂着等：来了新提示当场回
	done := make(chan map[string]any)
	go func() { done <- get("?since=3&wait=5") }()
	time.Sleep(50 * time.Millisecond)
	s.onSession(sum(hub.StWaiting))
	select {
	case m := <-done:
		if m["seq"] != float64(4) || len(m["notices"].([]any)) != 1 {
			t.Fatalf("醒来该拿到新的那条：%v", m)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("新提示来了长轮询没醒")
	}
}

// Settings → Notifications → "Session finished" off: a turn ending sends the phones nothing, waiting / errors still do.
func TestAppNoticesDoneOff(t *testing.T) {
	s := &Server{Config: config.NewStore(filepath.Join(t.TempDir(), "config.json"), `{"notifyDone":false}`)}
	w := &s.appWatch
	w.last = map[string]watchState{"s1": {status: hub.StIdle}}
	w.bell = make(chan struct{})
	w.once.Do(func() {})
	sum := func(st string) hub.Summary {
		return hub.Summary{Record: hub.Record{ID: "s1", Agent: "claude", Cwd: "/x/proj"}, Status: st}
	}
	var got []string
	for _, st := range []string{hub.StRunning, hub.StIdle, hub.StRunning, hub.StWaiting, hub.StRunning, hub.StError} {
		s.onSession(sum(st))
		for _, n := range w.notices {
			got = append(got, n.Status)
		}
	}
	if fmt.Sprint(got) != "[waiting error]" {
		t.Fatalf("got %v", got)
	}
}

// A notice leaves the phone once it is dealt with anywhere: the conversation read or carried on, the panel's item
// answered. What nobody has looked at stays, over a restart too.
func TestAppNoticesTakenBack(t *testing.T) {
	dir := t.TempDir()
	start := func(ids ...string) *Server {
		s := &Server{Dir: dir, Hub: reportHub(t), Unread: config.NewStore(filepath.Join(dir, "unread.json"), "{}")}
		w := &s.appWatch
		w.last = map[string]watchState{}
		for _, id := range ids {
			w.last[id] = watchState{status: hub.StIdle}
		}
		w.bell = make(chan struct{})
		w.path = filepath.Join(dir, "app-notices.json")
		w.once.Do(w.load)
		return s
	}
	s := start("a", "b", "c")
	state := func(id, st string) {
		s.onSession(hub.Summary{Record: hub.Record{ID: id, Cwd: "/x/" + id}, Status: st})
	}
	open := func(want string) {
		t.Helper()
		rw := httptest.NewRecorder()
		s.appNotices(rw, httptest.NewRequest("GET", "/api/app/notices", nil))
		var m struct{ Open []string }
		_ = json.Unmarshal(rw.Body.Bytes(), &m)
		if got := strings.Join(m.Open, " "); got != want {
			t.Fatalf("open %q, want %q", got, want)
		}
	}
	for _, id := range []string{"a", "b", "c"} {
		state(id, hub.StRunning)
		state(id, hub.StIdle)
	}
	open("a b c")

	// Read on another device: never marked unread, as it was in front of someone there
	seq := s.appWatch.seq
	s.postUnread(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/unread", strings.NewReader(`{"id":"a","unread":false}`)))
	open("b c")
	if s.appWatch.seq == seq {
		t.Fatal("a phone hanging on the poll doesn't wake")
	}
	state("b", hub.StRunning) // carried on
	open("c")

	// A panel's card: the worker working on doesn't settle it, the panel taking it out does
	if err := s.SetInbox("p/x", []work.InboxItem{{ID: "t1", Title: "t1", Session: "b"}, {ID: "t2", Title: "t2"}}); err != nil {
		t.Fatal(err)
	}
	state("b", hub.StWaiting)
	state("b", hub.StRunning)
	open("c pan:p/x:t2")
	_ = s.SetInbox("p/x", []work.InboxItem{{ID: "t2", Title: "t2"}, {ID: "t3", Title: "t3", Session: "b"}})
	state("b", hub.StStarting)
	state("b", hub.StRunning)
	open("c pan:p/x:t2 b")

	seq = s.appWatch.seq
	s = start("b", "c")
	open("c pan:p/x:t2 b")
	if s.appWatch.seq < seq {
		t.Fatal("seq started over")
	}
	_ = s.SetInbox("p/x", nil)
	open("c")
	s = start() // its conversation was deleted meanwhile
	open("")
}

func TestLastAgentText(t *testing.T) {
	ev := func(kind, u string) *hub.Event { return &hub.Event{Kind: kind, Update: json.RawMessage(u)} }
	chunk := func(s string) *hub.Event {
		return ev(hub.EvUpdate, `{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"`+s+`"}}`)
	}
	evs := []*hub.Event{
		{Kind: hub.EvTurnStart}, chunk("先看看"), ev(hub.EvUpdate, `{"sessionUpdate":"tool_call"}`),
		chunk("改好了，"), chunk("测试都过了。"), {Kind: hub.EvTurnEnd},
	}
	if got := lastAgentText(evs); got != "改好了，测试都过了。" {
		t.Fatalf("得到 %q", got)
	}
}

// A notification draws no Markdown: a table used to show as "|---|---|"
func TestPlainText(t *testing.T) {
	for md, want := range map[string]string{
		"这周按渠道的营收：\n\n| 渠道 | 本周 | 环比 |\n|---|---:|:--|\n| 搜索 | 48,200 | +6% |\n| 小程序 | 31,500 | **+22%** |\n\n变化最大的是**小程序**。": "这周按渠道的营收：\n渠道 | 本周 | 环比\n搜索 | 48,200 | +6%\n小程序 | 31,500 | +22%\n变化最大的是小程序。",
		"## 改好了\n\n- `a_b.go` 改了 *一处*\n- [x] 见 [说明](docs/a.md)\n\n1. 先跑 `go test ./...`\n---\n> 都过了":                          "改好了\n· a_b.go 改了 一处\n· 见 说明\n1. 先跑 go test ./...\n都过了",
		"Run this:\n```sh\nmake test | tee log\n```\nthen look.":               "Run this:\n（代码）\nthen look.",
		"cut off in the middle\n```go\nfunc main() {":                          "cut off in the middle\n（代码）",
		"plain: 2 * 3 * 4, snake_case_name, a < b, x | y, -1, C:\\dir <br>end": "plain: 2 * 3 * 4, snake_case_name, a < b, x | y, -1, C:\\dir end",
		"  \n": "",
	} {
		if got := plainText(md); got != want {
			t.Errorf("%q\n got %q\nwant %q", md, got, want)
		}
	}
}

func TestAppNoticeCompletionPreview(t *testing.T) {
	h := reportHub(t)
	s := &Server{Hub: h}
	w := &s.appWatch
	w.last = map[string]watchState{"w1": {status: hub.StRunning}}
	w.bell = make(chan struct{})
	w.once.Do(func() {})

	finished := make(chan struct{})
	go func() {
		defer close(finished)
		s.onSession(hub.Summary{Record: hub.Record{ID: "w1"}, Status: hub.StIdle})
	}()
	defer func() { <-finished }()

	r := httptest.NewRequest("GET", "/api/app/notices?since=0&wait=5", nil)
	rw := httptest.NewRecorder()
	s.appNotices(rw, r)
	var got struct{ Notices []appNotice }
	if err := json.Unmarshal(rw.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Notices) != 1 || got.Notices[0].Status != "done" || got.Notices[0].Text != "MR opened: g/api/34" {
		t.Fatalf("first poll should receive the reply with the completion notice: %+v", got.Notices)
	}
}

// App key through the remote guard: register on a fresh device, whoami says so, challenge + a good signature renew
// it (challenge / verify are public: a device due for re-verification reaches nothing else), a bad one is refused,
// a temporary (pairing-code) device can't register.
func TestAppKeyRemote(t *testing.T) {
	s, _, rh := remoteServerWithPasskey(t, func(c *config.Remote) { c.PairTTL = 30 * time.Minute })
	_, tok := s.Remote.Auth.NewDevice("iPhone GerdrApp/1", "203.0.113.9", "") // as right after an approval
	dev := cookie(&http.Cookie{Name: auth.CookieName, Value: tok})

	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub, _ := k.PublicKey.Bytes()
	reg := `{"pub":"` + base64.StdEncoding.EncodeToString(pub) + `"}`
	if w := do(rh, "POST", "/api/remote/appkey/register", strings.NewReader(reg), dev, csrf); w.Code != 200 {
		t.Fatalf("register: %d %s", w.Code, w.Body)
	}
	if w := do(rh, "GET", "/api/remote/whoami", nil, dev); !strings.Contains(w.Body.String(), `"appKey":true`) {
		t.Fatalf("whoami should say the device has an App key: %s", w.Body)
	}

	challenge := func() (nonce, host, devID string) {
		w := do(rh, "POST", "/api/remote/appkey/challenge", strings.NewReader("{}"), dev, csrf)
		var c struct{ Nonce, Host, DeviceID string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &c) != nil || c.Nonce == "" || c.Host != testHost {
			t.Fatalf("challenge: %d %s", w.Code, w.Body)
		}
		return c.Nonce, c.Host, c.DeviceID
	}
	sign := func(key *ecdsa.PrivateKey, host, devID, nonce string) string {
		h := sha256.Sum256(auth.AppKeyPayload(host, devID, nonce))
		sig, _ := ecdsa.SignASN1(rand.Reader, key, h[:])
		return base64.StdEncoding.EncodeToString(sig)
	}
	n, h, devID := challenge()
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	bad := `{"nonce":"` + n + `","sig":"` + sign(other, h, devID, n) + `"}`
	if w := do(rh, "POST", "/api/remote/appkey/verify", strings.NewReader(bad), dev, csrf); w.Code != 403 {
		t.Fatalf("another key's signature should be refused: %d %s", w.Code, w.Body)
	}
	n, h, devID = challenge()
	good := `{"nonce":"` + n + `","sig":"` + sign(k, h, devID, n) + `"}`
	if w := do(rh, "POST", "/api/remote/appkey/verify", strings.NewReader(good), dev, csrf); w.Code != 200 {
		t.Fatalf("good signature: %d %s", w.Code, w.Body)
	}
	if w := do(rh, "POST", "/api/remote/appkey/verify", strings.NewReader(good), dev, csrf); w.Code != 403 {
		t.Fatalf("a replayed signature should be refused: %d %s", w.Code, w.Body)
	}
	if w := do(rh, "POST", "/api/remote/appkey/challenge", strings.NewReader("{}"), csrf); w.Code != 401 {
		t.Fatalf("no cookie, no challenge: %d", w.Code)
	}

	code, _ := s.Remote.Auth.MintCode()
	_, ttok, err := s.Remote.Auth.Redeem(code, "iPhone", "203.0.113.9")
	if err != nil {
		t.Fatal(err)
	}
	w := do(rh, "POST", "/api/remote/appkey/register", strings.NewReader(reg), cookie(&http.Cookie{Name: auth.CookieName, Value: ttok}), csrf)
	// Right after a pairing code: the App registers its key and the temporary device becomes permanent
	if w.Code != 200 {
		t.Fatalf("a freshly paired device should register: %d %s", w.Code, w.Body)
	}
	for _, d := range s.Remote.Auth.Devices() {
		if d.Label == "iPhone" && d.Temp {
			t.Fatal("the App key should make it permanent")
		}
	}
}

// The iOS App's "add in browser": a one-time link signs Safari in as a device of its own, then opens the settings.
func TestHandoffLink(t *testing.T) {
	s, _, rh := remoteServerWithPasskey(t)
	code, _ := s.Remote.Auth.MintCode()
	_, tok, _ := s.Remote.Auth.Redeem(code, "iPhone GerdrApp/1", "")
	app := cookie(&http.Cookie{Name: auth.CookieName, Value: tok})
	w := do(rh, "POST", "/api/remote/handoff", body("{}")(), app, csrf)
	var out struct{ URL string }
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if w.Code != 200 || !strings.HasPrefix(out.URL, "https://"+testHost+"/?handoff=") {
		t.Fatalf("mint: %d %s", w.Code, w.Body)
	}
	if w := do(rh, "POST", "/api/remote/handoff", body("{}")(), csrf); w.Code != 401 {
		t.Fatalf("without a device it must not mint, got %d", w.Code)
	}
	path := strings.TrimPrefix(out.URL, "https://"+testHost)
	w = do(rh, "GET", path, nil)
	if w.Code != 302 || w.Header().Get("Location") != "/?settings=remote" || !strings.Contains(w.Header().Get("Set-Cookie"), auth.CookieName+"=") {
		t.Fatalf("redeem: %d %v", w.Code, w.Header())
	}
	if w := do(rh, "GET", path, nil); w.Header().Get("Location") != "/?e=handoff" {
		t.Fatalf("a used link must not sign in again: %v", w.Header())
	}
	if n := len(s.Remote.Auth.Devices()); n != 2 {
		t.Fatalf("want the App and Safari, got %d devices", n)
	}
}
