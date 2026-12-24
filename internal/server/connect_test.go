package server

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zbysir/dialhome/connect"
	"github.com/zbysir/dialhome/connect/connecttest"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/peer"
	"github.com/gerdr-dev/gerdr/internal/remote"
	"github.com/gerdr-dev/gerdr/mobile/gconnect"
)

// Two computers signed in to one Gerdr Connect account: the console pairs with the host by the 8-digit code (a
// PAKE through the control plane) and then drives it through Connect alone: the host has no peer port open, no
// relay, no remote access (docs/dev/CONNECT.md).
func TestHostThroughConnect(t *testing.T) {
	env := connecttest.Start(t)
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))

	hostData := t.TempDir()
	hostID := env.Login(t, filepath.Join(config.RemoteDir(hostData), "connect"), "mini", connect.KindHost)
	rm, err := remote.Open(hostData, config.Remote{DeviceTTL: 24 * time.Hour, ReauthAfter: 24 * time.Hour}, quiet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rm.Close)
	hostSrv := &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t),
		Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	hh := hostSrv.Handler()
	rm.Start(RemoteHandler(hh))

	consoleData := t.TempDir()
	env.Login(t, filepath.Join(config.RemoteDir(consoleData), "connect"), "laptop", connect.KindHost)
	crm, err := remote.Open(consoleData, config.Remote{DeviceTTL: 24 * time.Hour}, quiet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(crm.Close)
	pm, _ := peer.Open(t.TempDir())
	console := &Server{Token: "console-token-console-token-console", Hub: reportHub(t), Peers: pm, Remote: crm,
		Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	ch := console.Handler()
	crm.Start(RemoteHandler(ch))
	auth := hdr("Authorization", "Bearer "+console.Token)

	// The console sees the host on the account.
	var st struct {
		Status remote.CloudStatus `json:"status"`
	}
	for i := 0; ; i++ {
		w := do(ch, "GET", "/api/connect", nil, auth)
		_ = json.Unmarshal(w.Body.Bytes(), &st)
		online := false
		for _, d := range st.Status.Devices {
			online = online || (d.ID == hostID.Device && d.Online)
		}
		if online {
			break
		}
		if i > 100 {
			t.Fatalf("host never showed up: %s", w.Body)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !st.Status.SignedIn || st.Status.Email != "user-1@example.com" {
		t.Fatalf("status: %+v", st.Status)
	}

	// Without a code on show the host refuses; then the person opens "Add a device" on the host.
	w := do(ch, "POST", "/api/connect/pair", strings.NewReader(`{"device":"`+hostID.Device+`","code":"123456"}`), auth, csrf)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "配对码") {
		t.Fatalf("pair without a code: %d %s", w.Code, w.Body)
	}
	w = do(hh, "POST", "/api/connect/code", nil, hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var code struct{ Code string }
	if json.Unmarshal(w.Body.Bytes(), &code); w.Code != 200 || len(code.Code) != 8 {
		t.Fatalf("code: %d %s", w.Code, w.Body)
	}
	wrong := "00000000"
	if code.Code == wrong {
		wrong = "11111111"
	}
	w = do(ch, "POST", "/api/connect/pair", strings.NewReader(`{"device":"`+hostID.Device+`","code":"`+wrong+`"}`), auth, csrf)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "配对码不对") {
		t.Fatalf("wrong code: %d %s", w.Code, w.Body)
	}
	// One try per code: the right one no longer works after a wrong one, and a new code does.
	w = do(ch, "POST", "/api/connect/pair", strings.NewReader(`{"device":"`+hostID.Device+`","code":"`+code.Code+`"}`), auth, csrf)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "没有在显示配对码") {
		t.Fatalf("a second try with one code: %d %s", w.Code, w.Body)
	}
	w = do(hh, "POST", "/api/connect/code", nil, hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	if json.Unmarshal(w.Body.Bytes(), &code); w.Code != 200 {
		t.Fatalf("a new code: %d %s", w.Code, w.Body)
	}
	w = do(ch, "POST", "/api/connect/pair", strings.NewReader(`{"device":"`+hostID.Device+`","code":"`+code.Code[:4]+" "+code.Code[4:]+`"}`), auth, csrf)
	if w.Code != 200 {
		t.Fatalf("pair: %d %s", w.Code, w.Body)
	}

	// Driving it through Connect.
	w = do(ch, "GET", "/api/sessions", nil, auth)
	if !strings.Contains(w.Body.String(), `"mini:w1"`) {
		t.Fatalf("host sessions through Connect: %s", w.Body)
	}
	if i := pm.Infos()[0]; !i.Connect || i.URL != "mini" {
		t.Fatalf("not shown as through Connect: %+v", i)
	}
	h, _ := pm.Host("mini")
	if peer.ConnectDevice(h) != hostID.Device {
		t.Fatalf("connect entry: %+v", h.Addrs)
	}
	w = do(ch, "GET", "/api/connect", nil, auth)
	if !strings.Contains(w.Body.String(), `"paired":{"`+hostID.Device+`":"mini"}`) {
		t.Fatalf("paired map: %s", w.Body)
	}

	// The host lists the console as a peer device, like any other pairing.
	w = do(hh, "GET", "/api/remote/devices", nil, hdr("Authorization", "Bearer "+hostSrv.Token))
	if !strings.Contains(w.Body.String(), "laptop") && !strings.Contains(w.Body.String(), "Gerdr") {
		t.Fatalf("host's devices: %s", w.Body)
	}

	// Connect is local only: the console's remote side can't sign it out or mint codes.
	if !localOnlyPath("/api/connect/code") || !localOnlyPath("/api/connect") || !localOnlyPath("/api/connect/logout") {
		t.Fatal("connect routes must be local only")
	}
}

// A phone (the App's library, mobile/gconnect) on the same account: it pairs by the code like a console, but gets
// the phone pairing link (pair=, the pin, connect=), and its WebView's TLS, pinned to the peer port's certificate,
// goes through the library's local port and Connect to the computer, where the pairing code makes it a device
// (docs/dev/CONNECT.md "Phones").
func TestPhoneThroughConnect(t *testing.T) {
	env := connecttest.Start(t)
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	hostData := t.TempDir()
	hostID := env.Login(t, filepath.Join(config.RemoteDir(hostData), "connect"), "mini", connect.KindHost)
	rm, err := remote.Open(hostData, config.Remote{DeviceTTL: 24 * time.Hour, ReauthAfter: 24 * time.Hour}, quiet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rm.Close)
	hostSrv := &Server{Dir: t.TempDir(), Token: "host-token-host-token-host-token-xx", Remote: rm, Hub: reportHub(t),
		Layout: config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)}
	hh := hostSrv.Handler()
	rm.Start(RemoteHandler(hh))

	phoneDir := t.TempDir()
	env.Login(t, phoneDir, "phone", connect.KindApp)
	n := gconnect.NewNode(phoneDir, env.URL, "phone")
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(n.Stop)
	for i := 0; !strings.Contains(n.Status(), `"id":"`+hostID.Device+`","name":"mini","kind":"host","online":true`); i++ {
		if i > 100 {
			t.Fatalf("host never showed up: %s", n.Status())
		}
		time.Sleep(50 * time.Millisecond)
	}

	// The 6-digit code shown for a device on an older Gerdr
	w := do(hh, "POST", "/api/connect/code?legacy=1", nil, hdr("Authorization", "Bearer "+hostSrv.Token), csrf)
	var code struct{ Code string }
	if json.Unmarshal(w.Body.Bytes(), &code); w.Code != 200 || len(code.Code) != 6 {
		t.Fatalf("code: %d %s", w.Code, w.Body)
	}
	if _, err := n.Pair(hostID.Device, "12345", 10000); err == nil {
		t.Fatal("a 5-digit code paired")
	}
	link, err := n.Pair(hostID.Device, code.Code, 10000)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "gerdr" || u.Query().Get("pair") == "" || u.Query().Get("connect") != hostID.Device || len(u.Query().Get("fp")) != 52 {
		t.Fatalf("phone link: %s", link)
	}
	host, fp := u.Query().Get("host"), u.Query().Get("fp")

	// The WebView's side: TLS to the forwarded port, SNI = the link's host, trusting only the pinned leaf.
	if err := n.Reach(hostID.Device, 30000); err != nil {
		t.Fatal(err)
	}
	port, err := n.Forward(hostID.Device)
	if err != nil {
		t.Fatal(err)
	}
	pinned := &tls.Config{ServerName: host, InsecureSkipVerify: true, VerifyConnection: func(cs tls.ConnectionState) error {
		if remote.PeerFingerprint(cs.PeerCertificates[0].Raw) != fp {
			return errors.New("not the pinned certificate")
		}
		return nil
	}}
	hc := &http.Client{Transport: &http.Transport{TLSClientConfig: pinned, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", fmt.Sprintf("127.0.0.1:%d", port))
	}}}
	base := "https://" + host
	req, _ := http.NewRequest("POST", base+"/api/remote/pair", strings.NewReader(`{"code":"`+u.Query().Get("pair")+`"}`))
	req.Header.Set("X-Gerdr", "1")
	resp, err := hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	var dev string
	for _, c := range resp.Cookies() {
		if c.Name == "gerdr_dev" {
			dev = c.Value
		}
	}
	if resp.StatusCode != 200 || dev == "" {
		t.Fatalf("pairing through Connect: %d", resp.StatusCode)
	}
	req, _ = http.NewRequest("GET", base+"/api/sessions", nil)
	req.Header.Set("Cookie", "gerdr_dev="+dev)
	if resp, err = hc.Do(req); err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), `"w1"`) {
		t.Fatalf("sessions through Connect: %d %s", resp.StatusCode, body)
	}
	if p := n.Path(hostID.Device); p != "direct" {
		t.Fatalf("path: %q", p)
	}
	// The pairing code in the link works once
	req, _ = http.NewRequest("POST", base+"/api/remote/pair", strings.NewReader(`{"code":"`+u.Query().Get("pair")+`"}`))
	req.Header.Set("X-Gerdr", "1")
	if resp, err = hc.Do(req); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode == 200 {
		t.Fatal("the link's pairing code worked twice")
	}
}
