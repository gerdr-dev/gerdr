package addons

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/version"
)

type site struct {
	t         *testing.T
	src, out  string
	url       string
	downloads atomic.Int32 // of archives
}

// newSite: a website serving what `gerdr addon store build` wrote.
func newSite(t *testing.T) *site {
	s := &site{t: t, src: t.TempDir(), out: t.TempDir()}
	files := http.FileServer(http.Dir(s.out))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".tar.gz") {
			s.downloads.Add(1)
		}
		files.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	s.url = srv.URL + "/" + WebStoreFile
	return s
}

func (s *site) put(id, version, body, more string) {
	s.t.Helper()
	write(s.t, filepath.Join(s.src, id, "addon.json"), `{"name":"`+id+`","version":"`+version+`"`+more+`}`)
	write(s.t, filepath.Join(s.src, id, "index.ts"), body)
	if _, err := BuildWebStore(s.src, s.out); err != nil {
		s.t.Fatal(err)
	}
}

func (s *site) edit(f func(*webStore)) {
	s.t.Helper()
	p := filepath.Join(s.out, WebStoreFile)
	b, _ := os.ReadFile(p)
	var l webStore
	if err := json.Unmarshal(b, &l); err != nil {
		s.t.Fatal(err)
	}
	f(&l)
	b, _ = json.Marshal(l)
	write(s.t, p, string(b))
}

func installedBody(m *Manager, id string) string {
	b, _ := os.ReadFile(filepath.Join(m.Dir(), id, "index.ts"))
	return string(b)
}

