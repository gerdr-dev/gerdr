// Package gconnect is Gerdr Connect for the phone Apps (docs/dev/CONNECT.md "Phones"), built with gomobile into an
// Android .aar and an iOS .xcframework (`make gconnect-android` / `make gconnect-ios`).
//
// The App signs in with Google like a computer does (kind "app"), lists the account's computers, pairs with one by
// the 8-digit code its screen shows (the same PAKE as consoles: internal/connectpair) and gets back the computer's
// phone pairing link, the same gerdr://…?pair=… link its QR code holds, plus connect=<device>. From there the App
// treats the computer as any pinned server (docs/dev/MULTIHOST.md "Phones without a domain"): its in-App proxy
// (LanRoute on Android, the WebKit proxy on iOS) sends the WebView's TLS for that computer to a local port of
// [Node.Forward], which carries it through Connect to the computer's peer port. The WebView's TLS is checked against
// the pinned certificate end to end; this package only moves bytes.
//
// Only types gomobile can bind are exported: strings, ints, bools, errors, and *Node.
package gconnect

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/zbysir/dialhome/connect"

	"github.com/gerdr-dev/gerdr/internal/connectpair"
)

// DefaultServer is the hosted control plane, same as the computers' default (config.DefaultConnectServer).
const DefaultServer = "https://connect.gerdr.dev"

// Node is the App's Connect device: its identity lives in dir (connect.json, connect.key).
type Node struct {
	dir, server, name string

	mu       sync.Mutex
	client   *connect.Client
	login    context.CancelFunc
	loginErr string
	loginOK  chan struct{}
	forwards map[string]*forward
	onPath   PathListener
}

// NewNode: dir is a private directory of the App's; server "" is DefaultServer; name is what the account's other
// devices see this phone as.
func NewNode(dir, server, name string) *Node {
	if server == "" {
		server = DefaultServer
	}
	return &Node{dir: dir, server: strings.TrimRight(server, "/"), name: name, forwards: map[string]*forward{}}
}

// SignedIn: an identity is on disk.
func (n *Node) SignedIn() bool {
	_, ok := connect.LoadIdentity(n.dir)
	return ok
}

// Logger takes the lines of Go's log.
type Logger interface{ Log(line string) }

// SetLogger sends Go's log to l as well as where gomobile puts it (logcat, os_log), which keeps it for minutes only on a
// busy phone. Call it once, before the Node starts.
func SetLogger(l Logger) { log.SetOutput(io.MultiWriter(log.Writer(), logWriter{l})) }

// PathListener is told that [Node.Path] of a device may have changed: a session came up, or moved to a faster relay
// while in use, which no connection of the App's tells.
type PathListener interface{ PathChanged(device string) }

// SetPathListener: call it before Start.
func (n *Node) SetPathListener(l PathListener) {
	n.mu.Lock()
	n.onPath = l
	n.mu.Unlock()
}

type logWriter struct{ l Logger }

func (w logWriter) Write(b []byte) (int, error) {
	w.l.Log(string(b))
	return len(b), nil
}

