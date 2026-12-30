package selfupdate

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
)

// Retries wait milliseconds here, not GitHub-sized seconds (a corrupted download is tried again too: truncation).
func TestMain(m *testing.M) {
	retryDelays = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	os.Exit(m.Run())
}

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"0.2.21", "0.2.20", true},
		{"0.2.20", "0.2.20", false},
		{"0.2.20-3-gabc1234", "0.2.20", true},        // a local build is ahead of the release it was built on
		{"0.2.21", "0.2.20-70-gabc1234-dirty", true}, // and behind the next one
		{"v0.2.20-3-gabc1234-dirty", "0.2.20", true}, // git describe's v is accepted
		{"0.1.0-dev", "0.0.1", false},                // not a release or a describe: never
		{"0.2.20", "0.2.20-3-gabc1234", false},
	} {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}

// fakeGerdr: a script that answers `gerdr version` like the real one.
func fakeGerdr(t *testing.T, path, version string) []byte {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake backend is a shell script")
	}
	b := []byte("#!/bin/sh\necho " + version + "\n")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o755); err != nil {
		t.Fatal(err)
	}
	return b
}

// feedServer serves update.json and the .br next to it, the way a release does.
func feedServer(t *testing.T, version string, payload []byte, corrupt bool) *httptest.Server {
	t.Helper()
	var packed bytes.Buffer
	w := brotli.NewWriter(&packed)
	_, _ = w.Write(payload)
	_ = w.Close()
	sum := sha256.Sum256(packed.Bytes())
	file := "gerdr-" + version + "-" + PlatKey() + ".br"
	body := packed.Bytes()
	if corrupt {
		body = append([]byte{}, body...)
		body[len(body)/2] ^= 0xff
	}
	feed, _ := json.Marshal(map[string]any{
		"version": version,
		"backend": map[string]any{PlatKey(): map[string]any{"file": file, "size": len(body), "sha256": hex.EncodeToString(sum[:])}},
	})
	mux := http.NewServeMux()
	mux.HandleFunc("/update.json", func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write(feed) })
	mux.HandleFunc("/"+file, func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write(body) })
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestCheckDownloadsAndPicksTheBackend(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "v0.2.20")
	newBin := []byte("#!/bin/sh\necho 0.2.21\n")
	srv := feedServer(t, "0.2.21", newBin, false)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")

	u := New(filepath.Join(dir, "data"), bundled, "0.2.20", "", true)
	if !u.enabled {
		t.Fatal("updater should be on for a packaged release")
	}
	if b := u.Backend(); !b.Bundled || b.Version != "0.2.20" {
		t.Fatalf("before: %+v, want the bundle's 0.2.20", b)
	}
	msg := u.Check()
	if !strings.Contains(msg, "0.2.21") {
		t.Fatalf("check: %q", msg)
	}
	b := u.Backend()
	if b.Bundled || b.Version != "0.2.21" {
		t.Fatalf("after: %+v, want the downloaded 0.2.21", b)
	}
	if got, _ := os.ReadFile(b.Path); !bytes.Equal(got, newBin) {
		t.Fatalf("unpacked backend differs: %q", got)
	}
	if st, _ := os.Stat(b.Path); st.Mode()&0o111 == 0 {
		t.Fatal("downloaded backend isn't executable")
	}
	if p := u.Pending(); p == nil || p.Version != "0.2.21" {
		t.Fatalf("pending: %+v", p)
	}
	// Checking again before it's applied: it says it waits (not "up to date"), and downloads nothing again.
	if msg := u.Check(); !strings.Contains(msg, "0.2.21") || !(strings.Contains(msg, "waiting") || strings.Contains(msg, "等待")) {
		t.Fatalf("second check: %q", msg)
	}
	// The running gerdr catches up: nothing pending any more.
	u.NoteRunning("0.2.21")
	if p := u.Pending(); p != nil {
		t.Fatalf("pending after the service runs it: %+v", p)
	}
}

