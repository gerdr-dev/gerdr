package gconnect

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// signedIn: a node with an identity whose control plane never answers.
func signedIn(t *testing.T) *Node {
	t.Helper()
	dir := t.TempDir()
	n := NewNode(dir, "http://127.0.0.1:1", "phone")
	if _, err := n.LoginStart(); err != nil { // makes the key
		t.Fatal(err)
	}
	n.LoginCancel()
	if err := os.WriteFile(filepath.Join(dir, "connect.json"), []byte(`{"server":"http://127.0.0.1:1","device":"me"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(n.Stop)
	return n
}

func accepts(port int) bool {
	c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), time.Second)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func (n *Node) killListener(device string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.forwards[device].ln.Close()
}

// iOS takes a suspended App's listening sockets away; the port must work again, and be the same one.
func TestForwardAfterSuspend(t *testing.T) {
	n := signedIn(t)
	port, err := n.Forward("mac")
	if err != nil {
		t.Fatal(err)
	}
	n.killListener("mac")
	n.Resume()
	if p, _ := n.Forward("mac"); p != port || !accepts(p) {
		t.Fatalf("after Resume: port %d (was %d), accepts %v", p, port, accepts(p))
	}
	n.Resume() // with the listener alive
	if !accepts(port) {
		t.Fatal("Resume broke a live port")
	}
	// Without a Resume: a dead listener is noticed and replaced
	n.killListener("mac")
	for i := 0; ; i++ {
		if p, err := n.Forward("mac"); err == nil && accepts(p) {
			break
		}
		if i > 100 {
			t.Fatal("still handing out a dead port")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestLogoutOffline(t *testing.T) {
	n := signedIn(t)
	if err := n.Logout(true); err != nil || n.SignedIn() {
		t.Fatalf("err %v, signed in %v", err, n.SignedIn())
	}
}
