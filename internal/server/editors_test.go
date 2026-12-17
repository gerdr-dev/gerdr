package server

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestResolveEditorMacApp(t *testing.T) {
	home := t.TempDir()
	appDir := filepath.Join(home, "Applications", "FakeIDE.app")
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		t.Fatal(err)
	}
	spec := editorSpec{id: "fake", name: "Fake IDE", macApps: []string{"FakeIDE.app"}, bins: []string{"fake"}}
	got, ok := resolveEditor(spec, "darwin", home, func(string) (string, error) {
		return "", errors.New("not in path")
	})
	if !ok {
		t.Fatalf("expected macOS app to resolve")
	}
	if !got.macApp || got.target != appDir {
		t.Fatalf("got %+v, want macApp=%v target=%q", got, true, appDir)
	}
}

func TestResolveEditorFallbackBin(t *testing.T) {
	spec := editorSpec{id: "fake", name: "Fake IDE", macApps: []string{"Missing.app"}, bins: []string{"fake"}}
	got, ok := resolveEditor(spec, "linux", t.TempDir(), func(bin string) (string, error) {
		if bin == "fake" {
			return "/usr/local/bin/fake", nil
		}
		return "", errors.New("not found")
	})
	if !ok {
		t.Fatalf("expected binary fallback to resolve")
	}
	if got.macApp || got.target != "/usr/local/bin/fake" {
		t.Fatalf("got %+v, want macApp=false target=/usr/local/bin/fake", got)
	}
}
