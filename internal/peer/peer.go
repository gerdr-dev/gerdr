// Package peer lets this Gerdr (the console) drive the sessions of other computers running Gerdr (hosts).
// Design and why: docs/dev/MULTIHOST.md.
//
// A host is reached on its remote port (relay or LAN direct) with a device cookie it issued for a peer code, exactly
// like a paired phone: nothing new is opened on the host. Its sessions show up here as "<hostID>:<id>".
package peer

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Sep joins a host id and a session id. Gerdr's ids are UUIDs and host ids are [a-z0-9-], so it can't occur in
// either, and it is URL-safe, so /api/sessions/{id}/… routes don't change.
const Sep = ":"

// Join: the id the console shows for session id on host.
func Join(host, id string) string {
	if host == "" || id == "" {
		return id
	}
	return host + Sep + id
}

// Split: "<host>:<id>" → host, id. A local id gives "", id.
func Split(id string) (host, rest string) {
	if i := strings.Index(id, Sep); i > 0 {
		return id[:i], id[i+len(Sep):]
	}
	return "", id
}

// Host is one paired computer, as stored in peers.json. Token is the device credential the host issued: whoever
// reads it can run commands on that host (docs/dev/MULTIHOST.md, "Trust and credentials").
type Host struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	URL     string `json:"url"` // https://<the host's remote name>
	Token   string `json:"token"`
	Cookie  string `json:"cookie"` // the host's device cookie name
	AddedAt int64  `json:"addedAt"`
	// Pin / Addrs: a host paired through its peer port (pin.go): its certificate's fingerprint and the addresses
	// (host:port) to try. URL is then a made-up name only the transport understands.
	Pin   string   `json:"pin,omitempty"`
	Addrs []string `json:"addrs,omitempty"`
}

// Info is what the UI gets: no token.
type Info struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	URL     string `json:"url"`
	AddedAt int64  `json:"addedAt"`
	Direct  bool   `json:"direct,omitempty"`  // paired through its peer port (URL is then its address)
	Relay   bool   `json:"relay,omitempty"`   // ... and reached through a dialhome relay right now (URL is its name there)
	Connect bool   `json:"connect,omitempty"` // ... and reached through Gerdr Connect right now (URL is its name)
	Online  bool   `json:"online"`
	Error   string `json:"error,omitempty"`
}

type Manager struct {
	dir  string // <GERDR_DIR>; peers.json lives here
	self string // this computer's name, sent when pairing
	http *http.Client
	// tr is shared by the HTTP client and the upstream websockets. Tests point its dialer and TLS roots at a local
	// server; LAN direct (not done) would dial the host's LAN address here, keeping its name for TLS.
	tr      *http.Transport
	tlsBase *tls.Config // Route's TLS config for hosts with a domain (dialTLS)
	// ConnectDial opens a byte stream to a device of this computer's Gerdr Connect account (internal/remote
	// connect.go); set when signed in. Addresses "connect:<device>" go through it (pin.go connectEntry).
	ConnectDial func(ctx context.Context, device string) (net.Conn, error)

	pairing  map[string]pinTarget   // host name → pin, while Add pairs with a pinned host
	lastGood map[string]string      // pin → the address that last answered
	pinDown  map[string]time.Time   // pin → when its addresses last all failed (pin.go)
	relayed  map[string][]*tls.Conn // host name → connections dialled the plain way (pin.go)
	// directConns: host name → a pinned host's direct connections, closed when the network changes (pin.go)
	directConns map[string][]*tls.Conn

	mu      sync.Mutex
	hosts   []Host
	state   map[string]*hostState
	reports map[string]string // host session → console-side report target (reports.go)
	onHosts []func()          // Subscribe's resync, run when a host is added or removed

	// OnChange: the list of hosts or one's online state changed (the server broadcasts "hosts").
	OnChange func()
}

type hostState struct {
	online     bool
	err        string
	sessions   []json.RawMessage // last list, already rewritten
	at         time.Time         // when sessions was fetched
	refreshing bool              // a background refresh is in flight (SessionsCached)
}

