package remote

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base32"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/lan"

	"github.com/zbysir/dialhome/connect"
)

// The peer port: where another Gerdr (a console, docs/dev/MULTIHOST.md) drives this computer. A console is not a
// browser: it needs no domain, no certificate a browser trusts and no passkeys, which is everything remote access
// asks a person to set up. So this port has its own self-signed certificate, and the console pins its fingerprint,
// which comes in the invite string (minted here, by a person at this computer, like every pairing code).
//
//   - Only peer devices are served (server.remoteGuard, auth.FromPeerPort): no pairing page, no phone, no passkey
//     login; the one thing open without a credential is redeeming a peer code.
//   - Open to any network, like direct access: what keeps people out is the device credential, and TLS to a pinned
//     certificate keeps it from being read on the way.
//   - Off until it is needed: it starts when a peer code is minted, and at start-up while a peer device exists.

// PeerFingerprint is how a certificate is named in invites and peers.json: base32 of the SHA-256 of the leaf, lower
// case, no padding.
func PeerFingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	return strings.ToLower(strings.TrimRight(base32.StdEncoding.EncodeToString(sum[:]), "="))
}

func (s *Service) peerDir() string { return filepath.Join(s.Dir, "peer") }

// peerCert loads the peer port's certificate, making one the first time (ten years: the console pins it, so a new one
// means pairing again).
func (s *Service) peerCert() (*tls.Certificate, error) {
	certPath, keyPath := filepath.Join(s.peerDir(), "cert.pem"), filepath.Join(s.peerDir(), "key.pem")
	if c, err := tls.LoadX509KeyPair(certPath, keyPath); err == nil {
		return &c, nil
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	name, _ := os.Hostname()
	tpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "Gerdr peer · " + name},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().AddDate(10, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(s.peerDir(), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}), 0o600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		return nil, err
	}
	c, err := tls.LoadX509KeyPair(certPath, keyPath)
	return &c, err
}

// startPeerIfPaired: at start-up, open the peer port only if a console or a phone already uses it.
//
// A phone paired without remote access (the App's pinned link, docs/dev/ANDROID.md "Pinned servers") is an
// ordinary device, not Peer, and the peer port is its only way in. Checking only Peer left such phones locked out
// after every restart until someone minted another pairing code. Without remote access any live device can only be
// one of those, so that is the test; no new device state, and phones paired before this keep working.
func (s *Service) startPeerIfPaired() {
	cfg := s.Config()
	if cfg.PeerRelayURL != "" {
		if err := s.EnsurePeerPort(); err != nil {
			s.log.Warn("remote: peer port", "err", err)
		}
		return
	}
	now := time.Now()
	// Signed in to Gerdr Connect: a phone paired through it may well sit on this computer's LAN, and the peer port is
	// where its App goes direct (`/api/remote/lan` hands it these addresses). Without this, a phone paired while
	// remote access was on never learnt a direct address and went through Connect / the relay even at home.
	_, connected := connect.LoadIdentity(s.cloudDir())
	for _, d := range s.Auth.Devices() {
		if d.Peer || ((!cfg.Enabled() || connected) && !d.Expired(now)) {
			if err := s.EnsurePeerPort(); err != nil {
				s.log.Warn("remote: peer port", "err", err)
			}
			return
		}
	}
}

// EnsurePeerPort starts the peer port if it isn't running. Needs Start to have been called (the handler).
func (s *Service) EnsurePeerPort() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.peerHS != nil {
		return nil
	}
	if s.h == nil {
		return errors.New("not started")
	}
	port := s.cfg.PeerPort
	if port <= 0 {
		return errors.New(i18n.S("给另一台 Gerdr 用的端口关着（peerPort = 0）", "the port for another Gerdr is off (peerPort = 0)"))
	}
	if err := s.peerServingLocked(); err != nil {
		return err
	}
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		s.peerErr = fmt.Sprintf(i18n.S("端口 %d 起不来：%v", "port %d won't start: %v"), port, err)
		return errors.New(s.peerErr)
	}
	hs := &http.Server{Handler: s.peerH, ReadHeaderTimeout: 10 * time.Second}
	tl := tls.NewListener(ln, s.peerTLS)
	s.peerHS, s.peerErr = hs, ""
	s.startDiscoverLocked(port)
	s.startPeerRelayLocked()
	go func() {
		if err := hs.Serve(tl); err != nil && !errors.Is(err, http.ErrServerClosed) {
			s.mu.Lock()
			s.peerErr = err.Error()
			s.mu.Unlock()
		}
	}()
	return nil
}