func TestCorruptDownloadIsNotUsed(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.20")
	srv := feedServer(t, "0.2.21", []byte("#!/bin/sh\necho 0.2.21\n"), true)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")

	u := New(filepath.Join(dir, "data"), bundled, "0.2.20", "", true)
	if msg := u.Check(); !strings.Contains(msg, "corrupted") {
		t.Fatalf("check: %q, want a corrupted download", msg)
	}
	if b := u.Backend(); !b.Bundled {
		t.Fatalf("a corrupted download got picked: %+v", b)
	}
	if p := u.Pending(); p != nil {
		t.Fatalf("pending after a failed download: %+v", p)
	}
}

func TestLocalBuildDoesntUpdate(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "gerdr")
	fakeGerdr(t, bundled, "0.1.0-dev")
	if u := New(dir, bundled, "0.1.0-dev", "", true); u.enabled {
		t.Fatal("a 0.1.0-dev build should not update")
	}
	if u := New(dir, bundled, "0.2.20", "", false); u.enabled {
		t.Fatal("not packaged: should not update")
	}
}

// A release whose shell id isn't ours: the whole package is downloaded (not the backend), and waits for a click.
func TestOtherShellDownloadsTheApp(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.20")
	pkg := []byte("a whole new App")
	sum := sha256.Sum256(pkg)
	file := "Gerdr-0.2.21-mac-arm64.dmg"
	feed, _ := json.Marshal(map[string]any{
		"version": "0.2.21", "shell": "new-shell",
		"backend": map[string]any{PlatKey(): map[string]any{"file": "never.br", "size": 1, "sha256": "x"}},
		"app":     map[string]any{PlatKey(): map[string]any{"file": file, "size": len(pkg), "sha256": hex.EncodeToString(sum[:])}},
	})
	hits := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/update.json", func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write(feed) })
	mux.HandleFunc("/"+file, func(rw http.ResponseWriter, r *http.Request) { hits++; _, _ = rw.Write(pkg) })
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")

	u := New(filepath.Join(dir, "data"), bundled, "0.2.20", "old-shell", true)
	if msg := u.Check(); !strings.Contains(msg, "0.2.21") {
		t.Fatalf("check: %q", msg)
	}
	p := u.Pending()
	if p == nil || p.Kind != "app" || p.Version != "0.2.21" {
		t.Fatalf("pending: %+v, want the 0.2.21 app", p)
	}
	if got, _ := os.ReadFile(p.File); !bytes.Equal(got, pkg) {
		t.Fatalf("downloaded package: %q", got)
	}
	if b := u.Backend(); !b.Bundled {
		t.Fatalf("the backend changed with an app update pending: %+v", b)
	}
	// The running gerdr reporting its version doesn't settle a whole-App update.
	u.NoteRunning("0.2.20")
	if p := u.Pending(); p == nil || p.Kind != "app" {
		t.Fatalf("pending after NoteRunning: %+v", p)
	}
	// Checking again doesn't download it again.
	u.mu.Lock()
	u.pending = nil
	u.mu.Unlock()
	u.Check()
	if hits != 1 {
		t.Fatalf("package downloaded %d times", hits)
	}

	// `make install` puts a local build ahead of that release under the running shell: the downloaded App is stale,
	// and clicking update must not put the older release back.
	time.Sleep(10 * time.Millisecond) // a new mtime, so the bundle's version is asked again
	fakeGerdr(t, bundled, "0.2.21-13-gabcdef0")
	if u.AppStillNewer() {
		t.Fatalf("a 0.2.21 App still wanted over a 0.2.21-13 build: %+v", u.Pending())
	}
	if p := u.Pending(); p != nil {
		t.Fatalf("pending after the bundle got ahead: %+v", p)
	}
	if msg := u.Check(); !strings.Contains(msg, "0.2.21-13") {
		t.Fatalf("check over a newer local build: %q, want up to date", msg)
	}
}

// A release missing this platform's backend (its build job never ran) under the same shell offers nothing: the app
// entry is the package this shell came from, an older release's, and would put that version back.
func TestSameShellWithoutBackendOffersNothing(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.79")
	file := "Gerdr-0.2.54-mac-arm64.dmg"
	feed, _ := json.Marshal(map[string]any{
		"version": "0.2.80", "shell": "same-shell",
		"backend": map[string]any{"other-platform": map[string]any{"file": "other.br", "size": 1, "sha256": "x"}},
		"app":     map[string]any{PlatKey(): map[string]any{"file": file, "size": 1, "sha256": "x"}},
	})
	hits := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/update.json", func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write(feed) })
	mux.HandleFunc("/"+file, func(rw http.ResponseWriter, r *http.Request) { hits++ })
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")

	u := New(filepath.Join(dir, "data"), bundled, "0.2.79", "same-shell", true)
	if msg := u.Check(); !strings.Contains(msg, PlatKey()) {
		t.Fatalf("check: %q, want no package for this platform", msg)
	}
	if p := u.Pending(); p != nil || hits != 0 {
		t.Fatalf("pending %+v, %d downloads of the old App", p, hits)
	}
}

