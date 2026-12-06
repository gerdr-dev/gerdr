package remote

// Gerdr Connect (docs/dev/CONNECT.md): sign in with Google, and computers of one account reach each other's peer
// port through NAT hole punching, or the connector's TURN relay when punching fails, without a domain, a relay of
// one's own or a shared network.
//
// The Google account only decides who may knock. Getting in is the peer port's own device credential, handed out
// by a pairing code typed by the person, exchanged as a PAKE (CPace) through the control plane's mailbox: neither
// the control plane nor the connector sees the code or anything it could be guessed from offline, and each guess
// costs a live exchange with this computer, which allows pairAttempts per code. The person's call (2026-12-06):
// every new device pairs once, so a compromised control plane or Google account doesn't open any computer.
//
// Named "cloud" inside this package: Service.Connect already means joining a dialhome relay for remote access.

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"filippo.io/cpace"
	"github.com/zbysir/dialhome/connect"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

const (
	cloudPairKind = "gerdr-pair"         // mailbox request kind of the PAKE
	cloudPairAD   = "gerdr-connect-pair/1"
	pairCodeTTL   = 5 * time.Minute
	pairAttempts  = 5 // live guesses a code allows before it is dropped
	loginTimeout  = 10 * time.Minute
)

// cloudState is what connect.go keeps on Service, under s.mu.
type cloudState struct {
	client *connect.Client
	hs     *http.Server
	err    string
	// login in progress
	loginCancel context.CancelFunc
	loginURL    string
	loginErr    string
	// the pairing code shown on this computer
	code     string
	codeExp  time.Time
	attempts int
	peerCode string // the peer port code the PAKE hands out, minted with the first guess
}

func (s *Service) cloudDir() string { return filepath.Join(s.Dir, "connect") }

// cloudDevice: this computer's Connect device id, "" when not signed in.
func (s *Service) cloudDevice() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cloud.client == nil {
		return ""
	}
	return s.cloud.client.Identity().Device
}

// CloudDeviceID: this computer's Connect device id, "" when not signed in.
func (s *Service) CloudDeviceID() string { return s.cloudDevice() }

// startCloud connects to the Connect server when signed in. Called from Start and after a sign-in.
func (s *Service) startCloud() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.startCloudLocked()
}

func (s *Service) startCloudLocked() {
	if s.cloud.client != nil || s.h == nil {
		return
	}
	if _, ok := connect.LoadIdentity(s.cloudDir()); !ok {
		return
	}
	if err := s.peerServingLocked(); err != nil {
		s.cloud.err = err.Error()
		return
	}
	c, err := connect.Start(connect.Config{Dir: s.cloudDir(), Serve: true,
		Logf: func(f string, a ...any) { s.log.Info(fmt.Sprintf(f, a...)) }})
	if err != nil {
		s.cloud.err = err.Error()
		return
	}
	c.Handle(cloudPairKind, s.cloudPairHandler)
	hs := &http.Server{Handler: s.peerH, ReadHeaderTimeout: 10 * time.Second}
	s.cloud.client, s.cloud.hs, s.cloud.err = c, hs, ""
	ln := tls.NewListener(c.Listener(), s.peerTLS)
	go func() {
		if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
			s.log.Warn("connect: serving", "err", err)
		}
	}()
	if s.OnCloudChange != nil {
		c.OnChange(s.OnCloudChange)
	}
}

func (s *Service) stopCloudLocked() {
	if s.cloud.hs != nil {
		_ = s.cloud.hs.Close()
		s.cloud.hs = nil
	}
	if s.cloud.client != nil {
		_ = s.cloud.client.Close()
		s.cloud.client = nil
	}
}

// CloudDial opens a stream to a device of the account (the console side; peer.Manager.ConnectDial).
func (s *Service) CloudDial(ctx context.Context, device string) (net.Conn, error) {
	s.mu.Lock()
	c := s.cloud.client
	s.mu.Unlock()
	if c == nil {
		return nil, errors.New(i18n.S("没登录 Gerdr Connect", "not signed in to Gerdr Connect"))
	}
	return c.Dial(ctx, device)
}

// CloudStatus is what Settings and `gerdr connect status` show.
type CloudStatus struct {
	Server    string               `json:"server"`
	SignedIn  bool                 `json:"signedIn"`
	Email     string               `json:"email,omitempty"`
	Device    string               `json:"device,omitempty"`
	Connected bool                 `json:"connected"`
	Error     string               `json:"error,omitempty"`
	Devices   []connect.DeviceInfo `json:"devices"`
	// Paths: how each device with a live session is reached ("direct" / "relay").
	Paths     map[string]string `json:"paths,omitempty"`
	LoggingIn bool              `json:"loggingIn,omitempty"`
	LoginURL  string            `json:"loginURL,omitempty"`
	LoginErr  string            `json:"loginErr,omitempty"`
	// Code: the pairing code on show, and when it lapses.
	Code        string     `json:"code,omitempty"`
	CodeExpires *time.Time `json:"codeExpires,omitempty"`
}