// peerServingLocked prepares what every way into the peer port shares (its TCP port, a dialhome relay's tunnel,
// Gerdr Connect's streams): the pinned certificate's TLS config and the handler stamped as the peer port. Called
// with s.mu held, after Start.
func (s *Service) peerServingLocked() error {
	if s.peerTLS != nil {
		return nil
	}
	if s.h == nil {
		return errors.New("not started")
	}
	cert, err := s.peerCert()
	if err != nil {
		return err
	}
	h := s.h
	s.peerH = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.ServeHTTP(w, auth.MarkPeerPort(r)) })
	s.peerTLS = &tls.Config{Certificates: []tls.Certificate{*cert}, MinVersion: tls.VersionTLS13, NextProtos: []string{"h2", "http/1.1"}}
	s.peerFP = PeerFingerprint(cert.Certificate[0])
	return nil
}

// PeerInvite is what a console needs to pair: where to reach this computer (every address it has on a local network
// or a tailnet; addresses change, so the console keeps them all and the pinned certificate is what identifies it),
// the certificate to pin, and the one-off code.
type PeerInvite struct {
	Addrs []string // host:port
	FP    string
	Name  string
	// Remote: this computer's remote access address (https://name), when it has one: the console falls back to it
	// when none of the addresses answer (away from home without Tailscale). Same device credential on both.
	Remote string
	// Relay / SNI: the dialhome relay that also leads here (host:port) and the name to ask it for (peerrelay.go)
	Relay, SNI string
	// Connect: this computer's Gerdr Connect device id, when signed in (connect.go): a console signed in to the same
	// account reaches it through Connect from anywhere.
	Connect string
}

// PeerAddrs: where the peer port can be reached right now (host:port), worked out each time like the Android App's
// LAN candidates (LanOrigins): addresses change (DHCP, another Wi-Fi), and a list fixed at pairing would one day stop
// going direct without a word. A console asks for it over whatever route it has (GET /api/remote/peer-addrs).
func (s *Service) PeerAddrs() []string {
	s.mu.Lock()
	port, extra, up := s.cfg.PeerPort, s.cfg.PeerAddrs, s.peerHS != nil
	s.mu.Unlock()
	if !up || port <= 0 {
		return nil
	}
	addrs := append([]string(nil), extra...)
	for _, o := range lan.Origins(port, true, false) {
		addrs = append(addrs, strings.TrimPrefix(o, "https://"))
	}
	return addrs
}

// AppPeerAddrs: what the phone App on a pinned server probes (`/api/remote/lan`): PeerAddrs plus this computer's
// global IPv6 addresses. A phone on a mobile network usually has IPv6 and home broadband hands it out without NAT, so
// unless the router drops inbound IPv6 the App goes straight here instead of through Connect's TURN or the relay; it
// probes each address against the pinned certificate, so one that doesn't answer only costs that probe. Consoles
// keep PeerAddrs: they try addresses one after another, and a firewalled IPv6 would be a timeout each dial.
func (s *Service) AppPeerAddrs() []string {
	addrs := s.PeerAddrs()
	if len(addrs) == 0 {
		return nil
	}
	s.mu.Lock()
	port := s.cfg.PeerPort
	s.mu.Unlock()
	for _, o := range lan.Origins(port, false, true) {
		if a := strings.TrimPrefix(o, "https://"); strings.HasPrefix(a, "[") {
			addrs = append(addrs, a)
		}
	}
	return addrs
}