func Open(dir string) (*Manager, error) {
	name, _ := os.Hostname()
	name = strings.TrimSuffix(name, ".local")
	tr := http.DefaultTransport.(*http.Transport).Clone()
	m := &Manager{dir: dir, self: name, state: map[string]*hostState{}, tr: tr,
		pairing: map[string]pinTarget{}, lastGood: map[string]string{}, pinDown: map[string]time.Time{}, relayed: map[string][]*tls.Conn{}, directConns: map[string][]*tls.Conn{},
		// No overall timeout: a proxied video streams for as long as it plays. Each request carries its own context.
		http: &http.Client{Transport: tr}}
	tr.DialTLSContext = m.dialTLS
	b, err := os.ReadFile(m.file())
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	if len(b) > 0 {
		if err := json.Unmarshal(b, &m.hosts); err != nil {
			return nil, fmt.Errorf("peers.json: %w", err)
		}
	}
	m.loadReports()
	go m.watch()
	return m, nil
}

func (m *Manager) file() string { return filepath.Join(m.dir, "peers.json") }

func (m *Manager) saveLocked() error {
	b, err := json.MarshalIndent(m.hosts, "", "  ")
	if err != nil {
		return err
	}
	tmp := m.file() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.file())
}

func (m *Manager) Hosts() []Host {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Host(nil), m.hosts...)
}

func (m *Manager) Host(id string) (Host, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, h := range m.hosts {
		if h.ID == id {
			return h, true
		}
	}
	return Host{}, false
}

func (m *Manager) Infos() []Info {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Info, 0, len(m.hosts))
	for _, h := range m.hosts {
		i := Info{ID: h.ID, Name: h.Name, URL: h.URL, AddedAt: h.AddedAt}
		if h.Pin != "" && len(h.Addrs) > 0 && time.Since(m.pinDown[h.Pin]) >= pinDownFor {
			i.URL, i.Direct = h.Addrs[0], true
			if a := m.lastGood[h.Pin]; a != "" {
				i.URL = a
			}
			if sni, _, ok := relayEntry(i.URL); ok {
				i.URL, i.Direct, i.Relay = sni, false, true
			}
			if _, ok := connectEntry(i.URL); ok {
				i.URL, i.Direct, i.Connect = h.Name, false, true
			}
		}
		if st := m.state[h.ID]; st != nil {
			i.Online, i.Error = st.online, st.err
		}
		out = append(out, i)
	}
	return out
}

func (m *Manager) changed() {
	if m.OnChange != nil {
		m.OnChange()
	}
}

// hostsChanged: one was added or removed (not just gone on / offline)
func (m *Manager) hostsChanged() {
	m.mu.Lock()
	fs := append([]func(){}, m.onHosts...)
	m.mu.Unlock()
	for _, f := range fs {
		f()
	}
	m.changed()
}

var codeInURL = regexp.MustCompile(`[?&]peer=([A-Za-z0-9-]+)`)

// Invite is what a pasted invite says.
type Invite struct {
	Base string // https://<name>, a host with remote access; or pinnedURL(Pin)
	Code string
	// A peer port invite (gerdr://…): the certificate's fingerprint, the addresses, the computer's name.
	Pin   string
	Addrs []string
	Name  string
	// Typed: Code was typed by a person into "Nearby computers" (Discover): prove it, don't send it (auth.PeerProof)
	Typed bool
}

