package server

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestVoiceRepliesStayWithActiveSession(t *testing.T) {
	s := &Server{Hub: reportHub(t)}
	mux := http.NewServeMux()
	s.sessionRoutes(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	get := func(id string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/sessions/"+id+"/voice-replies", nil)
		if err != nil {
			t.Fatal(err)
		}
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	post := func(id string) int {
		t.Helper()
		r, err := http.Post(srv.URL+"/api/sessions/"+id+"/voice-replies", "application/json", strings.NewReader(`{"text":"Finished","final":true}`))
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		return r.StatusCode
	}

	call := get("w1")
	defer call.Body.Close()
	if call.StatusCode != http.StatusOK {
		t.Fatalf("open call: %d", call.StatusCode)
	}
	second := get("w1")
	second.Body.Close()
	if second.StatusCode != http.StatusConflict {
		t.Fatalf("second listener: %d", second.StatusCode)
	}
	if got := post("w2"); got != http.StatusBadRequest {
		t.Fatalf("unrelated session's update: %d", got)
	}
	if got := post("w1"); got != http.StatusOK {
		t.Fatalf("active session's update: %d", got)
	}
	line, err := bufio.NewReader(call.Body).ReadString('\n')
	if err != nil || line != "data: {\"text\":\"Finished\",\"final\":true}\n" {
		t.Fatalf("spoken update: %q (%v)", line, err)
	}
}