// The same through the 15s poll: NoteRunning drops a stale App update too.
func TestNoteRunningDropsAStaleApp(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.26-13-gabcdef0")
	u := New(filepath.Join(dir, "data"), bundled, "0.2.26-13-gabcdef0", "old-shell", true)
	u.pending = &Pending{Kind: "app", Version: "0.2.26"}
	u.NoteRunning("0.2.26-13-gabcdef0")
	if p := u.Pending(); p != nil {
		t.Fatalf("pending: %+v, want the stale 0.2.26 App dropped", p)
	}
	u.pending = &Pending{Kind: "app", Version: "0.2.27"}
	u.NoteRunning("0.2.26-13-gabcdef0")
	if p := u.Pending(); p == nil || p.Version != "0.2.27" {
		t.Fatalf("pending: %+v, want the newer 0.2.27 App kept", p)
	}
}

// GitHub answering 504 for a while: the check keeps trying, and goes through once the server does.
func TestRetriesServerErrors(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.20")
	pkg := []byte("a whole new App")
	sum := sha256.Sum256(pkg)
	file := "Gerdr-0.2.21-mac-arm64.dmg"
	feed, _ := json.Marshal(map[string]any{
		"version": "0.2.21", "shell": "new-shell",
		"app": map[string]any{PlatKey(): map[string]any{"file": file, "size": len(pkg), "sha256": hex.EncodeToString(sum[:])}},
	})
	feedTries, fileTries := 0, 0
	mux := http.NewServeMux()
	mux.HandleFunc("/update.json", func(rw http.ResponseWriter, r *http.Request) {
		if feedTries++; feedTries < 2 {
			http.Error(rw, "gateway", http.StatusGatewayTimeout)
			return
		}
		_, _ = rw.Write(feed)
	})
	mux.HandleFunc("/"+file, func(rw http.ResponseWriter, r *http.Request) {
		if fileTries++; fileTries < 3 {
			http.Error(rw, "gateway", http.StatusGatewayTimeout)
			return
		}
		_, _ = rw.Write(pkg)
	})
	mux.HandleFunc("/missing.json", func(rw http.ResponseWriter, r *http.Request) { http.NotFound(rw, r) })
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")

	u := New(filepath.Join(dir, "data"), bundled, "0.2.20", "old-shell", true)
	if msg := u.Check(); !strings.Contains(msg, "0.2.21") || u.Pending() == nil {
		t.Fatalf("check through 504s: %q, pending %+v", msg, u.Pending())
	}
	if feedTries != 2 || fileTries != 3 {
		t.Fatalf("tries: feed %d (want 2), file %d (want 3)", feedTries, fileTries)
	}
	// A 404 isn't tried again.
	n := 0
	err := retry(func() error {
		n++
		resp, err := http.Get(srv.URL + "/missing.json")
		if err != nil {
			return err
		}
		resp.Body.Close()
		return statusErr("missing.json", resp)
	})
	if err == nil || n != 1 {
		t.Fatalf("404: err %v after %d tries, want an error after 1", err, n)
	}
}

