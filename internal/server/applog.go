package server

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// The Android App's own log, sent by the person from its settings (docs/dev/ANDROID.md "The App's log"). When Connect
// fails, the phone's half of why is only there, and reading it took a cable. Kept as plain files, one per sending, so
// an agent reads them like any other log.

const (
	appLogMax  = 8 << 20 // the App keeps two files of 2 MB
	appLogKeep = 20
)

func (s *Server) appLogDir() string { return filepath.Join(s.Dir, "logs", "phone") }

// appLog takes {data, version}: data is the log, gzipped, in base64.
func (s *Server) appLog(w http.ResponseWriter, r *http.Request) {
	id := s.myDevice(r)
	if id == "" {
		httpError(w, http.StatusConflict, i18n.S("只有配过对的手机用得上", "Only for a paired phone"))
		return
	}
	var in struct{ Data, Version string }
	r.Body = http.MaxBytesReader(w, r.Body, appLogMax)
	if err := decode(r, &in); err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	text, err := unpackLog(in.Data)
	if err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	now := time.Now()
	head := fmt.Sprintf("# App %.40q, device %s, sent %s (this computer's clock)\n", in.Version, id, now.Format(time.RFC3339))
	p := filepath.Join(s.appLogDir(), now.Format("20060102-150405.000")+"-"+id+".log")
	if err = os.MkdirAll(s.appLogDir(), 0o700); err == nil {
		err = os.WriteFile(p, append([]byte(head), text...), 0o600)
	}
	if err != nil {
		_ = os.Remove(p) // a full disk leaves half of one
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.pruneAppLogs()
	writeJSON(w, map[string]any{"path": p})
}

func unpackLog(data string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, err
	}
	z, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	text, err := io.ReadAll(io.LimitReader(z, appLogMax+1))
	if err == nil && len(text) > appLogMax {
		err = fmt.Errorf("log over %d MB", appLogMax>>20)
	}
	return text, err
}

// pruneAppLogs keeps the newest; the names start with the time.
func (s *Server) pruneAppLogs() {
	all, _ := filepath.Glob(filepath.Join(s.appLogDir(), "*.log"))
	sort.Strings(all)
	for len(all) > appLogKeep {
		_ = os.Remove(all[0])
		all = all[1:]
	}
}
