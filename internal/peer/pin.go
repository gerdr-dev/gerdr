package peer

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base32"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"slices"
	"strings"
	"time"
)

// Hosts paired through their peer port (internal/remote/peerport.go, docs/dev/MULTIHOST.md "The peer port"): the
// invite gave their addresses and the fingerprint of their self-signed certificate. Their URL is their remote access
// address when they have one, else a made-up name under pinSuffix; either way the transport's TLS dial (dialTLS)
// recognises it and first tries each address, accepting only that certificate, then (remote address only) falls back
// to the remote address as usual: away from home, through the relay. Everything above it (requests, the proxy,
// upstream /ws) keeps using h.URL unchanged.

const pinSuffix = ".peer.gerdr.invalid" // .invalid never resolves (RFC 2606): a mistake can't reach the internet

func pinnedURL(pin string) string {
	p := pin
	if len(p) > 20 {
		p = p[:20]
	}
	return "https://" + p + pinSuffix
}

// fingerprint matches remote.PeerFingerprint (kept separate: peer mustn't import the host side).
func fingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	return strings.ToLower(strings.TrimRight(base32.StdEncoding.EncodeToString(sum[:]), "="))
}

type pinTarget struct {
	pin      string
	addrs    []string
	fallback bool // h.URL is a real remote address to fall back to
}

// pinDownFor: after the addresses all failed, how long to go straight to the fallback (each try costs seconds when
// the addresses are another network's private ones).
const pinDownFor = time.Minute

// pinnedFor: the pin and addresses behind a made-up host name, from the paired hosts or a pairing in progress.
func (m *Manager) pinnedFor(hostname string) (pinTarget, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.pairing[hostname]; ok {
		return t, true
	}
	for _, h := range m.hosts {
		if h.Pin != "" && strings.TrimPrefix(h.URL, "https://") == hostname {
			return pinTarget{h.Pin, h.Addrs, !strings.HasSuffix(hostname, pinSuffix)}, true
		}
	}
	return pinTarget{}, false
}

// dialTLS is the transport's TLS dial: pinned hosts by their addresses, everything else (hosts with a domain) as
// net/http would, through the dialer and TLS config Route may have set.
func (m *Manager) dialTLS(ctx context.Context, network, addr string) (net.Conn, error) {
	return m.dialHost(ctx, network, addr, nil, []string{"h2", "http/1.1"})
}

// dialHost: pinned addresses first, then (or for a host with no pin) the address as is. base: the TLS config for the
// latter (nil = Route's).
func (m *Manager) dialHost(ctx context.Context, network, addr string, base *tls.Config, protos []string) (net.Conn, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	if t, ok := m.pinnedFor(host); ok && len(t.addrs) > 0 {
		m.mu.Lock()
		down := time.Since(m.pinDown[t.pin]) < pinDownFor
		m.mu.Unlock()
		if !t.fallback || !down {
			c, viaRelay, err := m.dialPinnedVia(ctx, t, protos)
			if err == nil && viaRelay {
				m.track(host, c.(*tls.Conn))
			} else if err == nil {
				m.trackDirect(host, c.(*tls.Conn))
			}
			if err == nil || !t.fallback {
				return c, err
			}
			m.mu.Lock()
			m.pinDown[t.pin] = time.Now()
			m.mu.Unlock()
		}
	}
	if base == nil {
		base = m.tlsBase
	}
	dial := m.tr.DialContext
	if dial == nil {
		dial = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	raw, err := dial(ctx, network, addr)
	if err != nil {
		return nil, err
	}
	var cfg *tls.Config
	if base != nil {
		cfg = base.Clone()
	} else {
		cfg = &tls.Config{}
	}
	if cfg.ServerName == "" {
		cfg.ServerName = host
	}
	cfg.NextProtos = protos
	c := tls.Client(raw, cfg)
	if err := c.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, err
	}
	return m.track(host, c), nil
}

// Connections dialled the plain way (through the relay) are kept per host name: net/http pools by host name, so a
// host whose pinned addresses come back (home again; or just paired with them) would otherwise stay on the relay as
// long as its pooled connection lives, which with polling is forever. directAgain closes them.

// Kept as *tls.Conn, not wrapped: net/http takes HTTP/2 only from a *tls.Conn. So a closed one isn't noticed; the
// list keeps the last relayKeep (closing a dead one again is harmless).
const relayKeep = 16

