package remote

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/zbysir/dialhome/connect"

	"github.com/gerdr-dev/gerdr/internal/config"
)

func TestCloudRelay(t *testing.T) {
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := pc.LocalAddr().String()
	pc.Close()
	ts, err := connect.StartTURN(connect.TURNConfig{Listen: addr, PublicIP: net.ParseIP("127.0.0.1"), Secret: []byte("s"), Realm: "test"})
	if err != nil {
		t.Fatal(err)
	}
	defer ts.Close()
	defer func(a string) { relaySTUN = a }(relaySTUN)
	relaySTUN = addr
	user := fmt.Sprintf("%d:me", time.Now().Add(time.Hour).Unix())
	m := hmac.New(sha1.New, []byte("s"))
	m.Write([]byte(user))
	pass := base64.StdEncoding.EncodeToString(m.Sum(nil))

	s, err := Open(t.TempDir(), config.Remote{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	good := CloudRelay{Kind: "turn", URL: addr, Username: user, Password: pass}

	bad := good
	bad.Password = "nope"
	if _, err := s.SetCloudRelay(ctx, bad, false); err == nil || s.CloudStatus().Relay != nil {
		t.Fatalf("a relay that doesn't work was kept (%v)", err)
	}
	for _, r := range []CloudRelay{{}, {Kind: "cloudflare", KeyID: "x"}, {Kind: "turn", URL: addr}, {Kind: "turn", URL: "https://x", Username: "u", Password: "p"}} {
		if _, err := s.SetCloudRelay(ctx, r, true); err == nil {
			t.Errorf("%+v was accepted", r)
		}
	}
	res, err := s.SetCloudRelay(ctx, good, false)
	if err != nil || res.Relay == "" {
		t.Fatalf("%+v %v", res, err)
	}
	if fi, err := os.Stat(s.cloudRelayPath()); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("turn.json: %v %v", fi, err)
	}
	st, _ := json.Marshal(s.CloudStatus())
	if !strings.Contains(string(st), addr) || strings.Contains(string(st), pass) {
		t.Fatalf("status: %s", st)
	}
	// the stored password stands for an empty one, but never for another server
	same := good
	same.Password = ""
	if _, err := s.SetCloudRelay(ctx, same, false); err != nil {
		t.Fatal(err)
	}
	same.URL = "other.example:3478"
	if _, err := s.SetCloudRelay(ctx, same, true); err == nil {
		t.Fatal("the stored password went to another server")
	}
	if _, err := s.TestCloudRelay(ctx); err != nil {
		t.Fatal(err)
	}
	if o := s.ownTURN(); o == nil || o.Password != pass {
		t.Fatal("not handed to Connect")
	}
	// back to the public relay keeps it, and its kind alone brings it back
	cf := CloudRelay{Kind: "cloudflare", KeyID: "k", Token: "secret-token"}
	all := s.loadCloudRelays()
	all.Saved["cloudflare"] = cf
	if err := s.saveCloudRelays(all); err != nil {
		t.Fatal(err)
	}
	if err := s.DropCloudRelay(); err != nil || s.ownTURN() != nil || s.CloudStatus().Relay != nil || len(s.CloudStatus().SavedRelays) != 2 {
		t.Fatalf("still in use, or gone: %v", err)
	}
	if st, _ := json.Marshal(s.CloudStatus()); strings.Contains(string(st), pass) || strings.Contains(string(st), cf.Token) {
		t.Fatalf("status: %s", st)
	}
	if _, err := s.SetCloudRelay(ctx, CloudRelay{Kind: "turn"}, false); err != nil || s.ownTURN() == nil || s.ownTURN().Password != pass {
		t.Fatalf("not back: %v", err)
	}
	if err := s.ForgetCloudRelay("turn"); err != nil || s.ownTURN() != nil {
		t.Fatalf("still there: %v", err)
	}
	if left := s.SavedCloudRelays(); len(left) != 1 || left["cloudflare"].KeyID != "k" {
		t.Fatalf("deleted the wrong one: %v", left)
	}
	if err := s.ForgetCloudRelay("cloudflare"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.cloudRelayPath()); !os.IsNotExist(err) {
		t.Fatal("secrets left on disk")
	}
	// the first builds' file
	b, _ := json.Marshal(cf)
	if err := os.WriteFile(s.cloudRelayPath(), b, 0o600); err != nil {
		t.Fatal(err)
	}
	if r, ok := s.loadCloudRelay(); !ok || r != cf {
		t.Fatalf("old file: %+v", r)
	}
}
