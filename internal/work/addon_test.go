package work

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/addons"
)

func writeBundleFile(t *testing.T, root, path, body string) {
	t.Helper()
	p := filepath.Join(root, path)
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestAddonPanels(t *testing.T) {
	root, store := t.TempDir(), t.TempDir()
	r := New(root, nil)
	m := addons.New(root, nil)
	manifest := `{"name":"Studio","version":"1","requires":["bin/tool"],"panels":[{"id":"studio","title":"Build","default":true},{"id":"reports","title":"Reports"}]}`
	src := filepath.Join(store, "suite")
	writeBundleFile(t, src, "addon.json", manifest)
	for _, id := range []string{"studio", "reports"} {
		writeBundleFile(t, src, "panels/"+id+"/ui/package.json", `{"dependencies":{}}`)
		writeBundleFile(t, src, "panels/"+id+"/ui/src/pages/index.tsx", "original")
		writeBundleFile(t, src, "panels/"+id+"/skills/guide/SKILL.md", "guide")
	}
	if _, err := m.AddStore(context.Background(), store); err != nil {
		t.Fatal(err)
	}
	install := func(project string, ids ...string) ([]string, error) {
		return r.InstallAddon(m, project, "suite", store, "", ids)
	}
	if _, err := install("default", "studio"); err == nil || m.Enabled("suite") {
		t.Fatal("missing dependency installed")
	}
	writeBundleFile(t, src, "bin/tool", "one")
	if _, err := install("default", "studio", "invalid"); err == nil || m.Enabled("suite") {
		t.Fatal("installed unknown selection")
	}
	offers := m.PanelOffers()
	if len(offers) != 2 || offers[0].Installed || !offers[0].Default {
		t.Fatalf("offers: %+v", offers)
	}
	writeBundleFile(t, src, "bin/tool", "two")
	if _, err := r.InstallAddon(m, "default", "suite", store, offers[0].Hash, []string{"studio"}); !errors.Is(err, addons.ErrConflict) {
		t.Fatal("stale install", err)
	}
	if _, err := r.NewPanel("default", "studio"); err != nil {
		t.Fatal(err)
	}
	keys, err := install("default", "studio", "reports")
	if err != nil || !slices.Equal(keys, []string{"default/studio-2", "default/reports"}) {
		t.Fatal(keys, err)
	}
	if _, err := install("default", "studio"); err != nil || len(r.Panels("default")) != 3 {
		t.Fatal("duplicate", err)
	}
	if err := os.Rename(src, src+"-offline"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.InstallAddon(m, "other", "suite", "", "", []string{"studio"}); err != nil {
		t.Fatal("offline", err)
	}
	if err := os.Rename(src+"-offline", src); err != nil {
		t.Fatal(err)
	}
	first, _ := r.Dir(keys[0])
	second, _ := r.Dir("other/studio")
	if r.addonRoot(first) != r.addonRoot(second) || r.addonRoot(first) != filepath.Join(root, "addons", "suite") {
		t.Fatal("shared runtime")
	}
	read := func(dir, path string) string {
		t.Helper()
		b, e := os.ReadFile(filepath.Join(dir, path))
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	if read(first, "skills/guide/SKILL.md") != "guide" {
		t.Fatal("missing skills")
	}
	writeBundleFile(t, first, "user/notes", "mine")
	page := "ui/src/pages/index.tsx"
	writeBundleFile(t, second, page, "my edits")
	writeBundleFile(t, src, "panels/studio/"+page, "new")
	writeBundleFile(t, src, "bin/tool", "three")
	if err := m.InstallFromStore(store, "suite", false); !errors.Is(err, addons.ErrConflict) {
		t.Fatal("expected edit protection", err)
	}
	if read(first, page) != "original" || read(second, page) != "my edits" || read(r.addonRoot(first), "bin/tool") != "two" {
		t.Fatal("failed update not rolled back")
	}
	writeBundleFile(t, second, page, "original")
	if err := m.InstallFromStore(store, "suite", false); err != nil {
		t.Fatal(err)
	}
	if read(first, page) != "new" || read(second, page) != "new" || read(first, "user/notes") != "mine" || read(r.addonRoot(first), "bin/tool") != "three" {
		t.Fatal("bad update")
	}
	if _, err := os.Stat(filepath.Join(second, "user", "notes")); !os.IsNotExist(err) {
		t.Fatal("shared user data")
	}
	for _, k := range keys {
		if _, err = r.RemovePanel(k); err != nil {
			t.Fatal(err)
		}
	}
	if m.Uninstall("suite") == nil || m.SetEnabled("suite", false) == nil {
		t.Fatal("another project still needs it")
	}
	trash, err := r.RemovePanel("other/studio")
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Uninstall("suite"); err != nil {
		t.Fatal(err)
	}
	if err := r.UnremovePanel("other/studio", trash); err == nil {
		t.Fatal("restored without runtime")
	}
}

func TestInvalidAddonPanel(t *testing.T) {
	for _, manifest := range []string{
		`{"panels":[{"id":"../a","title":"a"}]}`,
		`{"panels":[{"id":"a","title":"a"},{"id":"a","title":"duplicate"}]}`,
		`{"requires":["../tool"]}`,
	} {
		if len(addons.CheckManifest([]byte(manifest), "")) == 0 {
			t.Fatal(manifest)
		}
	}
	root, store := t.TempDir(), t.TempDir()
	m := addons.New(root, nil)
	writeBundleFile(t, store, "unsupported/addon.json", `{"platforms":["other-arch"]}`)
	writeBundleFile(t, store, "demo/addon.json", `{"platforms":["`+runtime.GOOS+"-"+runtime.GOARCH+`"],"panels":[{"id":"a","title":"A"}]}`)
	writeBundleFile(t, store, "demo/panels/a/ui/package.json", "{}")
	writeBundleFile(t, store, "demo/panels/a/user/settings.json", "{}")
	if _, err := m.AddStore(context.Background(), store); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"unsupported", "demo"} {
		if err := m.InstallFromStore(store, id, false); err == nil {
			t.Fatal("installed", id)
		}
	}
}

func TestAddonPanelCommandPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	root, store, bin := t.TempDir(), t.TempDir(), t.TempDir()
	r := New(root, nil)
	m := addons.New(root, nil)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	name := "gerdr-test-tool"
	path := filepath.Join(bin, name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho 1.2.0\n"), 0755); err != nil {
		t.Fatal(err)
	}
	spec := addons.CommandSpec{Min: "1.2.0", Before: "1.3.0", Assets: map[string]addons.CommandAsset{
		"darwin-arm64": {URL: "https://example.invalid/tool.zip", Member: name, SHA256: strings.Repeat("a", 64), BinarySHA256: strings.Repeat("b", 64)},
	}}
	manifest, err := json.Marshal(addons.Manifest{Name: "Demo", Panels: []addons.PanelSpec{{ID: "one", Title: "One"}}, CommandDependencies: map[string]addons.CommandSpec{name: spec}})
	if err != nil {
		t.Fatal(err)
	}
	writeBundleFile(t, store, "demo/addon.json", string(manifest))
	writeBundleFile(t, store, "demo/panels/one/ui/package.json", "{}")
	writeBundleFile(t, store, "demo/panels/one/local/cli.ts", `export function path(name,ctx){return ctx.commandPath(name)}`)
	if _, err := m.AddStore(t.Context(), store); err != nil {
		t.Fatal(err)
	}
	keys, err := r.InstallAddon(m, "default", "demo", store, "", []string{"one"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := r.Start(keys[0], "cli.path", name).Wait(t.Context())
	if err != nil || got != path {
		t.Fatalf("%v: %v", got, err)
	}
	if _, err := r.Start(keys[0], "cli.path", "other").Wait(t.Context()); err == nil {
		t.Fatal("accepted unknown name")
	}
}
