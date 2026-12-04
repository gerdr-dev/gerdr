package peer

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// "Nearby computers": the computers on this one's local networks that are ready to be paired (a live invite there).
// The host side and why the code is proved rather than sent: internal/remote/discover.go.

// discoverHello matches remote.DiscoverHello (peer mustn't import the host side).
const discoverHello = "gerdr-discover/1"

// Nearby is one computer that answered.
type Nearby struct {
	Name   string `json:"name"`
	FP     string `json:"fp"`
	Addr   string `json:"addr"` // host:port of its peer port
	Remote string `json:"remote,omitempty"`
	// Relay: "<name>@<relay host:port>", a relay entry (pin.go) that also leads to it
	Relay string `json:"relay,omitempty"`
	// Paired: the id of the host here it already is (same certificate)
	Paired string `json:"paired,omitempty"`
}

// broadcasts: the broadcast address of every private IPv4 network this computer is on (255.255.255.255 alone often
// goes out of one interface only).
func broadcasts() []net.IP {
	out := []net.IP{net.IPv4bcast}
	ifs, _ := net.Interfaces()
	for _, ifc := range ifs {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagBroadcast == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || !n.IP.IsPrivate() {
				continue
			}
			ip, mask := n.IP.To4(), n.Mask
			if len(mask) == 16 {
				mask = mask[12:]
			}
			b := make(net.IP, 4)
			for i := range b {
				b[i] = ip[i] | ^mask[i]
			}
			out = append(out, b)
		}
	}
	return out
}

// Discover asks the local networks who is ready to pair, on each of ports (the peer port numbers to try), waiting
// up to wait for answers. Computers already paired here are marked, and this computer itself is left out.
func (m *Manager) Discover(ctx context.Context, ports []int, wait time.Duration) ([]Nearby, error) {
	pc, err := net.ListenPacket("udp4", ":0")
	if err != nil {
		return nil, err
	}
	defer pc.Close()
	sent := 0
	for _, b := range broadcasts() {
		for _, p := range ports {
			if _, err := pc.WriteTo([]byte(discoverHello), &net.UDPAddr{IP: b, Port: p}); err == nil {
				sent++
			}
		}
	}
	if sent == 0 {
		return nil, errors.New(i18n.S("这台电脑不在任何局域网里", "This computer isn't on a local network"))
	}
	own := map[string]bool{}
	if as, err := net.InterfaceAddrs(); err == nil {
		for _, a := range as {
			if n, ok := a.(*net.IPNet); ok {
				own[n.IP.String()] = true
			}
		}
	}
	deadline := time.Now().Add(wait)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = pc.SetReadDeadline(deadline)
	seen := map[string]bool{}
	var out []Nearby
	buf := make([]byte, 2048)
	for {
		n, from, err := pc.ReadFrom(buf)
		if err != nil {
			break // the deadline
		}
		var ans struct {
			Gerdr  int    `json:"gerdr"`
			Name   string `json:"name"`
			FP     string `json:"fp"`
			Port   int    `json:"port"`
			Remote string `json:"remote"`
			Relay  string `json:"relay"`
			SNI    string `json:"sni"`
		}
		ua, ok := from.(*net.UDPAddr)
		if !ok || json.Unmarshal(buf[:n], &ans) != nil || ans.Gerdr != 1 || len(ans.FP) < 32 || ans.Port <= 0 || own[ua.IP.String()] {
			continue
		}
		if seen[ans.FP] {
			continue // the same computer on two networks, or answering two broadcasts
		}
		seen[ans.FP] = true
		nb := Nearby{Name: ans.Name, FP: strings.ToLower(ans.FP), Addr: net.JoinHostPort(ua.IP.String(), strconv.Itoa(ans.Port))}
		if strings.HasPrefix(ans.Remote, "https://") {
			nb.Remote = ans.Remote
		}
		if ans.Relay != "" && ans.SNI != "" && !strings.ContainsAny(ans.Relay+ans.SNI, "@/") {
			nb.Relay = ans.SNI + "@" + ans.Relay
		}
		for _, h := range m.Hosts() {
			if h.Pin == nb.FP {
				nb.Paired = h.ID
			}
		}
		out = append(out, nb)
	}
	return out, nil
}

