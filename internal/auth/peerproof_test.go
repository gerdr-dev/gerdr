package auth

import (
	"testing"
	"time"
)

func TestPeerProof(t *testing.T) {
	s, err := New(Config{Dir: t.TempDir(), TTL: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	if s.HasLivePeerCode() {
		t.Fatal("no code yet")
	}
	code, _ := s.MintPeerCodeFor("fp-real")
	if !s.HasLivePeerCode() {
		t.Fatal("code not live")
	}
	nonce := "0123456789abcdef0123"
	// Bound to another certificate (a look-alike's): refused, and the code stays usable
	if _, _, err := s.RedeemPeerProof(nonce, PeerProof(PeerProofKey(code, "fp-fake"), nonce), "c", "1.2.3.4"); err == nil {
		t.Fatal("proof for another certificate accepted")
	}
	// Typed with dashes / lower case: the same key
	typed := code[:4] + "-" + code[4:]
	d, tok, err := s.RedeemPeerProof(nonce, PeerProof(PeerProofKey(typed, "fp-real"), nonce), "console", "1.2.3.4")
	if err != nil || tok == "" || !d.Peer {
		t.Fatalf("redeem: %v %+v", err, d)
	}
	// Used once
	if _, _, err := s.RedeemPeerProof(nonce, PeerProof(PeerProofKey(code, "fp-real"), nonce), "c", "1.2.3.4"); err == nil {
		t.Fatal("used twice")
	}
	// A code minted without fp can't be redeemed by proof
	c2, _ := s.MintPeerCode()
	if _, _, err := s.RedeemPeerProof(nonce, PeerProof(PeerProofKey(c2, ""), nonce), "c", "1.2.3.4"); err == nil {
		t.Fatal("plain peer code redeemed by proof")
	}
}

// A lent device (a code with a validity): temporary until then, not renewed, and binding a passkey or an App key
// doesn't keep it. DropCode voids a code before use.
func TestLentDevice(t *testing.T) {
	s, err := New(Config{Dir: t.TempDir(), TTL: 90 * 24 * time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	code, _ := s.MintCodeFor(24 * time.Hour)
	d, _, err := s.Redeem(code, "phone", "1.2.3.4")
	if err != nil || !d.Temp || !d.Fixed || d.Expires.Sub(time.Now()) > 24*time.Hour+time.Minute {
		t.Fatalf("lent device: %v %+v", err, d)
	}
	s.MarkVerified(d.ID)
	if !d.Temp || d.Expires.Sub(time.Now()) > 24*time.Hour+time.Minute {
		t.Fatalf("a passkey kept a lent device: %+v", d)
	}
	// An ordinary code pairs an ordinary device (PairTTL 0)
	c2, _ := s.MintCode()
	if d2, _, err := s.Redeem(c2, "laptop", "1.2.3.4"); err != nil || d2.Temp {
		t.Fatalf("ordinary device: %v %+v", err, d2)
	}
	c3, _ := s.MintCodeFor(30 * time.Minute)
	s.DropCode(c3)
	if _, _, err := s.Redeem(c3, "x", "1.2.3.4"); err == nil {
		t.Fatal("a dropped code still pairs")
	}
}