// On macOS every downloaded backend runs from the same path (privacy grants are keyed by it), moved there only when
// it is started; a later download goes to its own directory first and replaces the fixed file only when placed.
func TestDownloadsRunFromOneFixedPath(t *testing.T) {
	old := fixedPath
	fixedPath = true
	t.Cleanup(func() { fixedPath = old })
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.20")
	data := filepath.Join(dir, "data")
	fixed := filepath.Join(data, "backend", "gerdr")

	update := func(u *Updater, v string) Choice {
		t.Helper()
		srv := feedServer(t, v, []byte("#!/bin/sh\necho "+v+"\n"), false)
		t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json") // releaseURL reads it on every download
		u.feed = srv.URL + "/update.json"                     // New read it once
		if msg := u.Check(); !strings.Contains(msg, v) {
			t.Fatalf("check: %q", msg)
		}
		return u.Backend()
	}

	u := New(data, bundled, "0.2.20", "", true)
	c := update(u, "0.2.21")
	if c.Path == fixed || c.Version != "0.2.21" {
		t.Fatalf("downloaded, not started yet: %+v, want its download directory", c)
	}
	if p := u.Place(c); p != fixed {
		t.Fatalf("placed at %q, want %q", p, fixed)
	}
	if c := u.Backend(); c.Path != fixed || c.Version != "0.2.21" {
		t.Fatalf("after placing: %+v", c)
	}
	if u.Place(u.Backend()) != fixed {
		t.Fatal("placing again should be a no-op")
	}

	// The next release: downloaded beside it, the fixed file untouched (a running attacher would notice) until placed.
	c = update(u, "0.2.22")
	if c.Path == fixed || c.Version != "0.2.22" {
		t.Fatalf("second download: %+v", c)
	}
	if got, _ := os.ReadFile(fixed); !strings.Contains(string(got), "0.2.21") {
		t.Fatalf("fixed file replaced before placing: %q", got)
	}
	if p := u.Place(c); p != fixed {
		t.Fatalf("placed at %q", p)
	}
	if c := u.Backend(); c.Path != fixed || c.Version != "0.2.22" {
		t.Fatalf("after the second update: %+v", c)
	}
	// A newer App installed by hand still wins over the fixed file.
	fakeGerdr(t, bundled, "0.2.30")
	if c := u.Backend(); !c.Bundled || c.Version != "0.2.30" {
		t.Fatalf("newer bundle: %+v", c)
	}
}

// The App's core, relaunched for an update, runs from the download directory until the next start (it was handed over
// before the backend was placed): placing must leave that directory, or macOS fails every HTTPS request the core
// makes from then on (isOwnDir).
func TestPlaceKeepsTheCoresDirectory(t *testing.T) {
	old, oldExe := fixedPath, ownExe
	fixedPath = true
	t.Cleanup(func() { fixedPath, ownExe = old, oldExe })
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.20")
	data := filepath.Join(dir, "data")
	srv := feedServer(t, "0.2.21", []byte("#!/bin/sh\necho 0.2.21\n"), false)
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")
	u := New(data, bundled, "0.2.20", "", true)
	if msg := u.Check(); !strings.Contains(msg, "0.2.21") {
		t.Fatalf("check: %q", msg)
	}
	c := u.Backend()
	ownExe = func() string { return c.Path } // the core was handed over to the download
	u.Place(c)
	if _, err := os.Stat(filepath.Dir(c.Path)); err != nil {
		t.Fatalf("the core's directory was removed: %v", err)
	}
	u.cleanup()
	if _, err := os.Stat(filepath.Dir(c.Path)); err != nil {
		t.Fatalf("cleanup removed the core's directory: %v", err)
	}
	ownExe = func() string { return filepath.Join(data, "backend", "gerdr") } // the next start runs from the fixed path
	u.cleanup()
	if _, err := os.Stat(filepath.Dir(c.Path)); !os.IsNotExist(err) {
		t.Fatalf("leftover directory not cleaned up at the next start: %v", err)
	}
}

// A feed can name files kept elsewhere (an edition's site holds the list, a storage the packages).
func TestReleaseURL(t *testing.T) {
	const feed = "https://example.com/app/update.json"
	for _, c := range []struct{ feed, file, want string }{
		{feed, "a.br", "https://example.com/app/a.br"},
		{feed, "https://files.example.com/x/1f2e", "https://files.example.com/x/1f2e"},
		{feed, "http://files.example.com/x", ""},
		{feed, "file://host/x", ""},
		{"http://127.0.0.1:1/update.json", "http://127.0.0.1:2/x", "http://127.0.0.1:2/x"},
		{defaultFeed, "a.br", "https://github.com/" + updateRepo + "/releases/download/v1.2.3/a.br"},
	} {
		got, err := (&Updater{feed: c.feed}).releaseURL("1.2.3", c.file)
		if got != c.want || (err == nil) != (c.want != "") {
			t.Errorf("%s in %s: %q, %v", c.file, c.feed, got, err)
		}
	}
	ext := ".dmg"
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	for in, want := range map[string]string{
		"App-1.2.3" + ext:                         "App-1.2.3" + ext,
		"https://f.example.com/s/1f2e.bin?sign=a": "1f2e.bin" + ext,
	} {
		if got := packageName(in); got != want {
			t.Errorf("packageName(%q) = %q, want %q", in, got, want)
		}
	}
}

