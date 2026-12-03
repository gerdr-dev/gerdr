package peer

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base32"
	"errors"
	"fmt"
	"net"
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

// directAgain: every pinned host that has a remote address and connections through it is probed on its pinned
// addresses; when one answers, those connections are closed, so the next request dials again and goes direct.
// Run by Open's loop every probeEvery.
func (m *Manager) directAgain(ctx context.Context) {
	for _, h := range m.Hosts() {
		hn := strings.TrimPrefix(h.URL, "https://")
		var direct []string
		for _, a := range h.Addrs {
			if !strings.Contains(a, "@") {
				direct = append(direct, a)
			}
		}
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

// dialPinned tries the addresses, the one that last worked first, and accepts only the pinned certificate (who issued
// it and for what name don't matter: the fingerprint came from a person at that computer, in the invite).
func (m *Manager) dialPinned(ctx context.Context, t pinTarget, protos []string) (net.Conn, error) {
	c, _, err := m.dialPinnedVia(ctx, t, protos)
	return c, err
}

// relayEntry: an address of a pinned host that is a dialhome relay, "<name>@<relay host:port>" (peerrelay.go on the
// host side): dialled at the relay, asking for name in the TLS handshake, checked against the same pin. Last in the
// list, so a host on a shared network is reached directly.
func relayEntry(a string) (sni, addr string, ok bool) {
	sni, addr, ok = strings.Cut(a, "@")
	return
}

// dialPinnedVia is dialPinned that also says whether the connection goes through a relay entry.
func (m *Manager) dialPinnedVia(ctx context.Context, t pinTarget, protos []string) (net.Conn, bool, error) {
	if len(t.addrs) == 0 {
		return nil, false, errors.New("no address")
	}
	m.mu.Lock()
	good := m.lastGood[t.pin]
	m.mu.Unlock()
	addrs := append([]string(nil), t.addrs...)
	for i, a := range addrs {
		if a == good && i > 0 {
			addrs[0], addrs[i] = addrs[i], addrs[0]
		}
	}
	wait := 4 * time.Second
	if t.fallback || strings.Contains(addrs[len(addrs)-1], "@") {
		wait = 2 * time.Second // there's another way: don't hold every request up
	}
	var errs []string
	for _, a := range addrs {
		sni, dialAddr, viaRelay := relayEntry(a)
		if !viaRelay {
			dialAddr = a
		}
		w := wait
		if viaRelay {
			w = 10 * time.Second // across the internet, the last way
		}
		dctx, cancel := context.WithTimeout(ctx, w)
		raw, err := (&net.Dialer{KeepAlive: 30 * time.Second}).DialContext(dctx, "tcp", dialAddr)
		if err != nil {
			cancel()
			errs = append(errs, err.Error())
			continue
		}
		c := tls.Client(raw, &tls.Config{
			ServerName:         sni,  // the relay routes by it; "" for a direct address
			InsecureSkipVerify: true, // replaced by the pin check below
			MinVersion:         tls.VersionTLS13,
			NextProtos:         protos,
			VerifyConnection: func(cs tls.ConnectionState) error {
				if len(cs.PeerCertificates) == 0 || fingerprint(cs.PeerCertificates[0].Raw) != t.pin {
					return errors.New("not the paired computer (its certificate changed)")
				}
				return nil
			},
		})
		err = c.HandshakeContext(dctx)
		cancel()
		if err != nil {
			raw.Close()
			errs = append(errs, fmt.Sprintf("%s: %v", a, err))
			continue
		}
		m.mu.Lock()
		m.lastGood[t.pin] = a
		delete(m.pinDown, t.pin)
		m.mu.Unlock()
		return c, viaRelay, nil
	}
	return nil, false, errors.New(strings.Join(errs, "; "))
}
