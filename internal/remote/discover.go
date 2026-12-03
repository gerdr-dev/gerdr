package remote

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/lan"
)

// Discovery: a console lists the computers on its local network that are ready to be paired ("Nearby computers"), so
// the person types the 8-character code shown here instead of carrying the whole invite string across. The console
// broadcasts DiscoverHello to the peer port's number over UDP; this computer answers only while a typeable peer code
// is live (minted from Settings or `gerdr host invite`, 5 minutes), and only to a local network address: the rest of
// the time it is invisible. The answer carries the certificate fingerprint, which nothing vouches for, so the code
// is never sent as is: the console proves it knows it, bound to that fingerprint (auth.PeerProofKey).

// DiscoverHello is the request; Nearby the answer.
const DiscoverHello = "gerdr-discover/1"

type Nearby struct {
	Gerdr  int    `json:"gerdr"` // 1
	Name   string `json:"name"`
	FP     string `json:"fp"`
	Port   int    `json:"port"`
	Remote string `json:"remote,omitempty"` // its remote access address, the fallback away from home
	Relay  string `json:"relay,omitempty"`  // a dialhome relay leading to its peer port, and the name to ask it for
	SNI    string `json:"sni,omitempty"`
}

// startDiscover answers on udp :port for as long as the peer port runs. Called with s.mu held.
func (s *Service) startDiscoverLocked(port int) {
	pc, err := net.ListenPacket("udp", fmt.Sprintf(":%d", port))
	if err != nil {
		s.log.Warn("remote: discovery", "err", err)
		return
	}
	s.discover = pc
	go func() {
		buf := make([]byte, 512)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			if string(buf[:n]) != DiscoverHello || !lan.PeerIsLocal(from.String()) || !s.Auth.HasLivePeerCode() {
				continue
			}
			s.mu.Lock()
			fp, cfg := s.peerFP, s.cfg
			s.mu.Unlock()
			name, _ := os.Hostname()
			ans := Nearby{Gerdr: 1, Name: strings.TrimSuffix(name, ".local"), FP: fp, Port: port}
			if cfg.Enabled() {
				ans.Remote = urlOf(cfg)
			}
			ans.Relay, ans.SNI = s.peerRelayAddr()
			b, _ := json.Marshal(ans)
			_, _ = pc.WriteTo(b, from)
		}
	}()
}