// ParseInvite: what the person pasted: the host's peer port invite "gerdr://<addr>/?peer=CODE&fp=…&also=…&name=…",
// or its remote address "https://name/?peer=CODE" (an older Gerdr there), or an address plus a separate code.
func ParseInvite(invite, code string) (Invite, error) {
	invite = strings.TrimSpace(invite)
	if strings.HasPrefix(invite, "gerdr://") {
		u, err := url.Parse(invite)
		if err != nil || u.Host == "" {
			return Invite{}, errors.New(i18n.S("配对串不完整：在那台电脑上点「复制」，整串贴过来", "The invite is incomplete: click Copy on that computer and paste all of it"))
		}
		q := u.Query()
		in := Invite{Code: strings.TrimSpace(q.Get("peer")), Pin: strings.ToLower(q.Get("fp")), Name: q.Get("name")}
		for _, a := range append([]string{u.Host}, q["also"]...) {
			// "-": the host has only its remote / relay / Connect address
			if a != "" && a != "-" && !strings.Contains(a, "@") && !strings.HasPrefix(a, connectPrefix) {
				in.Addrs = append(in.Addrs, a)
			}
		}
		if d := q.Get("connect"); validDevice(d) {
			in.Addrs = append(in.Addrs, connectPrefix+d) // after the direct ones, before a relay (pin.go)
		}
		if r, sni := q.Get("relay"), q.Get("sni"); r != "" && sni != "" && !strings.ContainsAny(r+sni, "@/") {
			in.Addrs = append(in.Addrs, sni+"@"+r) // last: a relay entry (pin.go relayEntry)
		}
		if r := q.Get("remote"); r != "" {
			ru, err := url.Parse(r)
			if err != nil || ru.Scheme != "https" || ru.Host == "" {
				return Invite{}, errors.New(i18n.S("配对串不完整：在那台电脑上点「复制」，整串贴过来", "The invite is incomplete: click Copy on that computer and paste all of it"))
			}
			in.Base = "https://" + ru.Host
		}
		if in.Code == "" || len(in.Pin) < 32 || (len(in.Addrs) == 0 && in.Base == "") {
			return Invite{}, errors.New(i18n.S("配对串不完整：在那台电脑上点「复制」，整串贴过来", "The invite is incomplete: click Copy on that computer and paste all of it"))
		}
		if in.Base == "" {
			in.Base = pinnedURL(in.Pin)
		}
		return in, nil
	}
	if m := codeInURL.FindStringSubmatch(invite); m != nil && code == "" {
		code = m[1]
	}
	if !strings.Contains(invite, "://") {
		invite = "https://" + invite
	}
	u, err := url.Parse(invite)
	if err != nil || u.Host == "" {
		return Invite{}, errors.New(i18n.S("地址不对", "That address doesn't look right"))
	}
	if u.Scheme != "https" {
		// The device token goes in a cookie on every request: never over plain http
		return Invite{}, errors.New(i18n.S("要 https 地址（那台电脑「远程访问」里的地址）", "Needs an https address (the one in that computer's Remote access)"))
	}
	if strings.TrimSpace(code) == "" {
		return Invite{}, errors.New(i18n.S("缺配对码：在那台电脑的「设置 → 远程访问」里点「让另一台 Gerdr 控制这台」", "Missing the pairing code: on that computer, Settings → Remote access → \"Let another Gerdr control this computer\""))
	}
	return Invite{Base: "https://" + u.Host, Code: strings.TrimSpace(code)}, nil
}

// Add pairs with a host: redeems a peer code (at its peer port, or its remote port) and stores the device token it
// gets back.
func (m *Manager) Add(ctx context.Context, invite, code, name string) (Info, error) {
	in, err := ParseInvite(invite, code)
	if err != nil {
		return Info{}, err
	}
	return m.pair(ctx, in, name)
}