func (s *Service) CloudStatus() CloudStatus {
	s.mu.Lock()
	c, st := s.cloud.client, s.cloud
	s.mu.Unlock()
	out := CloudStatus{Server: config.ConnectServer(), Error: st.err, LoggingIn: st.loginCancel != nil,
		LoginURL: st.loginURL, LoginErr: st.loginErr, Devices: []connect.DeviceInfo{}}
	if id, ok := connect.LoadIdentity(s.cloudDir()); ok {
		out.SignedIn, out.Server, out.Email, out.Device = true, id.Server, id.Email, id.Device
	}
	if c != nil {
		cs := c.Status()
		out.Connected, out.Email = cs.Connected, cs.Email
		if cs.Error != "" && !cs.Connected {
			out.Error = cs.Error
		}
		out.Devices = cs.Devices
		for _, d := range cs.Devices {
			if p := c.Path(d.ID); p != "" {
				if out.Paths == nil {
					out.Paths = map[string]string{}
				}
				out.Paths[d.ID] = p
			}
		}
	}
	if st.code != "" && time.Now().Before(st.codeExp) {
		exp := st.codeExp
		out.Code, out.CodeExpires = st.code, &exp
	}
	return out
}

// CloudLogin starts signing this computer in and returns the address to open in a browser. The sign-in finishes
// in the background (the browser comes back to a loopback port); CloudStatus says when.
func (s *Service) CloudLogin(server string) (string, error) {
	if server == "" {
		server = config.ConnectServer()
	}
	name, _ := os.Hostname()
	name = strings.TrimSuffix(name, ".local")
	ctx, cancel := context.WithTimeout(context.Background(), loginTimeout)
	s.mu.Lock()
	if s.cloud.loginCancel != nil {
		s.cloud.loginCancel()
	}
	s.cloud.loginCancel, s.cloud.loginURL, s.cloud.loginErr = cancel, "", ""
	s.mu.Unlock()
	urlc := make(chan string, 1)
	errc := make(chan error, 1)
	go func() {
		defer cancel()
		_, err := connect.Login(ctx, connect.LoginConfig{Server: server, Dir: s.cloudDir(), Name: name, Kind: connect.KindHost},
			func(u string) error { urlc <- u; return nil })
		s.mu.Lock()
		if s.cloud.loginCancel != nil && ctx.Err() != context.Canceled {
			s.cloud.loginCancel, s.cloud.loginURL = nil, ""
			if err != nil {
				s.cloud.loginErr = err.Error()
			}
		}
		if err == nil {
			s.stopCloudLocked() // signed in again (maybe another account): reconnect with the new identity
			s.startCloudLocked()
		}
		s.mu.Unlock()
		if s.OnCloudChange != nil {
			s.OnCloudChange()
		}
		errc <- err
	}()
	select {
	case u := <-urlc:
		s.mu.Lock()
		s.cloud.loginURL = u
		s.mu.Unlock()
		return u, nil
	case err := <-errc:
		return "", err
	}
}

// CloudLogout signs this computer out. remove: also delete it from the account (other devices stop seeing it);
// else it only disconnects, and signing in again keeps its device id and the pairings made with it.
func (s *Service) CloudLogout(remove bool) error {
	s.mu.Lock()
	c := s.cloud.client
	if s.cloud.loginCancel != nil {
		s.cloud.loginCancel()
		s.cloud.loginCancel = nil
	}
	s.mu.Unlock()
	if remove && c != nil {
		if err := c.Remove(c.Identity().Device); err != nil {
			return err
		}
		time.Sleep(300 * time.Millisecond) // let the frame go out before the socket closes
	}
	s.mu.Lock()
	s.stopCloudLocked()
	s.cloud.code, s.cloud.peerCode, s.cloud.err = "", "", ""
	s.mu.Unlock()
	return connect.Logout(s.cloudDir())
}

// CloudRemoveDevice deletes another device from the account.
func (s *Service) CloudRemoveDevice(id string) error {
	s.mu.Lock()
	c := s.cloud.client
	s.mu.Unlock()
	if c == nil {
		return errors.New(i18n.S("没登录 Gerdr Connect", "not signed in to Gerdr Connect"))
	}
	return c.Remove(id)
}

// CloudPairCode mints the code a person types on the other computer (local only). A new one voids the previous.
func (s *Service) CloudPairCode() (string, time.Time, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cloud.client == nil {
		return "", time.Time{}, errors.New(i18n.S("先登录 Gerdr Connect", "Sign in to Gerdr Connect first"))
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", time.Time{}, err
	}
	s.cloud.code = fmt.Sprintf("%06d", n.Int64())
	s.cloud.codeExp = time.Now().Add(pairCodeTTL)
	s.cloud.attempts, s.cloud.peerCode = 0, ""
	return s.cloud.code, s.cloud.codeExp, nil
}