func TestWebStore(t *testing.T) {
	ctx, s := context.Background(), newSite(t)
	s.put("one", "1.0.0", "one", "")
	s.put("two", "1.0.0", "two", "")
	m := New(t.TempDir(), slog.Default())
	src, err := m.AddStore(ctx, s.url)
	if err != nil || src != s.url {
		t.Fatal(src, err)
	}
	if v := m.Stores()[len(m.Stores())-1]; len(v.Addons) != 2 || v.Error != "" || v.AutoUpdate {
		t.Fatalf("%+v", v)
	}
	if err := m.InstallFromStore(src, "one", false); err != nil || installedBody(m, "one") != "one" {
		t.Fatal(err, installedBody(m, "one"))
	}

	// Only what changed is downloaded, and building the same files again changes nothing
	n := s.downloads.Load()
	s.put("two", "1.1.0", "two again", "")
	if err := m.RefreshStore(ctx, src); err != nil || s.downloads.Load() != n+1 {
		t.Fatal(err, s.downloads.Load()-n)
	}

	// One that can't be had keeps its last copy, the other still updates, and the store says why
	s.put("one", "2.0.0", "one, new", "")
	s.put("two", "2.0.0", "two, broken", "")
	s.edit(func(l *webStore) { l.Addons[1].SHA256 = strings.Repeat("0", 64) })
	if err := m.RefreshStore(ctx, src); err == nil || !strings.Contains(err.Error(), "two") {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, a := range m.Stores()[len(m.Stores())-1].Addons {
		got[a.ID] = a.Version
	}
	if got["one"] != "2.0.0" || got["two"] != "1.1.0" {
		t.Fatal(got)
	}

	// A list that isn't one, or is from the future, leaves everything as it was
	for _, bad := range []string{`<html>`, `{}`, `{"schema":2,"addons":[]}`, `{"schema":1,"addons":[{"id":"../x","url":"a.tar.gz","sha256":"` + strings.Repeat("0", 64) + `","size":1}]}`,
		`{"schema":1,"addons":[{"id":"x","url":"http://example.com/a.tar.gz","sha256":"` + strings.Repeat("0", 64) + `","size":1}]}`} {
		write(t, filepath.Join(s.out, WebStoreFile), bad)
		if err := m.RefreshStore(ctx, src); err == nil {
			t.Fatalf("taken: %s", bad)
		}
		if len(m.Stores()[len(m.Stores())-1].Addons) != 2 {
			t.Fatalf("lost its copies over %s", bad)
		}
	}
}

func TestWebStoreMinGerdr(t *testing.T) {
	old := version.Version
	t.Cleanup(func() { version.Version = old })
	version.Version = "0.2.111-26123001-gabc"
	ctx, s := context.Background(), newSite(t)
	s.put("one", "1.0.0", "one", `,"minGerdr":"0.2.111"`)
	m := New(t.TempDir(), slog.Default())
	src, err := m.AddStore(ctx, s.url)
	if err != nil {
		t.Fatal(err)
	}
	s.put("one", "1.1.0", "newer", `,"minGerdr":"0.2.112"`)
	n := s.downloads.Load()
	if err := m.RefreshStore(ctx, src); err == nil || s.downloads.Load() != n {
		t.Fatal("downloaded, or didn't say", err)
	}
	version.Version = "0.2.112"
	if err := m.RefreshStore(ctx, src); err != nil {
		t.Fatal(err)
	}
	// The same from any other store: the manifest says it, not only the list
	version.Version = "0.2.111"
	if err := m.InstallFromStore(src, "one", false); err == nil {
		t.Fatal("installed on a Gerdr that is too old")
	}
}

func TestStoreKinds(t *testing.T) {
	for in, web := range map[string]bool{
		"https://example.com/gerdr/addon-store.json": true,
		"http://127.0.0.1:8080/addon-store.json":     true,
		"http://example.com/addon-store.json":        false,
		"https://git.example.com/me/addons":          false,
		"https://github.com/me/site.json":            false,
		"me/site.json":                               false,
	} {
		n, err := NormalizeSource(in)
		if err != nil || isWeb(n) != web || web && isGit(n) {
			t.Errorf("%s → %s web=%v %v", in, n, isWeb(n), err)
		}
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 400; i++ {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal(what)
}

func TestAutoUpdate(t *testing.T) {
	every, poll := autoEvery, autoPoll
	t.Cleanup(func() { autoEvery, autoPoll = every, poll })
	autoEvery, autoPoll = 20*time.Millisecond, 5*time.Millisecond

	s := newSite(t)
	s.put("one", "1.0.0", "v1", "")
	s.put("two", "1.0.0", "two", "")
	m := New(t.TempDir(), slog.Default())
	src, err := m.AddStore(context.Background(), s.url)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.InstallFromStore(src, "one", false); err != nil {
		t.Fatal(err)
	}
	var busy atomic.Bool
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { m.AutoUpdate(ctx, func() bool { return !busy.Load() }, func() {}); close(done) }()
	defer func() { stop(); <-done }()

	// Off for a store the person added, until they switch it on
	s.put("one", "1.1.0", "v2", "")
	time.Sleep(60 * time.Millisecond)
	if installedBody(m, "one") != "v1" {
		t.Fatal("updated without being asked to")
	}
	busy.Store(true)
	if err := m.SetAutoUpdate(src, true); err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)
	if installedBody(m, "one") != "v1" {
		t.Fatal("updated in the middle of a turn")
	}
	busy.Store(false)
	eventually(t, "not updated", func() bool { return installedBody(m, "one") == "v2" })
	if installedBody(m, "two") != "" {
		t.Fatal("installed one nobody installed")
	}

	// The publisher takes it back: the older version is what is published now
	s.put("one", "1.0.0", "v1", "")
	eventually(t, "not taken back", func() bool { return installedBody(m, "one") == "v1" })

	// Changed by the person: left alone, and said
	write(t, filepath.Join(m.Dir(), "one", "index.ts"), "mine")
	s.put("one", "1.2.0", "v3", "")
	eventually(t, "didn't say", func() bool { return m.readState().UpdateErrors["one"] != "" })
	if installedBody(m, "one") != "mine" {
		t.Fatal("overwrote the person's change")
	}
	if err := m.InstallFromStore(src, "one", true); err != nil || m.readState().UpdateErrors["one"] != "" {
		t.Fatal(err, m.readState().UpdateErrors)
	}

	// Switched off: not touched
	if err := m.SetEnabled("one", false); err != nil {
		t.Fatal(err)
	}
	s.put("one", "1.3.0", "v4", "")
	time.Sleep(60 * time.Millisecond)
	if installedBody(m, "one") != "v3" {
		t.Fatal("updated one that is switched off")
	}
}

// An edition's store on the web, with copies in its App.
func TestSeed(t *testing.T) {
	s := newSite(t)
	ed := t.TempDir()
	seed := func(v, body string) {
		write(t, filepath.Join(ed, "addons", "studio", "addon.json"), `{"name":"studio","version":"`+v+`"}`)
		write(t, filepath.Join(ed, "addons", "studio", "index.ts"), body)
	}
	seed("1.0.0", "bundled 1.0")
	edition.Set(&edition.Edition{Dir: ed, Name: "Studio", AddonStores: []string{s.url}, AddonSeed: "./addons"})
	t.Cleanup(func() { edition.Set(nil) })
	m := New(t.TempDir(), slog.Default())

	// The first start, with the website not there yet
	src, err := m.FindStore(context.Background(), "studio")
	if err != nil || src != s.url {
		t.Fatal(src, err)
	}
	if err := m.InstallFromStore(src, "studio", false); err != nil || installedBody(m, "studio") != "bundled 1.0" {
		t.Fatal(err)
	}
	if !m.Stores()[0].AutoUpdate {
		t.Fatal("the edition's own store has to update by itself")
	}

	// What the store publishes wins, also over a later start of the same App
	s.put("studio", "0.9.0", "published 0.9", "")
	for _, u := range m.updates(m.refreshAuto(context.Background(), m.autoStores())) {
		if err := m.applyUpdate(u); err != nil {
			t.Fatal(err)
		}
	}
	m.updateBundled()
	if got := installedBody(m, "studio"); got != "published 0.9" {
		t.Fatal(got)
	}

	// A new App with a newer copy: used at once, still without the network
	seed("1.1.0", "bundled 1.1")
	m.updateBundled()
	if got := installedBody(m, "studio"); got != "bundled 1.1" {
		t.Fatal(got)
	}
}