// pair redeems the invite's code and stores the host.
func (m *Manager) pair(ctx context.Context, in Invite, name string) (Info, error) {
	base := in.Base
	if in.Pin != "" {
		hn := strings.TrimPrefix(base, "https://")
		m.mu.Lock()
		m.pairing[hn] = pinTarget{in.Pin, in.Addrs, !strings.HasSuffix(hn, pinSuffix)}
		m.mu.Unlock()
		defer func() {
			m.mu.Lock()
			delete(m.pairing, hn)
			m.mu.Unlock()
		}()
	}
	pr := map[string]any{"code": in.Code, "peer": true, "name": m.self}
	if in.Typed {
		nonce := rand.Text()
		pr = map[string]any{"peer": true, "name": m.self, "nonce": nonce, "proof": auth.PeerProof(auth.PeerProofKey(in.Code, in.Pin), nonce)}
	}
	body, _ := json.Marshal(pr)
	req, _ := http.NewRequestWithContext(ctx, "POST", base+"/api/remote/pair", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Gerdr", "1")
	req.Header.Set("User-Agent", "Gerdr console")
	resp, err := m.http.Do(req)
	if err != nil {
		where := base
		if in.Pin != "" {
			where = strings.Join(in.Addrs, ", ")
		}
		return Info{}, fmt.Errorf(i18n.S("连不上 %s：%v", "Can't reach %s: %v"), where, err)
	}
	defer resp.Body.Close()
	var out struct {
		Token  string `json:"token"`
		Cookie string `json:"cookie"`
		Error  string `json:"error"`
		Name   string `json:"name"` // the host's own name (newer hosts)
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out)
	if resp.StatusCode != 200 || out.Token == "" {
		if out.Error == "" {
			out.Error = resp.Status
		}
		return Info{}, fmt.Errorf(i18n.S("配对失败：%s", "Pairing failed: %s"), out.Error)
	}
	if out.Cookie == "" {
		out.Cookie = "gerdr_dev"
	}
	if strings.TrimSpace(name) == "" {
		name = in.Name
	}
	if strings.TrimSpace(name) == "" {
		name = out.Name
	}
	if strings.TrimSpace(name) == "" {
		u, _ := url.Parse(base)
		name = strings.SplitN(u.Hostname(), ".", 2)[0]
	}
	m.mu.Lock()
	// Pairing the same computer again replaces the old entry and keeps its id, so its sessions' ids ("<id>:…") and
	// the tabs showing them stay valid: same address, same certificate, or (moving to the peer port from a remote
	// address) the computer's own name. The old device stays in the host's list until removed there.
	id := ""
	for i, h := range m.hosts {
		same := h.URL == base || (in.Pin != "" && h.Pin == in.Pin) ||
			(in.Name != "" && (strings.EqualFold(h.Name, in.Name) || strings.EqualFold(strings.SplitN(strings.TrimPrefix(h.URL, "https://"), ".", 2)[0], in.Name)))
		if same {
			id = h.ID
			if strings.TrimSpace(name) == in.Name && h.Name != "" {
				name = h.Name // keep a name the person gave it
			}
			m.hosts = append(m.hosts[:i], m.hosts[i+1:]...)
			break
		}
	}
	if id == "" {
		id = m.newIDLocked(name)
	}
	h := Host{ID: id, Name: strings.TrimSpace(name), URL: base, Token: out.Token, Cookie: out.Cookie, AddedAt: time.Now().UnixMilli(), Pin: in.Pin, Addrs: in.Addrs}
	m.hosts = append(m.hosts, h)
	sort.SliceStable(m.hosts, func(i, j int) bool { return m.hosts[i].AddedAt < m.hosts[j].AddedAt })
	delete(m.state, id)
	err = m.saveLocked()
	m.mu.Unlock()
	if err != nil {
		return Info{}, err
	}
	if in.Pin != "" {
		// Moved from the relay to the peer port: the pooled relay connections would otherwise carry on
		go m.directAgain(context.Background())
	}
	m.refresh(ctx, h)
	m.hostsChanged()
	for _, i := range m.Infos() {
		if i.ID == id {
			return i, nil
		}
	}
	return Info{ID: id, Name: h.Name, URL: base}, nil
}

var notID = regexp.MustCompile(`[^a-z0-9-]+`)

func (m *Manager) newIDLocked(name string) string {
	base := strings.Trim(notID.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if base == "" {
		base = "host"
	}
	if len(base) > 24 {
		base = base[:24]
	}
	taken := func(id string) bool {
		for _, h := range m.hosts {
			if h.ID == id {
				return true
			}
		}
		return false
	}
	id := base
	for i := 2; taken(id); i++ {
		id = fmt.Sprintf("%s-%d", base, i)
	}
	return id
}

// Remove forgets a host here. The device stays in the host's own list until it is removed there.
func (m *Manager) Remove(id string) bool {
	m.mu.Lock()
	ok := false
	for i, h := range m.hosts {
		if h.ID == id {
			m.hosts = append(m.hosts[:i], m.hosts[i+1:]...)
			ok = true
			break
		}
	}
	delete(m.state, id)
	if ok {
		_ = m.saveLocked()
	}
	m.mu.Unlock()
	if ok {
		m.hostsChanged()
	}
	return ok
}

func (m *Manager) Rename(id, name string) bool {
	name = strings.TrimSpace(name)
	if name == "" {
		return false
	}
	m.mu.Lock()
	ok := false
	for i := range m.hosts {
		if m.hosts[i].ID == id {
			m.hosts[i].Name, ok = name, true
		}
	}
	if ok {
		_ = m.saveLocked()
	}
	m.mu.Unlock()
	if ok {
		m.changed()
	}
	return ok
}

// ErrNoHost: an id with a prefix of a host that isn't paired (any more).
var ErrNoHost = errors.New(i18n.S("没有这台电脑（可能已经移除了）", "No such computer (it may have been removed)"))

// Request builds a request to the host, credential and CSRF header included.
func (h Host) Request(ctx context.Context, method, path string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, h.URL+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Cookie", h.Cookie+"="+h.Token)
	req.Header.Set("X-Gerdr", "1")
	req.Header.Set("User-Agent", "Gerdr console")
	return req, nil
}

// Do sends a request to a host and returns the response (the caller closes the body).
func (m *Manager) Do(ctx context.Context, hostID, method, path string, body io.Reader, hdr http.Header) (*http.Response, error) {
	h, ok := m.Host(hostID)
	if !ok {
		return nil, ErrNoHost
	}
	req, err := h.Request(ctx, method, path, body)
	if err != nil {
		return nil, err
	}
	for _, k := range []string{"Content-Type", "Range", "If-None-Match", "If-Modified-Since", "Accept"} {
		if v := hdr.Get(k); v != "" {
			req.Header.Set(k, v)
		}
	}
	resp, err := m.http.Do(req)
	if err != nil {
		m.setState(hostID, func(st *hostState) { st.online, st.err = false, err.Error() })
		return nil, err
	}
	return resp, nil
}

func (m *Manager) setState(id string, f func(*hostState)) {
	m.mu.Lock()
	st := m.state[id]
	if st == nil {
		st = &hostState{}
		m.state[id] = st
	}
	was, wasErr := st.online, st.err
	f(st)
	now, nowErr := st.online, st.err
	m.mu.Unlock()
	if was != now || wasErr != nowErr {
		m.changed()
	}
}

// refresh fetches a host's session list and caches it rewritten. local=1: only that computer's own sessions, not
// the ones of hosts it drives itself (the star has one centre; chaining consoles isn't a thing).
func (m *Manager) refresh(ctx context.Context, h Host) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, _ := h.Request(ctx, "GET", "/api/sessions?local=1", nil)
	resp, err := m.http.Do(req)
	if err != nil {
		m.setState(h.ID, func(st *hostState) { st.online, st.err = false, err.Error() })
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		msg := resp.Status
		if resp.StatusCode == 401 {
			msg = i18n.S("那台电脑不认这份凭据了（被移除了？）：重新配对", "That computer no longer accepts this credential (removed there?): pair again")
		}
		m.setState(h.ID, func(st *hostState) { st.online, st.err = false, msg })
		return
	}
	var sessions []json.RawMessage
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<20)).Decode(&sessions); err != nil {
		m.setState(h.ID, func(st *hostState) { st.online, st.err = false, err.Error() })
		return
	}
	list := make([]json.RawMessage, 0, len(sessions))
	for _, s := range sessions {
		if r := m.RewriteSummary(h, s); r != nil {
			list = append(list, r)
		}
	}
	m.setState(h.ID, func(st *hostState) {
		st.online, st.err = true, ""
		st.sessions, st.at = list, time.Now()
	})
}

