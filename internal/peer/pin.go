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

// Hosts paired through their peer port (internal/remote/peerport.go, docs/dev/MULTIHOST.md "Pinned hosts") have no
// domain: the invite gave their addresses and the fingerprint of their self-signed certificate. Their URL is a made-up
// name under pinSuffix, which the transport's TLS dial (dialTLS) recognises and turns into "try each address, accept
// only that certificate". Everything above it (requests, the proxy, upstream /ws) keeps using h.URL unchanged.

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
	pin   string
	addrs []string
}

// pinnedFor: the pin and addresses behind a made-up host name, from the paired hosts or a pairing in progress.
func (m *Manager) pinnedFor(hostname string) (pinTarget, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.pairing[hostname]; ok {
		return t, true
	}
	for _, h := range m.hosts {
		if h.Pin != "" && strings.TrimPrefix(h.URL, "https://") == hostname {
			return pinTarget{h.Pin, h.Addrs}, true
		}
	}
	return pinTarget{}, false
}

// dialTLS is the transport's TLS dial: pinned hosts by their addresses, everything else (hosts with a domain) as
// net/http would, through the dialer and TLS config Route may have set.
func (m *Manager) dialTLS(ctx context.Context, network, addr string) (net.Conn, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	if t, ok := m.pinnedFor(host); ok {
		return m.dialPinned(ctx, t, []string{"h2", "http/1.1"})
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
	if m.tlsBase != nil {
		cfg = m.tlsBase.Clone()
	} else {
		cfg = &tls.Config{}
	}
	if cfg.ServerName == "" {
		cfg.ServerName = host
	}
	cfg.NextProtos = []string{"h2", "http/1.1"}
	c := tls.Client(raw, cfg)
	if err := c.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, err
	}
	return c, nil
}

// dialPinned tries the addresses, the one that last worked first, and accepts only the pinned certificate (who issued
// it and for what name don't matter: the fingerprint came from a person at that computer, in the invite).
func (m *Manager) dialPinned(ctx context.Context, t pinTarget, protos []string) (net.Conn, error) {
	if len(t.addrs) == 0 {
		return nil, errors.New("no address")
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
	var errs []string
	for _, a := range addrs {
		dctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		raw, err := (&net.Dialer{KeepAlive: 30 * time.Second}).DialContext(dctx, "tcp", a)
		if err != nil {
			cancel()
			errs = append(errs, err.Error())
			continue
		}
		c := tls.Client(raw, &tls.Config{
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
		m.mu.Unlock()
		return c, nil
	}
	return nil, errors.New(strings.Join(errs, "; "))
}
