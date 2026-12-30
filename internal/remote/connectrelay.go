package remote

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/zbysir/dialhome/connect"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// The person's own relay for Gerdr Connect (docs/dev/CONNECT.md "A relay of one's own"): a Cloudflare TURN key or a
// TURN server they run, beside the one the Connect server hands out; the phone measures both and uses the faster. Only
// this computer has the key: a relay address opened here is a public UDP address the phone sends to like any direct one,
// so the phone needs no setting, and the key goes neither to it nor to the Connect server.

// cloudRelays is what connect/turn.json (0600, beside connect.key) holds; not in config.json, which agents read and
// every client gets. Going back to the public relay only changes Use: a Cloudflare token is shown once, so what was
// entered stays until it is deleted on its own.
type cloudRelays struct {
	Use   string                `json:"use"` // a key of Saved; "" = the public relay alone
	Saved map[string]CloudRelay `json:"saved"`
}

// CloudRelay is one of them, by its Kind.
type CloudRelay struct {
	Kind     string `json:"kind"` // "cloudflare" or "turn"
	KeyID    string `json:"keyId,omitempty"`
	Token    string `json:"token,omitempty"`
	URL      string `json:"url,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
}

// CloudRelayStatus is what the settings and the CLI see of it: never the token or the password.
type CloudRelayStatus struct {
	Kind     string `json:"kind"`
	KeyID    string `json:"keyId,omitempty"`
	URL      string `json:"url,omitempty"`
	Username string `json:"username,omitempty"`
	Error    string `json:"error,omitempty"` // why it can't be used now
}

// CloudRelayTest is what trying it found.
type CloudRelayTest struct {
	Relay string `json:"relay"` // the relay address it gave
	MS    int64  `json:"ms"`
	// Receives: a packet sent to that address from outside came back through the relay.
	Receives bool `json:"receives"`
}

// relaySTUN tells this computer its public address for the test; what the Connect server hands out has it too.
var relaySTUN = "stun.cloudflare.com:3478"

func (r CloudRelay) own() connect.OwnTURN {
	if r.Kind == "cloudflare" {
		return connect.OwnTURN{CloudflareKeyID: r.KeyID, CloudflareToken: r.Token}
	}
	return connect.OwnTURN{URL: r.URL, Username: r.Username, Password: r.Password}
}

func (s *Service) cloudRelayPath() string { return filepath.Join(s.cloudDir(), "turn.json") }

func (s *Service) loadCloudRelays() cloudRelays {
	all := cloudRelays{Saved: map[string]CloudRelay{}}
	b, err := os.ReadFile(s.cloudRelayPath())
	if err != nil {
		return all
	}
	var f struct {
		cloudRelays
		CloudRelay // the first builds kept one relay, flat
	}
	if json.Unmarshal(b, &f) != nil {
		return all
	}
	if f.Kind != "" {
		f.Use, f.Saved = f.Kind, map[string]CloudRelay{f.Kind: f.CloudRelay}
	}
	for k, r := range f.Saved {
		if r.Kind == k && r.own().Check() == nil {
			all.Saved[k] = r
		}
	}
	if _, ok := all.Saved[f.Use]; ok {
		all.Use = f.Use
	}
	return all
}

func (s *Service) saveCloudRelays(all cloudRelays) error {
	if len(all.Saved) == 0 {
		if err := os.Remove(s.cloudRelayPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	b, _ := json.MarshalIndent(all, "", "  ")
	if err := os.MkdirAll(s.cloudDir(), 0o700); err != nil {
		return err
	}
	tmp := s.cloudRelayPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.cloudRelayPath())
}

// loadCloudRelay is the one in use.
func (s *Service) loadCloudRelay() (CloudRelay, bool) {
	all := s.loadCloudRelays()
	r, ok := all.Saved[all.Use]
	return r, ok
}

// SavedCloudRelays: every one that was entered, in use or not, without its secret.
func (s *Service) SavedCloudRelays() map[string]CloudRelayStatus {
	out := map[string]CloudRelayStatus{}
	for k, r := range s.loadCloudRelays().Saved {
		out[k] = CloudRelayStatus{Kind: r.Kind, KeyID: r.KeyID, URL: r.URL, Username: r.Username}
	}
	return out
}

// ownTURN is what connect.Start gets: nil when there is none.
func (s *Service) ownTURN() *connect.OwnTURN {
	r, ok := s.loadCloudRelay()
	if !ok {
		return nil
	}
	o := r.own()
	return &o
}

func (s *Service) cloudRelayStatus(c *connect.Client) *CloudRelayStatus {
	r, ok := s.loadCloudRelay()
	if !ok {
		return nil
	}
	st := &CloudRelayStatus{Kind: r.Kind, KeyID: r.KeyID, URL: r.URL, Username: r.Username}
	if c != nil {
		st.Error = c.OwnTURNError()
	}
	return st
}

// SetCloudRelay tries the relay and keeps it when it works (force: keep it anyway). An empty token / password means
// the stored one, but only for the same key or the same server and user: never send a password to another address.
// A kind alone means the saved one of that kind.
func (s *Service) SetCloudRelay(ctx context.Context, r CloudRelay, force bool) (*CloudRelayTest, error) {
	r.KeyID, r.Token, r.URL, r.Username = strings.TrimSpace(r.KeyID), strings.TrimSpace(r.Token), strings.TrimSpace(r.URL), strings.TrimSpace(r.Username)
	switch r.Kind {
	case "cloudflare":
		r.URL, r.Username, r.Password = "", "", ""
	case "turn":
		r.KeyID, r.Token = "", ""
	default:
		return nil, fmt.Errorf(i18n.S("不认识的中转类型 %q", "unknown kind of relay %q"), r.Kind)
	}
	all := s.loadCloudRelays()
	old, ok := all.Saved[r.Kind]
	if ok && r == (CloudRelay{Kind: r.Kind}) {
		r = old
	}
	if ok && old.KeyID == r.KeyID && old.URL == r.URL && old.Username == r.Username {
		if r.Token == "" {
			r.Token = old.Token
		}
		if r.Password == "" {
			r.Password = old.Password
		}
	}
	switch {
	case r.Kind == "cloudflare" && (r.KeyID == "" || r.Token == ""):
		return nil, errors.New(i18n.S("要填 Cloudflare 的密钥 ID 和 API Token", "give both the Cloudflare key id and its API token"))
	case r.Kind == "turn" && (r.URL == "" || r.Username == "" || r.Password == ""):
		return nil, errors.New(i18n.S("要填 TURN 服务器的地址、用户名和密码", "give the TURN server's address, user name and password"))
	}
	if r.own().Check() != nil {
		return nil, errors.New(i18n.S("地址要写成 turn.example.com:3478，或者 turn: / turns: 开头", "write the address as turn.example.com:3478, or starting with turn: / turns:"))
	}
	res, err := testRelay(ctx, r)
	if err != nil && !force {
		return nil, err
	}
	all.Use, all.Saved[r.Kind] = r.Kind, r
	if err := s.saveCloudRelays(all); err != nil {
		return nil, err
	}
	s.applyCloudRelay()
	return res, nil
}

// TestCloudRelay tries the stored one.
func (s *Service) TestCloudRelay(ctx context.Context) (*CloudRelayTest, error) {
	r, ok := s.loadCloudRelay()
	if !ok {
		return nil, errors.New(i18n.S("还没设自己的中转", "no relay of your own is set"))
	}
	return testRelay(ctx, r)
}

// DropCloudRelay goes back to the Connect server's relay alone; what was entered stays.
func (s *Service) DropCloudRelay() error {
	all := s.loadCloudRelays()
	all.Use = ""
	if err := s.saveCloudRelays(all); err != nil {
		return err
	}
	s.applyCloudRelay()
	return nil
}

// ForgetCloudRelay deletes the saved one of that kind, and stops using it.
func (s *Service) ForgetCloudRelay(kind string) error {
	all := s.loadCloudRelays()
	if _, ok := all.Saved[kind]; !ok {
		return fmt.Errorf(i18n.S("没有保存过 %q", "none saved for %q"), kind)
	}
	delete(all.Saved, kind)
	if all.Use == kind {
		all.Use = ""
	}
	if err := s.saveCloudRelays(all); err != nil {
		return err
	}
	s.applyCloudRelay()
	return nil
}

// applyCloudRelay: for sessions made from now on; the ones that are up stay as they are.
func (s *Service) applyCloudRelay() {
	s.mu.Lock()
	c := s.cloud.client
	s.mu.Unlock()
	if c != nil {
		c.SetOwnTURN(s.ownTURN())
	}
}

func testRelay(ctx context.Context, r CloudRelay) (*CloudRelayTest, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	t, err := r.own().Test(ctx, relaySTUN)
	if errors.Is(err, connect.ErrCloudflareKey) {
		return nil, errors.New(i18n.S("Cloudflare 不认这个密钥。要用 TURN 密钥，不能用 SFU 应用的 App ID；也检查一下 ID 和 Token 有没有填反或漏字",
			"Cloudflare doesn't accept this key. It has to be a TURN key, not an SFU application's App ID; also check that the id and the token aren't swapped or cut short"))
	}
	if err != nil {
		return nil, fmt.Errorf(i18n.S("连不上这个中转：%v", "can't use this relay: %v"), err)
	}
	return &CloudRelayTest{Relay: t.Relay, MS: t.Took.Milliseconds(), Receives: t.Receives}, nil
}
