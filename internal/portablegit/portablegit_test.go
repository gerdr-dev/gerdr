package portablegit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDownload(t *testing.T) {
	body := []byte("a program")
	h := sha256.Sum256(body)
	good := hex.EncodeToString(h[:])
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.Write(body)
		case "/hang":
			w.Write(body[:3])
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	old := stalled
	stalled = 200 * time.Millisecond
	defer func() { stalled = old }()
	path := filepath.Join(t.TempDir(), "f")
	var got int64
	if err := download(context.Background(), srv.URL+"/ok", path, good, func(n int64) { got = n }); err != nil || got != int64(len(body)) {
		t.Fatal(err, got)
	}
	if b, _ := os.ReadFile(path); string(b) != string(body) {
		t.Fatalf("%q", b)
	}
	// another file under the same name, a missing one, one that stops coming: all must fail, so the next address is tried
	if download(context.Background(), srv.URL+"/ok", path, "00", func(int64) {}) == nil {
		t.Error("a wrong hash passed")
	}
	if download(context.Background(), srv.URL+"/none", path, good, func(int64) {}) == nil {
		t.Error("a 404 passed")
	}
	if download(context.Background(), srv.URL+"/hang", path, good, func(int64) {}) == nil {
		t.Error("a stalled download passed")
	}
}