// Sessions: every host's sessions, rewritten. A list younger than maxAge is used as is; otherwise the hosts are
// asked (in parallel, a few seconds at most) and an unreachable one gives its last known list.
func (m *Manager) Sessions(ctx context.Context, maxAge time.Duration) []json.RawMessage {
	hosts := m.Hosts()
	var wg sync.WaitGroup
	for _, h := range hosts {
		m.mu.Lock()
		st := m.state[h.ID]
		fresh := st != nil && st.online && time.Since(st.at) < maxAge
		m.mu.Unlock()
		if fresh {
			continue
		}
		wg.Add(1)
		go func(h Host) { defer wg.Done(); m.refresh(ctx, h) }(h)
	}
	wg.Wait()
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []json.RawMessage
	for _, h := range hosts {
		if st := m.state[h.ID]; st != nil {
			out = append(out, st.sessions...)
		}
	}
	return out
}

// SessionsCached returns every host's last known session list immediately without blocking on network IO.
// Hosts whose list is older than maxAge (or not yet fetched) are refreshed in the background.
func (m *Manager) SessionsCached(maxAge time.Duration) []json.RawMessage {
	hosts := m.Hosts()
	var stale []Host
	var out []json.RawMessage
	m.mu.Lock()
	for _, h := range hosts {
		st := m.state[h.ID]
		if st != nil {
			out = append(out, st.sessions...)
		}
		fresh := st != nil && st.online && time.Since(st.at) < maxAge
		if !fresh && (st == nil || !st.refreshing) {
			if st == nil {
				st = &hostState{}
				m.state[h.ID] = st
			}
			st.refreshing = true
			stale = append(stale, h)
		}
	}
	m.mu.Unlock()
	for _, h := range stale {
		go func(h Host) {
			defer m.setState(h.ID, func(st *hostState) { st.refreshing = false })
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			m.refresh(ctx, h)
		}(h)
	}
	return out
}