// A connection that breaks every few bytes: each try goes on from what is there, and more breaks than tries are fine as
// long as it gets on.
func TestDownloadGoesOn(t *testing.T) {
	pkg := bytes.Repeat([]byte("0123456789"), 100)
	sum := sha256.Sum256(pkg)
	a := asset{File: "App.dmg", Size: int64(len(pkg)), Sha256: hex.EncodeToString(sum[:])}
	const cut = 90 // bytes a response has before it breaks: 12 responses, more than the tries of one round
	served, mode := 0, ""
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		from := 0
		if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-", &from); err == nil && mode != "no ranges" {
			if mode == "other range" {
				rw.Header().Set("Content-Range", fmt.Sprintf("bytes 0-%d/%d", len(pkg)-1, len(pkg)))
				rw.WriteHeader(http.StatusPartialContent)
				_, _ = rw.Write(pkg)
				return
			}
			rw.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, len(pkg)-1, len(pkg)))
			rw.Header().Set("Content-Length", strconv.Itoa(len(pkg)-from))
			rw.WriteHeader(http.StatusPartialContent)
		} else {
			from = 0
			rw.Header().Set("Content-Length", strconv.Itoa(len(pkg)))
		}
		body := pkg[from:]
		if mode == "" && len(body) > cut {
			body = body[:cut]
		}
		served += len(body)
		_, _ = rw.Write(body) // fewer than Content-Length says: the server drops the connection
	}))
	t.Cleanup(srv.Close)
	u := &Updater{onChange: func() {}}
	check := func(name, dest string) {
		t.Helper()
		if err := u.download(srv.URL, dest, a); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if b, _ := os.ReadFile(dest); !bytes.Equal(b, pkg) {
			t.Fatalf("%s: got %d other bytes", name, len(b))
		}
	}
	dir := t.TempDir()
	check("breaking", filepath.Join(dir, "a"))
	if served != len(pkg) {
		t.Errorf("served %d bytes for %d: something was downloaded twice", served, len(pkg))
	}
	for _, m := range []string{"whole", "no ranges", "other range"} {
		mode = m
		dest := filepath.Join(dir, m)
		if err := os.WriteFile(dest, pkg[:300], 0o644); err != nil {
			t.Fatal(err)
		}
		check(m, dest)
	}
	// What was there is another file's: found by the sum, then from the start
	mode = "whole"
	dest := filepath.Join(dir, "stale")
	if err := os.WriteFile(dest, bytes.Repeat([]byte("x"), 300), 0o644); err != nil {
		t.Fatal(err)
	}
	check("stale", dest)
}

// The notes of a release: there with the update, still there for the version it became after the App started again,
// and a later release that says nothing doesn't get the old ones put to its name.
func TestNotesStay(t *testing.T) {
	dir := t.TempDir()
	bundled := filepath.Join(dir, "bundle", "gerdr")
	fakeGerdr(t, bundled, "0.2.21")
	feed := map[string]any{"version": "0.2.21", "notes": map[string]string{"zh": " 新的 ", "en": "New", "fr": strings.Repeat("x", maxNotes+1)}}
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _ = json.NewEncoder(rw).Encode(feed) }))
	defer srv.Close()
	t.Setenv("GERDR_UPDATE_FEED", srv.URL+"/update.json")
	data := t.TempDir()
	New(data, bundled, "0.2.21", "", true).Check()
	u := New(data, bundled, "0.2.21", "", true)
	want := func() {
		t.Helper()
		n, _ := u.Status(nil, false)["notes"].(*Notes)
		if n == nil || n.Version != "0.2.21" || len(n.Text) != 2 || n.Text["zh"] != "新的" {
			t.Fatalf("%+v", n)
		}
	}
	want()
	feed = map[string]any{"version": "0.2.22"}
	u.Check()
	want()
}
