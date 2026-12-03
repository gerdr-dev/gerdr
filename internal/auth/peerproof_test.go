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