// CloudDropCode voids the code on show (the dialog was closed).
func (s *Service) CloudDropCode() {
	s.mu.Lock()
	s.cloud.code, s.cloud.peerCode = "", ""
	s.mu.Unlock()
}

type pairReq struct {
	A    []byte `json:"a"`
	Name string `json:"name"`
}

type pairResp struct {
	B   []byte `json:"b"`
	Box []byte `json:"box"`
}

func normalizePairCode(c string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, c)
}

// cloudPairHandler: the host side of the PAKE. Every exchange counts as a guess, since this side can't tell a
// right one from a wrong one (only the console can open the box); pairAttempts of them drop the code.
func (s *Service) cloudPairHandler(_ context.Context, from string, data json.RawMessage) (any, error) {
	var req pairReq
	if err := json.Unmarshal(data, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	c := s.cloud.client
	if c == nil || s.cloud.code == "" || time.Now().After(s.cloud.codeExp) {
		s.mu.Unlock()
		return nil, errors.New(i18n.S("那台电脑上没有在显示配对码：在它的「设置 → 远程访问 → Gerdr Connect」里点「显示配对码」（或者 `gerdr connect code`）",
			"That computer isn't showing a pairing code: on it, Settings → Remote access → Gerdr Connect → Show a pairing code (or `gerdr connect code`)"))
	}
	s.cloud.attempts++
	code := s.cloud.code
	if s.cloud.attempts >= pairAttempts {
		s.cloud.code = "" // this was the last guess the code allows
	}
	if s.cloud.peerCode == "" {
		s.cloud.peerCode, _ = s.Auth.MintPeerCode()
	}
	peerCode := s.cloud.peerCode
	fp := s.peerFP
	self := c.Identity().Device
	s.mu.Unlock()

	b, key, err := cpace.Exchange(code, cpace.NewContextInfo(from, self, []byte(cloudPairAD)), req.A)
	if err != nil {
		return nil, err
	}
	name, _ := os.Hostname()
	inv := PeerInvite{Addrs: s.PeerAddrs(), FP: fp, Name: strings.TrimSuffix(name, ".local"), Connect: self}
	inv.Relay, inv.SNI = s.peerRelayAddr()
	if s.Config().Enabled() {
		inv.Remote = s.URL()
	}
	box, err := sealPair(key, []byte(inv.String(peerCode)))
	if err != nil {
		return nil, err
	}
	s.log.Info("connect: pairing exchange", "from", from, "name", req.Name)
	return pairResp{B: b, Box: box}, nil
}

// CloudPair is the console side: run the PAKE with the code the person typed, and return the host's invite it
// sends back (the same gerdr:// invite as a pasted one, with its Connect device id), for peer.Manager.Add.
func (s *Service) CloudPair(ctx context.Context, device, code string) (string, error) {
	code = normalizePairCode(code)
	if len(code) != 6 {
		return "", errors.New(i18n.S("配对码是 6 位数字", "The pairing code is 6 digits"))
	}
	s.mu.Lock()
	c := s.cloud.client
	s.mu.Unlock()
	if c == nil {
		return "", errors.New(i18n.S("先登录 Gerdr Connect", "Sign in to Gerdr Connect first"))
	}
	self := c.Identity().Device
	a, st, err := cpace.Start(code, cpace.NewContextInfo(self, device, []byte(cloudPairAD)))
	if err != nil {
		return "", err
	}
	name, _ := os.Hostname()
	var resp pairResp
	if err := c.Request(ctx, device, cloudPairKind, pairReq{A: a, Name: strings.TrimSuffix(name, ".local")}, &resp); err != nil {
		return "", err
	}
	key, err := st.Finish(resp.B)
	if err != nil {
		return "", err
	}
	inv, err := openPair(key, resp.Box)
	if err != nil {
		return "", errors.New(i18n.S("配对码不对（或者已经过期）", "Wrong pairing code (or it expired)"))
	}
	if !strings.HasPrefix(string(inv), "gerdr://") || !strings.Contains(string(inv), "connect="+device) {
		return "", errors.New("unexpected answer from the other computer")
	}
	return string(inv), nil
}

func pairAEAD(key []byte) (cipher.AEAD, error) {
	k, err := hkdf.Key(sha256.New, key, nil, cloudPairAD+" box", 32)
	if err != nil {
		return nil, err
	}
	blk, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(blk)
}

func sealPair(key, plain []byte) ([]byte, error) {
	a, err := pairAEAD(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, a.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return a.Seal(nonce, nonce, plain, nil), nil
}

func openPair(key, box []byte) ([]byte, error) {
	a, err := pairAEAD(key)
	if err != nil {
		return nil, err
	}
	if len(box) < a.NonceSize() {
		return nil, errors.New("short box")
	}
	return a.Open(nil, box[:a.NonceSize()], box[a.NonceSize():], nil)
}
