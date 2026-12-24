//go:build !windows

package addons

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gerdr-dev/gerdr/agents/native"
)

// modelService brings one provider (and one without models, refused); "out" signs out, "crash" exits, and the run
// after a crash brings nothing.
const modelService = `#!/bin/sh
[ -f crashed ] || echo '{"type":"models","providers":[{"id":"acme","name":"Acme","baseUrl":"https://acme.example/v1","apiKey":"sekret","headers":{"X-Key":"sekret"},"models":[{"id":"m1"}]},{"id":"none","baseUrl":"https://acme.example/v1"}]}'
echo '{"type":"status","text":"up"}'
while IFS= read -r line; do
  case "$line" in
    *out*) echo '{"type":"models","providers":[]}';;
    *crash*) touch crashed; exit 3;;
  esac
done
`

func TestServiceModels(t *testing.T) {
	dir := t.TempDir()
	write := func(id, spec string) {
		t.Helper()
		pdir := filepath.Join(dir, "addons", id)
		_ = os.MkdirAll(pdir, 0o755)
		_ = os.WriteFile(filepath.Join(pdir, "svc.sh"), []byte(modelService), 0o755)
		body := `{"service":{"command":"./svc.sh"` + spec + `},"agents":[{"id":"` + id + `-agent","name":"A","providers":["acme"],"prompt":"see {dir}/x"},{"id":"Bad Id","providers":["acme"]}]}`
		if err := os.WriteFile(filepath.Join(pdir, "addon.json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("brings", `,"models":true`)
	write("plain", ``)
	m := New(dir, slog.Default())
	s := NewServices(m, slog.Default())
	var told atomic.Int32
	s.OnModels = func() { told.Add(1) }
	s.Sync()
	defer s.Close()

	has := func() bool { return len(s.WithProviders(native.Config{}).Providers) == 1 }
	waitFor(t, "providers", has)
	if p := s.WithProviders(native.Config{}).Providers[0]; p.ID != "acme" || p.APIKey != "sekret" {
		t.Fatalf("provider = %+v", p)
	}
	// The person's own provider of that id wins
	if ps := s.WithProviders(native.Config{Providers: []native.Provider{{ID: "acme", Name: "mine"}}}).Providers; len(ps) != 1 || ps[0].Name != "mine" {
		t.Fatalf("providers = %+v", ps)
	}
	// Pages get no key
	b, _ := json.Marshal([]any{s.ProviderList(), s.Status("brings")})
	if !strings.Contains(string(b), `"addon":"brings"`) || strings.Contains(string(b), "sekret") {
		t.Fatalf("for pages: %s", b)
	}
	if st := s.Status("plain"); len(st.Providers) != 0 {
		t.Fatalf("plain brought models without asking: %+v", st)
	}

	as := m.Agents()
	if len(as) != 2 || as[0].ID != "brings-agent" || as[0].Addon != "brings" || as[0].Prompt != "see "+filepath.Join(dir, "addons", "brings")+"/x" {
		t.Fatalf("agents = %+v", as)
	}

	// The process dying, or the add-on being updated, isn't a sign-out
	_ = s.Send("brings", []byte(`"crash"`))
	waitFor(t, "restart", func() bool { st := s.Status("brings"); return st.Restarts > 0 && st.State == "running" })
	if !has() {
		t.Fatal("providers gone with a crash")
	}
	write("brings", `,"models":true,"args":["v2"]`)
	s.Sync()
	if !has() {
		t.Fatal("providers gone with an update")
	}
	waitFor(t, "running again", func() bool { return s.Status("brings").Text == "up" })

	n := told.Load()
	_ = s.Send("brings", []byte(`"out"`))
	waitFor(t, "signed out", func() bool { return !has() && told.Load() == n+1 })
}

// An agent's icon can be a file of its add-on; one outside it, or missing, is the default icon and a problem to report.
func TestAgentIconFile(t *testing.T) {
	dir := t.TempDir()
	put := func(p, body string) {
		t.Helper()
		p = filepath.Join(dir, "addons", p)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	put("a/art/mark.svg", `<svg xmlns="http://www.w3.org/2000/svg"/>`)
	for icon, want := range map[string]string{"art/mark.svg": "data:image/svg+xml;base64,", "hex": "hex", "../x.svg": "", "none.svg": ""} {
		body := `{"agents":[{"id":"x","icon":"` + icon + `","providers":["acme"]}]}`
		put("a/addon.json", body)
		as := New(dir, slog.Default()).Agents()
		if len(as) != 1 || !strings.HasPrefix(as[0].Icon, want) || (want == "") != (as[0].Icon == "") {
			t.Errorf("%s: %+v", icon, as)
		}
	}
}
