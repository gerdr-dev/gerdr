package peer

import (
	"slices"
	"testing"
)

// A host reached through Gerdr Connect must not count as "direct again": that probe went through Connect and closed
// the Connect connections in use every 30 s.
func TestDirectAddrs(t *testing.T) {
	got := directAddrs([]string{"192.168.1.5:7443", "connect:abcdefgh12", "home@relay.example:443", "10.0.0.2:7443"})
	if want := []string{"192.168.1.5:7443", "10.0.0.2:7443"}; !slices.Equal(got, want) {
		t.Fatalf("directAddrs = %v, want %v", got, want)
	}
	if got := directAddrs([]string{"connect:abcdefgh12"}); len(got) != 0 {
		t.Fatalf("a Connect-only host has no direct address, got %v", got)
	}
}
