package remote

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"crypto/tls"

	"github.com/zbysir/dialhome/relay"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// The peer port through a dialhome relay, for a console that shares no network with this computer and no Tailscale.
// Remote access for phones needs a domain because browsers do (DNS to find the relay, a certificate they trust for the
// name). A console needs neither: dialhome routes a connection by the name in its TLS handshake (SNI) and forwards the
// bytes as they are, looking nothing up in DNS, and the console pins the peer port's self-signed certificate. So this
// computer registers some name with the relay (an invite code from its admin, like remote access), the tunnel's
// connections go to the peer port's TLS and handler, and invites carry the relay's address and that name.
// docs/dev/MULTIHOST.md "Through a relay, without a domain".

func (s *Service) peerRelayDir() string { return filepath.Join(s.peerDir(), "relay") }

// PeerRelayAddr is peerRelayAddr for the server (the App's candidates).
func (s *Service) PeerRelayAddr() (addr, sni string) { return s.peerRelayAddr() }

// peerRelayAddr: where consoles dial the relay and the name they ask for; "" when there is none.
func (s *Service) peerRelayAddr() (addr, sni string) {
	cfg := s.Config()
	if cfg.PeerRelayURL == "" || cfg.PeerRelayHost == "" {
		return "", ""
	}
	addr = cfg.PeerRelayAddr
	if addr == "" {
		u, err := url.Parse(cfg.PeerRelayURL)
		if err != nil || u.Hostname() == "" {
			return "", ""
		}
		addr = net.JoinHostPort(u.Hostname(), "443")
	}
	return addr, cfg.PeerRelayHost
}

func (s *Service) relayHostConfig(relayURL, host string) relay.HostConfig {
	return relay.HostConfig{URL: relayURL, Host: host, Dir: s.peerRelayDir(), TLS: s.RelayTLS, NetDial: s.RelayDial,
		Log: func(f string, a ...any) { s.log.Info("remote: peer relay: " + fmt.Sprintf(f, a...)) }}
}

// startPeerRelayLocked: the tunnel, once the peer port is up and a relay is configured. Called with s.mu held.
func (s *Service) startPeerRelayLocked() {
	cfg := s.cfg
	if cfg.PeerRelayURL == "" || cfg.PeerRelayHost == "" || s.peerTunnel != nil || s.peerTLS == nil {
		return
	}
	tn, err := relay.Start(s.relayHostConfig(cfg.PeerRelayURL, cfg.PeerRelayHost))
	if err != nil {
		s.peerRelayErr = err.Error()
		return
	}
	hs := &http.Server{Handler: s.peerH, ReadHeaderTimeout: 10 * time.Second}
	s.peerTunnel, s.peerRelayHS, s.peerRelayErr = tn, hs, ""
	ln := tls.NewListener(tn, s.peerTLS)
	go func() {
		if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
			s.mu.Lock()
			if s.peerRelayHS == hs {
				s.peerRelayErr = err.Error()
			}
			s.mu.Unlock()
		}
	}()
}

func (s *Service) stopPeerRelayLocked() {
	if s.peerRelayHS != nil {
		_ = s.peerRelayHS.Close()
		s.peerRelayHS = nil
	}
	if s.peerTunnel != nil {
		_ = s.peerTunnel.Close()
		s.peerTunnel = nil
	}
}

// PeerRelayStatus is what Settings shows about it.
type PeerRelayStatus struct {
	URL   string `json:"url,omitempty"`
	Host  string `json:"host,omitempty"`
	Addr  string `json:"addr,omitempty"` // where consoles dial the relay (host:port), as invites say
	State string `json:"state,omitempty"`
	Err   string `json:"err,omitempty"`
}

func (s *Service) PeerRelay() PeerRelayStatus {
	s.mu.Lock()
	st := PeerRelayStatus{URL: s.cfg.PeerRelayURL, Host: s.cfg.PeerRelayHost, Err: s.peerRelayErr}
	if s.peerTunnel != nil {
		st.State = s.peerTunnel.State()
	}
	s.mu.Unlock()
	st.Addr, _ = s.peerRelayAddr()
	return st
}

// ConnectPeerRelay registers this computer with a dialhome relay under host (any name: nothing resolves it) and
// starts the tunnel to the peer port. addr: where the relay takes TLS connections, when it isn't <relay host>:443
// (a relay behind a proxy on another port); "" = that default.
func (s *Service) ConnectPeerRelay(ctx context.Context, relayURL, host, invite, addr string) error {
	addr = strings.TrimSpace(addr)
	if addr != "" {
		if h, p, err := net.SplitHostPort(addr); err != nil || h == "" || p == "" {
			return errors.New(i18n.S("中继端口地址要写成 relay.example.com:8443 这样", "the relay's port address should look like relay.example.com:8443"))
		}
	}
	host, err := relay.CleanHost(host)
	if err != nil {
		return err
	}
	relayURL = strings.TrimRight(strings.TrimSpace(relayURL), "/")
	if u, err := url.Parse(relayURL); err != nil || u.Scheme != "https" || u.Host == "" {
		return errors.New(i18n.S("中继地址要写成 https://relay.example.com 这样", "the relay address should look like https://relay.example.com"))
	}
	if invite = strings.TrimSpace(invite); invite == "" {
		return fmt.Errorf(i18n.S("邀请码没填：在中继后台（或 VPS 上 dialhome invite %s）出一个", "no invite code: create one in the relay dashboard (or run dialhome invite %s on the VPS)"), host)
	}
	if err := relay.Join(ctx, s.relayHostConfig(relayURL, host), invite); err != nil {
		return err
	}
	f, err := config.ReadRemoteFile(s.dataDir())
	if err != nil {
		return err
	}
	f.PeerRelayURL, f.PeerRelayHost, f.PeerRelayAddr = relayURL, host, addr
	if err := config.WriteRemoteFile(s.dataDir(), f); err != nil {
		return fmt.Errorf(i18n.S("注册好了，但配置没写进去：%w", "registered, but couldn't save the config: %w"), err)
	}
	s.mu.Lock()
	s.stopPeerRelayLocked()
	s.cfg.PeerRelayURL, s.cfg.PeerRelayHost = relayURL, host
	s.cfg.PeerRelayAddr = addr
	s.mu.Unlock()
	if err := s.EnsurePeerPort(); err != nil {
		return err
	}
	s.mu.Lock()
	s.startPeerRelayLocked()
	s.mu.Unlock()
	return nil
}

// DisconnectPeerRelay stops the tunnel and forgets the relay (the name stays registered there until its admin
// removes it).
func (s *Service) DisconnectPeerRelay() error {
	f, err := config.ReadRemoteFile(s.dataDir())
	if err != nil {
		return err
	}
	f.PeerRelayURL, f.PeerRelayHost, f.PeerRelayAddr = "", "", ""
	if err := config.WriteRemoteFile(s.dataDir(), f); err != nil {
		return err
	}
	s.mu.Lock()
	s.stopPeerRelayLocked()
	s.cfg.PeerRelayURL, s.cfg.PeerRelayHost, s.cfg.PeerRelayAddr = "", "", ""
	s.peerRelayErr = ""
	s.mu.Unlock()
	return nil
}
