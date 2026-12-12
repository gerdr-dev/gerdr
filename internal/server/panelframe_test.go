package server

import (
	"strings"
	"testing"
)

func TestPanelFramePolicy(t *testing.T) {
	for _, script := range []string{"", "'nonce-abc'"} {
		rules := map[string]string{}
		for _, rule := range strings.Split(cspWith(script), ";") {
			key, value, _ := strings.Cut(strings.TrimSpace(rule), " ")
			rules[key] = value
		}
		for k, want := range map[string]string{"frame-src": "'self' http://*.gerdr.localhost:*", "connect-src": "'self'", "frame-ancestors": "'none'", "default-src": "'self'"} {
			if rules[k] != want {
				t.Errorf("%s = %q, want %q", k, rules[k], want)
			}
		}
	}
}