func (m *Manager) track(host string, c *tls.Conn) net.Conn {
	m.mu.Lock()
	l := append(m.relayed[host], c)
	if len(l) > relayKeep {
		l = l[len(l)-relayKeep:]
	}
	m.relayed[host] = l
	m.mu.Unlock()
	return c
}

// trackDirect keeps a pinned host's direct connections too: when this computer's network changes they are dead or
// soon will be (the LAN left behind), and net/http would keep handing out the pooled one until TCP gives up.
func (m *Manager) trackDirect(host string, c *tls.Conn) {
	m.mu.Lock()
	l := append(m.directConns[host], c)
	if len(l) > relayKeep {
		l = l[len(l)-relayKeep:]
	}
	m.directConns[host] = l
	m.mu.Unlock()
}

// refreshAddrs asks every reachable pinned host where its peer port is right now (GET /api/remote/peer-addrs, over
// whatever route there is) and keeps that instead of the addresses from pairing, like the Android App asks for its
// LAN candidates each time: a DHCP lease or another Wi-Fi changes them, and a stale list never goes direct again.
// Relay entries stay, last. An older host (404) keeps what it had.
func (m *Manager) refreshAddrs(ctx context.Context) {
	for _, h := range m.Hosts() {
		if h.Pin == "" {
			continue
		}
		m.mu.Lock()
		st := m.state[h.ID]
		up := st != nil && st.online
		m.mu.Unlock()
		if !up {
			continue
		}
		rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		resp, err := m.Do(rctx, h.ID, "GET", "/api/remote/peer-addrs", nil, nil)
		if err != nil {
			cancel()
			continue
		}
		var out struct {
			Addrs   []string `json:"addrs"`
			Relay   string   `json:"relay"`
			SNI     string   `json:"sni"`
			Connect string   `json:"connect"`
		}
		ok := resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out) == nil
		resp.Body.Close()
		cancel()
		if !ok || (len(out.Addrs) == 0 && out.Relay == "" && out.Connect == "") {
			continue
		}
		var addrs []string
		for _, a := range out.Addrs {
			if a != "" && !strings.ContainsAny(a, "@/") && !strings.HasPrefix(a, connectPrefix) {
				addrs = append(addrs, a)
			}
		}
		if validDevice(out.Connect) {
			addrs = append(addrs, connectPrefix+out.Connect) // signed in to Connect now: before a relay, as in invites
		}
		if out.Relay != "" && out.SNI != "" && !strings.ContainsAny(out.Relay+out.SNI, "@/") {
			// The relay it reports now (joined after pairing, or changed): the last way, as from an invite
			addrs = append(addrs, out.SNI+"@"+out.Relay)
		} else {
			for _, a := range h.Addrs {
				if strings.Contains(a, "@") {
					addrs = append(addrs, a) // an older host that doesn't report it: keep the one from pairing
				}
			}
		}
		if slices.Equal(addrs, h.Addrs) {
			continue
		}
		m.mu.Lock()
		for i := range m.hosts {
			if m.hosts[i].ID == h.ID {
				m.hosts[i].Addrs = addrs
			}
		}
		_ = m.saveLocked()
		m.mu.Unlock()
	}
}

// netSignature: this computer's addresses, to notice a network change (another Wi-Fi, leaving home, a VPN).
func netSignature() string {
	as, _ := net.InterfaceAddrs()
	var l []string
	for _, a := range as {
		l = append(l, a.String())
	}
	slices.Sort(l)
	return strings.Join(l, ",")
}