// LoginStart begins signing in and returns the address to open in a browser (a Custom Tab /
// ASWebAuthenticationSession: Google refuses embedded WebViews). The browser comes back to a loopback port this
// Node listens on; [Node.LoginWait] returns once that happened. Starting again cancels the one before.
func (n *Node) LoginStart() (string, error) {
	n.mu.Lock()
	if n.login != nil {
		n.login()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	done := make(chan struct{})
	n.login, n.loginErr, n.loginOK = cancel, "", done
	n.mu.Unlock()
	urlc := make(chan string, 1)
	errc := make(chan error, 1)
	go func() {
		defer cancel()
		_, err := connect.Login(ctx, connect.LoginConfig{Server: n.server, Dir: n.dir, Name: n.name, Kind: connect.KindApp},
			func(u string) error { urlc <- u; return nil })
		n.mu.Lock()
		if err != nil {
			n.loginErr = err.Error()
		}
		n.mu.Unlock()
		if err == nil {
			n.Stop()
			_ = n.Start()
		}
		close(done)
		errc <- err
	}()
	select {
	case u := <-urlc:
		return u, nil
	case err := <-errc:
		return "", err
	}
}

// LoginWait blocks until the sign-in LoginStart began finishes (nil) or fails, or timeoutMs passes.
func (n *Node) LoginWait(timeoutMs int) error {
	n.mu.Lock()
	done := n.loginOK
	n.mu.Unlock()
	if done == nil {
		return errors.New("no sign-in in progress")
	}
	select {
	case <-done:
	case <-time.After(time.Duration(timeoutMs) * time.Millisecond):
		return errors.New("timed out")
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.loginErr != "" {
		return errors.New(n.loginErr)
	}
	return nil
}

// LoginCancel drops a sign-in in progress (the person closed the browser).
func (n *Node) LoginCancel() {
	n.mu.Lock()
	if n.login != nil {
		n.login()
	}
	n.mu.Unlock()
}

// Start connects to the control plane when signed in (and keeps reconnecting until Stop). Without an identity it
// does nothing.
func (n *Node) Start() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.client != nil {
		return nil
	}
	if _, ok := connect.LoadIdentity(n.dir); !ok {
		return nil
	}
	// Logf: gomobile sends Go's log to logcat (tag GoLog), where `adb logcat` shows why a session took long
	c, err := connect.Start(connect.Config{Dir: n.dir, Logf: log.Printf, OnPath: n.pathChanged})
	if err != nil {
		return err
	}
	n.client = c
	return nil
}

func (n *Node) pathChanged(device string) {
	n.mu.Lock()
	l := n.onPath
	n.mu.Unlock()
	log.Printf("connect: path to %s: %s", device, n.Path(device))
	if l != nil {
		l.PathChanged(device)
	}
}

// Stop disconnects and closes every forward.
func (n *Node) Stop() {
	n.mu.Lock()
	c := n.client
	n.client = nil
	fs := n.forwards
	n.forwards = map[string]*forward{}
	n.mu.Unlock()
	for _, f := range fs {
		f.ln.Close()
	}
	if c != nil {
		c.Close()
	}
}

// Logout signs this phone out; remove also deletes it from the account (asked of the control plane first). When that
// can't be asked (offline, or another device already removed this one, after which the client never reconnects) it
// still signs out here: failing would leave no way out of the account, nor to sign in again.
func (n *Node) Logout(remove bool) error {
	n.mu.Lock()
	c := n.client
	n.mu.Unlock()
	if remove && c != nil {
		if err := c.Remove(c.Identity().Device); err != nil {
			log.Printf("connect: signing out without removing this phone from the account: %v", err)
		} else {
			time.Sleep(300 * time.Millisecond) // let the frame go out before the socket closes
		}
	}
	n.Stop()
	return connect.Logout(n.dir)
}

// Status is JSON: {signedIn, email, device, connected, error, devices: [{id, name, kind, online, self}], paths:
// {device: see Path}}.
func (n *Node) Status() string {
	n.mu.Lock()
	c := n.client
	fs := make([]string, 0, len(n.forwards))
	for d := range n.forwards {
		fs = append(fs, d)
	}
	loginErr := n.loginErr
	n.mu.Unlock()
	out := map[string]any{"signedIn": n.SignedIn(), "devices": []connect.DeviceInfo{}, "loginErr": loginErr}
	if id, ok := connect.LoadIdentity(n.dir); ok {
		out["email"], out["device"] = id.Email, id.Device
	}
	if c != nil {
		st := c.Status()
		out["connected"], out["error"] = st.Connected, st.Error
		if st.Devices != nil {
			out["devices"] = st.Devices
		}
		paths := map[string]string{}
		for _, d := range fs {
			if p := n.Path(d); p != "" {
				paths[d] = p
			}
		}
		out["paths"] = paths
	}
	b, _ := json.Marshal(out)
	return string(b)
}

func (n *Node) clientOrErr() (*connect.Client, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.client == nil {
		return nil, errors.New("not signed in to Gerdr Connect")
	}
	return n.client, nil
}

// Pair runs the pairing exchange with a computer of the account, by the code its screen shows, and returns its
// phone pairing link (gerdr://…?pair=…&fp=…&connect=<device>) for the App's usual link handling.
func (n *Node) Pair(device, code string, timeoutMs int) (string, error) {
	c, err := n.clientOrErr()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()
	link, err := connectpair.Pair(ctx, c, c.Identity().Device, device, code, n.name)
	if err != nil {
		return "", err
	}
	s := string(link)
	if !strings.HasPrefix(s, "gerdr://") || !strings.Contains(s, "pair=") || !strings.Contains(s, "connect="+device) {
		return "", errors.New("unexpected answer from the computer (is it a Gerdr new enough to pair phones through Connect?)")
	}
	return s, nil
}

// Reach makes sure a session to device is up (hole punched or relayed), waiting up to timeoutMs. The App calls it
// before handing a connection to [Node.Forward]'s port: connecting to a local port always succeeds, so only this
// tells whether the computer can be reached and the App should try something else.
func (n *Node) Reach(device string, timeoutMs int) error {
	c, err := n.clientOrErr()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()
	// Right after the App starts the node is still connecting to the control plane, and the session's signalling
	// goes through it
	start := time.Now()
	if err := c.Ready(ctx); err != nil {
		log.Printf("connect: reach %s: control plane not ready after %v: %v", device, time.Since(start), err)
		return err
	}
	ready := time.Since(start)
	err = c.Reach(ctx, device)
	// How long each part took and where it ended up: the one line to read when the App is slow to connect
	log.Printf("connect: reach %s: control plane %v, session %v, path %q, err %v", device, ready, time.Since(start)-ready, n.Path(device), err)
	return err
}

// Forward returns a loopback port (127.0.0.1) whose every connection is carried through Connect to device's peer
// port, byte for byte. One port per device, kept until Stop.
func (n *Node) Forward(device string) (int, error) { return n.ForwardAt(device, 0) }

// ForwardAt is Forward on port when it is free (0 or taken: any port). For a WebView that opens the port itself
// as its origin (iOS before 17 and the Simulator, without WebKit's proxy): the same port every launch keeps the
// same origin, and with it the sign-in cookie.
func (n *Node) ForwardAt(device string, port int) (int, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.client == nil {
		return 0, errors.New("not signed in to Gerdr Connect")
	}
	if f := n.forwards[device]; f != nil {
		return f.port, nil
	}
	var ln net.Listener
	var err error
	if port > 0 && port < 65536 {
		ln, err = net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	}
	if ln == nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return 0, err
	}
	f := &forward{ln: ln, port: ln.Addr().(*net.TCPAddr).Port}
	n.forwards[device] = f
	go n.serve(f, f.ln, n.client, device)
	return f.port, nil
}