// AddNearby pairs with a computer Discover found, with the code the person read off its screen.
func (m *Manager) AddNearby(ctx context.Context, nb Nearby, code, name string) (Info, error) {
	if strings.TrimSpace(code) == "" {
		return Info{}, errors.New(i18n.S("填那台电脑上显示的配对码", "Enter the pairing code shown on that computer"))
	}
	if len(nb.FP) < 32 || nb.Addr == "" {
		return Info{}, fmt.Errorf("bad nearby computer")
	}
	in := Invite{Code: code, Pin: nb.FP, Addrs: []string{nb.Addr}, Name: nb.Name, Typed: true, Base: pinnedURL(nb.FP)}
	if strings.Contains(nb.Relay, "@") {
		in.Addrs = append(in.Addrs, nb.Relay)
	}
	if nb.Remote != "" {
		in.Base = nb.Remote
	}
	return m.pair(ctx, in, name)
}

// AddByAddress pairs with a computer at an address the person typed (its IP or name, port optional: the peer port's
// default), with the code shown on it. For networks where discovery's broadcast doesn't get through (client
// isolation, guest Wi-Fi) but connections do. The certificate isn't known beforehand, so it is read off the address
// (unverified) and the code is proved bound to it, as for a nearby computer: a look-alike at that address gets a
// proof for its own certificate, which the real computer refuses, and can't recover the code from it in time.
func (m *Manager) AddByAddress(ctx context.Context, addr, code, name string, defaultPort int) (Info, error) {
	addr = strings.TrimSpace(addr)
	if addr == "" || strings.Contains(addr, "/") {
		return Info{}, errors.New(i18n.S("填那台电脑的地址，比如 192.168.1.5", "Enter that computer's address, like 192.168.1.5"))
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		addr = net.JoinHostPort(strings.Trim(addr, "[]"), strconv.Itoa(defaultPort))
	}
	dctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var fp string
	raw, err := (&net.Dialer{}).DialContext(dctx, "tcp", addr)
	if err != nil {
		return Info{}, fmt.Errorf(i18n.S("连不上 %s：%v（两台电脑之间可能不通，试试 Tailscale 或中继）", "Can't reach %s: %v (the two computers may not reach each other; try Tailscale or a relay)"), addr, err)
	}
	c := tls.Client(raw, &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS13, // read, not trusted: the proof binds to it
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) > 0 {
				fp = fingerprint(cs.PeerCertificates[0].Raw)
			}
			return nil
		}})
	err = c.HandshakeContext(dctx)
	c.Close()
	if err != nil || fp == "" {
		return Info{}, fmt.Errorf(i18n.S("%s 上不是 Gerdr（或者版本太旧）：%v", "%s isn't a Gerdr (or too old): %v"), addr, err)
	}
	return m.AddNearby(ctx, Nearby{FP: fp, Addr: addr}, code, name)
}

// SplitTyped: an invite typed by hand as one line, "<address> <code>" ("10.20.95.117 DPK4-NH5K"; a comma, slash or
// several spaces between them too), as the invite dialog shows it. Not a gerdr:// link.
func SplitTyped(s string) (addr, code string, ok bool) {
	s = strings.TrimSpace(s)
	if s == "" || strings.Contains(s, "://") {
		return "", "", false
	}
	f := strings.FieldsFunc(s, func(r rune) bool { return r == ' ' || r == '\t' || r == ',' || r == '/' || r == '，' })
	if len(f) < 2 {
		return "", "", false
	}
	return f[0], strings.Join(f[1:], ""), true
}