// NoteSession: a summary the console got outside the stream (a session it just started there), into the cached list.
func (m *Manager) NoteSession(hostID string, sum json.RawMessage) { m.noteSession(hostID, sum, "") }

// noteSession keeps the cached list current from the upstream ws (so the next hello needn't ask).
func (m *Manager) noteSession(hostID string, sum json.RawMessage, removed string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := m.state[hostID]
	if st == nil {
		return
	}
	id := removed
	if sum != nil {
		var x struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(sum, &x)
		id = x.ID
	}
	for i, s := range st.sessions {
		var x struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(s, &x)
		if x.ID == id {
			if sum != nil {
				st.sessions[i] = sum
			} else {
				st.sessions = append(st.sessions[:i], st.sessions[i+1:]...)
			}
			return
		}
	}
	if sum != nil {
		st.sessions = append(st.sessions, sum)
	}
}

// Route changes how hosts are dialled: tests point it at a local TLS server; LAN direct (not done yet) would dial
// the host's LAN address while TLS still checks the host's name.
func (m *Manager) Route(dial func(ctx context.Context, network, addr string) (net.Conn, error), tlsConfig *tls.Config) {
	m.tr.DialContext = dial
	m.tr.TLSClientConfig = tlsConfig
	m.tlsBase = tlsConfig
}

// Self: this computer's name, as hosts see it (the device label on pairing, a moved conversation's notice).
func (m *Manager) Self() string { return m.self }

// Pending: the approvals and questions waiting on someone on every reachable host (their GET /api/pending), each
// with its session id as this console calls it ("<host>:<id>"), so the console's inbox can show and answer them
// (the answer goes through the usual /api/sessions/<host>:<id>/answer proxy). Asked in parallel, a few seconds at
// most; a host that doesn't answer gives nothing. local=1 keeps a host that drives other computers itself to its own.
func (m *Manager) Pending(ctx context.Context) []json.RawMessage {
	hosts := m.Hosts()
	lists := make([][]json.RawMessage, len(hosts))
	var wg sync.WaitGroup
	for i, h := range hosts {
		m.mu.Lock()
		st := m.state[h.ID]
		down := st != nil && !st.online && st.err != ""
		m.mu.Unlock()
		if down {
			continue // known unreachable: the session list's refresh brings it back
		}
		wg.Add(1)
		go func(i int, h Host) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			req, err := h.Request(ctx, "GET", "/api/pending?local=1", nil)
			if err != nil {
				return
			}
			resp, err := m.http.Do(req)
			if err != nil {
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				return
			}
			var reqs []map[string]json.RawMessage
			if json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&reqs) != nil {
				return
			}
			for _, r := range reqs {
				var sid string
				if json.Unmarshal(r["sessionId"], &sid) != nil || sid == "" {
					continue
				}
				r["sessionId"], _ = json.Marshal(Join(h.ID, sid))
				b, err := json.Marshal(r)
				if err != nil {
					continue
				}
				lists[i] = append(lists[i], RewriteURLs(h.ID, b))
			}
		}(i, h)
	}
	wg.Wait()
	var out []json.RawMessage
	for _, l := range lists {
		out = append(out, l...)
	}
	return out
}