// Resume is for an App back from being suspended: iOS may have taken the listening sockets away meanwhile, and the
// ports [Node.Forward] gave out would refuse every connection from then on. Listens again on the same ports (a WebView
// may have one as its origin); connections already open are left alone. Then as NetworkChanged.
func (n *Node) Resume() {
	n.mu.Lock()
	for device, f := range n.forwards {
		f.ln.Close()
		ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(f.port)))
		if err != nil {
			log.Printf("connect: port %d didn't come back: %v", f.port, err)
			delete(n.forwards, device) // the next Forward opens another
			continue
		}
		f.ln = ln
		go n.serve(f, ln, n.client, device)
	}
	n.mu.Unlock()
	n.NetworkChanged()
}

// Path is how the session to device goes now: "direct", "relay:" and which one ("server", the Connect server's;
// "cloudflare" / "turn", the person's own), "relay" when the computer is too old to say, or "" (none).
func (n *Node) Path(device string) string {
	c, err := n.clientOrErr()
	if err != nil {
		return ""
	}
	p := c.Path(device)
	if r := c.Relay(device); p == "relay" && r != "" {
		p += ":" + r
	}
	return p
}

// NetworkChanged tells the Connect client that the phone switched networks (Wi-Fi / cellular), so it probes its
// control-plane WebSocket right away and reconnects within seconds instead of waiting for a 75s read timeout.
func (n *Node) NetworkChanged() {
	n.mu.Lock()
	c := n.client
	n.mu.Unlock()
	if c != nil {
		c.NetworkChanged()
	}
}

type forward struct {
	ln   net.Listener
	port int
}

func (n *Node) serve(f *forward, ln net.Listener, c *connect.Client, device string) {
	for {
		down, err := ln.Accept()
		if err != nil {
			// Not closed by Stop / Resume but dead by itself: forget it, or Forward keeps handing out a dead port
			n.mu.Lock()
			if n.forwards[device] == f && f.ln == ln {
				delete(n.forwards, device)
			}
			n.mu.Unlock()
			ln.Close()
			return
		}
		go func() {
			defer down.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			up, err := c.Dial(ctx, device)
			cancel()
			if err != nil {
				return
			}
			defer up.Close()
			done := make(chan struct{}, 2)
			go func() { _, _ = io.Copy(up, down); done <- struct{}{} }()
			go func() { _, _ = io.Copy(down, up); done <- struct{}{} }()
			<-done
		}()
	}
}