// PeerInviteInfo starts the peer port if needed and says how to reach it.
func (s *Service) PeerInviteInfo() (PeerInvite, error) {
	if err := s.EnsurePeerPort(); err != nil {
		return PeerInvite{}, err
	}
	s.mu.Lock()
	fp := s.peerFP
	s.mu.Unlock()
	addrs := s.PeerAddrs()
	if len(addrs) == 0 && !s.Config().Enabled() && s.Config().PeerRelayURL == "" && s.cloudDevice() == "" {
		return PeerInvite{}, errors.New(i18n.S("这台电脑没有局域网或 Tailscale 地址：先连上网络", "This computer has no local network or Tailscale address: connect it to a network first"))
	}
	name, _ := os.Hostname()
	inv := PeerInvite{Addrs: addrs, FP: fp, Name: strings.TrimSuffix(name, ".local")}
	inv.Relay, inv.SNI = s.peerRelayAddr()
	inv.Connect = s.cloudDevice()
	if s.Config().Enabled() {
		inv.Remote = s.URL()
	}
	return inv, nil
}

// AppHost: the name the phone App gives this computer when it comes in on the peer port without a domain
// (docs/dev/MULTIHOST.md "Phones without a domain"). The App's WebView opens https://<it>/ and its in-App proxy sends
// the connection to whichever address answers, so the origin (cookies, storage) stays the same at home, on Tailscale
// and through the relay. Through a relay it must be the name registered there, since the relay routes by it; else a
// name under .invalid, which nothing ever resolves.
func (p PeerInvite) AppHost() string {
	if p.SNI != "" {
		return p.SNI
	}
	fp := p.FP
	if len(fp) > 20 {
		fp = fp[:20]
	}
	return fp + ".gerdr.invalid"
}

// AppHosts: the names a phone App may have this computer's peer port under. AppHost changes when a relay is joined or
// left, but a phone keeps the one it paired with, so both count. nil while the peer port isn't serving.
func (s *Service) AppHosts() []string {
	s.mu.Lock()
	fp := s.peerFP
	s.mu.Unlock()
	if fp == "" {
		return nil
	}
	hosts := []string{PeerInvite{FP: fp}.AppHost()}
	if _, sni := s.peerRelayAddr(); sni != "" {
		hosts = append(hosts, sni)
	}
	return hosts
}

// AppLink: the pairing link for the phone App (the QR code): gerdr://<addr>/?pair=<code>&fp=…&host=<AppHost>&also=…
// &relay=…&name=…. pair= (not peer=) is what tells it from a console's invite.
func (p PeerInvite) AppLink(code string) string {
	first, rest := "-", p.Addrs
	if len(p.Addrs) > 0 {
		first, rest = p.Addrs[0], p.Addrs[1:]
	}
	q := url.Values{}
	q.Set("pair", code)
	q.Set("fp", p.FP)
	q.Set("host", p.AppHost())
	for _, a := range rest {
		q.Add("also", a)
	}
	if p.Relay != "" {
		q.Set("relay", p.Relay)
	}
	if p.Name != "" {
		q.Set("name", p.Name)
	}
	if p.Connect != "" {
		// Gerdr Connect device id: the App reaches this computer through Connect too (docs/dev/CONNECT.md "Phones")
		q.Set("connect", p.Connect)
	}
	return "gerdr://" + first + "/?" + q.Encode()
}

// String: the invite as one line to paste, gerdr://<addr>?also=<addr>&peer=<code>&fp=<fp>&name=<name>.
func (p PeerInvite) String(code string) string {
	var b strings.Builder
	first, rest := "-", p.Addrs // "-": no address of its own, only the remote one
	if len(p.Addrs) > 0 {
		first, rest = p.Addrs[0], p.Addrs[1:]
	}
	b.WriteString("gerdr://" + first + "/?peer=" + code + "&fp=" + p.FP)
	for _, a := range rest {
		b.WriteString("&also=" + a)
	}
	if p.Name != "" {
		b.WriteString("&name=" + url.QueryEscape(p.Name))
	}
	if p.Remote != "" {
		b.WriteString("&remote=" + url.QueryEscape(p.Remote))
	}
	if p.Relay != "" {
		b.WriteString("&relay=" + url.QueryEscape(p.Relay) + "&sni=" + url.QueryEscape(p.SNI))
	}
	if p.Connect != "" {
		b.WriteString("&connect=" + url.QueryEscape(p.Connect))
	}
	return b.String()
}
