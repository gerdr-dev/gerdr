package server

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/auth"
)

func TestAppLog(t *testing.T) {
	s, lh, rh := remoteServerWithPasskey(t)
	s.Dir = t.TempDir()
	_, tok := s.Remote.Auth.NewDevice("Pixel GerdrApp/1", "203.0.113.9", "")
	phone := cookie(&http.Cookie{Name: auth.CookieName, Value: tok})
	pack := func(text []byte) *bytes.Reader {
		var buf bytes.Buffer
		z := gzip.NewWriter(&buf)
		_, _ = z.Write(text)
		_ = z.Close()
		b, _ := json.Marshal(map[string]string{"data": base64.StdEncoding.EncodeToString(buf.Bytes()), "version": "0.2.109"})
		return bytes.NewReader(b)
	}
	log := []byte("12-26 11:04:38.000 I/GoLog: connect: no path\n")

	if w := do(rh, "POST", "/api/app/log", pack(log), csrf); w.Code != 401 {
		t.Errorf("a phone that isn't paired: %d", w.Code)
	}
	if w := do(lh, "POST", "/api/app/log", pack(log), csrf, func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+s.Token) }); w.Code == 200 {
		t.Error("taken from the computer itself")
	}
	if w := do(rh, "POST", "/api/app/log", strings.NewReader(`{"data":"!"}`), phone, csrf); w.Code != 400 {
		t.Errorf("not a log: %d", w.Code)
	}
	if w := do(rh, "POST", "/api/app/log", pack(make([]byte, appLogMax+1)), phone, csrf); w.Code != 400 {
		t.Errorf("a small body that unpacks to too much: %d", w.Code)
	}

	dir := filepath.Join(s.Dir, "logs", "phone")
	_ = os.MkdirAll(dir, 0o700)
	for i := range appLogKeep {
		_ = os.WriteFile(filepath.Join(dir, fmt.Sprintf("20200101-0000%02d.000-old.log", i)), nil, 0o600)
	}
	w := do(rh, "POST", "/api/app/log", pack(log), phone, csrf)
	var out struct{ Path string }
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	got, err := os.ReadFile(out.Path)
	if w.Code != 200 || err != nil || !bytes.HasSuffix(got, log) || !strings.Contains(string(got), "0.2.109") {
		t.Fatalf("%d %s: %q %v", w.Code, w.Body, got, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.log")); len(left) != appLogKeep || strings.Contains(left[0], "000000") {
		t.Errorf("kept %d, oldest %s", len(left), left[0])
	}
}
