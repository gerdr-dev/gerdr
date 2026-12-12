package server

import (
	"net/http"
	"net/http/httptest"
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

func TestRemotePanelFramePolicy(t *testing.T) {
	s, _, _ := remoteServer(t)
	main := httptest.NewRequest("GET", "https://"+testHost+"/", nil)
	if got := s.pagePolicy(main, ""); strings.Contains(got, testHost) {
		t.Fatal("local caller got remote frames")
	}
	for _, domain := range []string{"", testHost, "wrong.example.com", testHost + "; script-src https:"} {
		s.ports.Domain = func() string { return domain }
		RemoteHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			policy := s.pagePolicy(r, "'nonce-test'")
			if strings.Contains(policy, "gerdr.localhost") || strings.Contains(policy, "https://*.") != (domain == testHost) || !strings.Contains(policy, "connect-src 'self';") {
				t.Error(policy)
			}
		})).ServeHTTP(httptest.NewRecorder(), main)
	}
}
