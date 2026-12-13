package remote

import (
	"io"
	"log/slog"
	"net"
	"net/http"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/config"
)

// A phone paired through the App's pinned link (no remote access) is an ordinary device whose only way in is the
// peer port, so the port must come back up at start-up with it, not only with a console (Peer) device.
func TestStartPeerIfPairedPhone(t *testing.T) {
	freePort := func() int {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		return ln.Addr().(*net.TCPAddr).Port
	}
	open := func(cfg config.Remote) *Service {
		s, err := Open(t.TempDir(), cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatal(err)
		}
		s.h = http.NotFoundHandler()
		t.Cleanup(func() {
			s.mu.Lock()
			if s.peerHS != nil {
				_ = s.peerHS.Close()
			}
			s.mu.Unlock()
		})
		return s
	}
	pair := func(s *Service) {
		code, _ := s.Auth.MintCode()
		if _, _, err := s.Auth.Redeem(code, "Android · App", "192.168.1.9"); err != nil {
			t.Fatal(err)
		}
	}
	up := func(s *Service) bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.peerHS != nil
	}

	// Nobody paired: stays closed
	s := open(config.Remote{PeerPort: freePort()})
	s.startPeerIfPaired()
	if up(s) {
		t.Fatal("peer port opened with no device")
	}

	// A phone paired without remote access: opens
	s = open(config.Remote{PeerPort: freePort()})
	pair(s)
	s.startPeerIfPaired()
	if !up(s) {
		t.Fatal("peer port stayed closed with a phone paired on it")
	}

	// With remote access on, a phone came in through the domain: no reason to open it
	s = open(config.Remote{PeerPort: freePort(), Host: "me.example.com", RelayURL: "https://relay.example.com"})
	pair(s)
	s.startPeerIfPaired()
	if up(s) {
		t.Fatal("peer port opened for a phone paired through remote access")
	}
}