// networkChanged: like the Android App, drop everything and look again. Every pinned host's connections are
// closed (their next request dials afresh: direct first, then the relay), and what worked before is forgotten.
func (m *Manager) networkChanged() {
	m.mu.Lock()
	var conns []*tls.Conn
	for _, h := range m.hosts {
		if h.Pin == "" {
			continue
		}
		hn := strings.TrimPrefix(h.URL, "https://")
		conns = append(conns, m.directConns[hn]...)
		conns = append(conns, m.relayed[hn]...)
		m.directConns[hn], m.relayed[hn] = nil, nil
		delete(m.lastGood, h.Pin)
		delete(m.pinDown, h.Pin)
	}
	m.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

// watch: Open's loop. Every probeEvery the hosts' addresses are refreshed and relayed hosts probed for a way back to
// direct; a network change does both at once, after dropping every connection.
func (m *Manager) watch() {
	sig := netSignature()
	tick := time.NewTicker(netCheckEvery)
	defer tick.Stop()
	last := time.Now()
	for range tick.C {
		changed := false
		if s := netSignature(); s != sig {
			sig, changed = s, true
			m.networkChanged()
		}
		if !changed && time.Since(last) < probeEvery {
			continue
		}
		last = time.Now()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		m.refreshAddrs(ctx)
		m.directAgain(ctx)
		cancel()
	}
}

const netCheckEvery = 5 * time.Second

// Recheck does now what watch does every probeEvery: refresh the hosts' addresses, move relayed ones back to direct.
func (m *Manager) Recheck(ctx context.Context) {
	m.refreshAddrs(ctx)
	m.directAgain(ctx)
}

// directAgain: every pinned host that has a remote address and connections through it is probed on its pinned
// addresses; when one answers, those connections are closed, so the next request dials again and goes direct.
// Run by Open's loop every probeEvery.
func (m *Manager) directAgain(ctx context.Context) {
	for _, h := range m.Hosts() {
		hn := strings.TrimPrefix(h.URL, "https://")
		direct := directAddrs(h.Addrs)
		if h.Pin == "" || len(direct) == 0 {
			continue
		}
		m.mu.Lock()
		n := len(m.relayed[hn])
		m.mu.Unlock()
		if n == 0 {
			continue
		}
		c, err := m.dialPinned(ctx, pinTarget{h.Pin, direct, true}, []string{"http/1.1"})
		if err != nil {
			continue
		}
		c.Close()
		m.mu.Lock()
		delete(m.pinDown, h.Pin)
		conns := m.relayed[hn]
		m.relayed[hn] = nil
		m.mu.Unlock()
		for _, rc := range conns {
			_ = rc.Close() // in-flight requests on them fail once; the UI and upstreams retry
		}
	}
}

const probeEvery = 30 * time.Second

// directAddrs: a host's addresses that are not a relay ("<name>@<relay>") or a Connect device ("connect:<device>").
// directAgain probes only these: a Connect entry would "answer" through Connect itself, and directAgain would then
// close the Connect connections in use as if the host were reachable directly, every probeEvery.
func directAddrs(addrs []string) []string {
	var out []string
	for _, a := range addrs {
		if !strings.HasPrefix(a, connectPrefix) && !strings.Contains(a, "@") {
			out = append(out, a)
		}
	}
	return out
}

// dialPinned tries the addresses, the one that last worked first, and accepts only the pinned certificate (who issued
// it and for what name don't matter: the fingerprint came from a person at that computer, in the invite).
func (m *Manager) dialPinned(ctx context.Context, t pinTarget, protos []string) (net.Conn, error) {
	c, _, err := m.dialPinnedVia(ctx, t, protos)
	return c, err
}

// connectEntry: an address of a pinned host that is a device of the same Gerdr Connect account, "connect:<device>"
// (docs/dev/CONNECT.md): dialled through Manager.ConnectDial (ICE hole punching, else the connector's TURN relay),
// with the same pinned TLS inside. Tried like a relay entry: after the direct addresses, and moved off by
// directAgain when one answers.
const connectPrefix = "connect:"

func connectEntry(a string) (device string, ok bool) {
	device, ok = strings.CutPrefix(a, connectPrefix)
	return device, ok && validDevice(device)
}

// ConnectDevice: the Connect device a host is reached through, "" for none.
func ConnectDevice(h Host) string {
	for _, a := range h.Addrs {
		if d, ok := connectEntry(a); ok {
			return d
		}
	}
	return ""
}

// validDevice: a Connect device id as the control plane makes them (lower-case base32).
func validDevice(d string) bool {
	if len(d) < 8 || len(d) > 64 {
		return false
	}
	for _, c := range d {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}

// relayEntry: an address of a pinned host that is a dialhome relay, "<name>@<relay host:port>" (peerrelay.go on the
// host side): dialled at the relay, asking for name in the TLS handshake, checked against the same pin. Last in the
// list, so a host on a shared network is reached directly.
func relayEntry(a string) (sni, addr string, ok bool) {
	sni, addr, ok = strings.Cut(a, "@")
	return
}

// dialPinnedVia is dialPinned that also says whether the connection goes through a relay entry. Like the Android
// App's LAN probes (docs/dev/ANDROID.md "Probes run in parallel"): every direct address at once, first through wins,
// since one by one each address that can't answer (the home LAN seen from elsewhere) cost its whole timeout. A relay
// entry joins when the direct ones have all failed, or after relayHeadStart, so a host on the same network is
// reached directly and one away from it isn't held up long.
func (m *Manager) dialPinnedVia(ctx context.Context, t pinTarget, protos []string) (net.Conn, bool, error) {
	if len(t.addrs) == 0 {
		return nil, false, errors.New("no address")
	}
	var direct, relays []string
	for _, a := range t.addrs {
		if _, ok := connectEntry(a); ok {
			if m.ConnectDial != nil {
				relays = append(relays, a)
			}
		} else if strings.Contains(a, "@") {
			relays = append(relays, a)
		} else {
			direct = append(direct, a)
		}
	}
	type result struct {
		c     *tls.Conn
		addr  string
		relay bool
		err   error
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	out := make(chan result, len(t.addrs))
	try := func(a string) {
		c, err := m.handshakePinned(ctx, t.pin, a, protos)
		_, _, relay := relayEntry(a)
		if _, ok := connectEntry(a); ok {
			relay = true
		}
		out <- result{c, a, relay, err}
	}
	for _, a := range direct {
		go try(a)
	}
	pending, relaysStarted := len(direct), false
	startRelays := func() {
		if relaysStarted {
			return
		}
		relaysStarted = true
		for _, a := range relays {
			pending++
			go try(a)
		}
	}
	if len(direct) == 0 {
		startRelays()
	}
	head := time.NewTimer(relayHeadStart)
	defer head.Stop()
	var errs []string
	var won *result
	for pending > 0 || !relaysStarted {
		if pending == 0 {
			startRelays()
			if pending == 0 {
				break
			}
		}
		select {
		case <-head.C:
			startRelays()
		case r := <-out:
			pending--
			if r.err != nil {
				errs = append(errs, fmt.Sprintf("%s: %v", r.addr, r.err))
				continue
			}
			if won != nil {
				r.c.Close() // a slower one that got through too
				continue
			}
			won = &r
			cancel() // the rest give up; their results are drained below
		}
		if won != nil {
			break
		}
	}
	if won == nil {
		return nil, false, errors.New(strings.Join(errs, "; "))
	}
	go func(n int) { // close whatever else still finishes
		for ; n > 0; n-- {
			if r := <-out; r.c != nil {
				r.c.Close()
			}
		}
	}(pending)
	m.mu.Lock()
	m.lastGood[t.pin] = won.addr
	delete(m.pinDown, t.pin)
	m.mu.Unlock()
	return won.c, won.relay, nil
}

// relayHeadStart: how long direct addresses have before a relay entry is tried too.
const relayHeadStart = 1500 * time.Millisecond

// handshakePinned dials one address (direct, or a relay entry) and completes TLS against the pin.
func (m *Manager) handshakePinned(ctx context.Context, pin, a string, protos []string) (*tls.Conn, error) {
	sni, dialAddr, viaRelay := relayEntry(a)
	device, viaConnect := connectEntry(a)
	if !viaRelay {
		dialAddr = a
	}
	w := 4 * time.Second
	if viaRelay {
		w = 10 * time.Second // across the internet
	}
	if viaConnect {
		w = 45 * time.Second // the first dial gathers candidates and punches through (or falls back to TURN), maybe twice (dialhome connect: attempts)
	}
	dctx, cancel := context.WithTimeout(ctx, w)
	defer cancel()
	var raw net.Conn
	var err error
	if viaConnect {
		if m.ConnectDial == nil {
			return nil, errors.New("not signed in to Gerdr Connect")
		}
		raw, err = m.ConnectDial(dctx, device)
	} else {
		raw, err = (&net.Dialer{KeepAlive: 30 * time.Second}).DialContext(dctx, "tcp", dialAddr)
	}
	if err != nil {
		return nil, err
	}
	c := tls.Client(raw, &tls.Config{
		ServerName:         sni,  // the relay routes by it; "" for a direct address
		InsecureSkipVerify: true, // replaced by the pin check below
		MinVersion:         tls.VersionTLS13,
		NextProtos:         protos,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || fingerprint(cs.PeerCertificates[0].Raw) != pin {
				return errors.New("not the paired computer (its certificate changed)")
			}
			return nil
		},
	})
	if err := c.HandshakeContext(dctx); err != nil {
		raw.Close()
		return nil, err
	}
	return c, nil
}
