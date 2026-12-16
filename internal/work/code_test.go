package work

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Code is a panel made on demand: its page is CodeView, it is never listed as one of the person's panels, it can't be
// removed or renamed, and it is mounted with the rest once it exists.
func TestCodePanel(t *testing.T) {
	r := New(t.TempDir(), nil)
	key := PanelKey("p", CodeName)
	dir, err := r.Ensure(key)
	if err != nil {
		t.Fatal(err)
	}
	layout, _ := os.ReadFile(filepath.Join(dir, "ui", "src", "layout.tsx"))
	if !strings.Contains(string(layout), "<CodeView />") {
		t.Fatalf("Code's layout: %s", layout)
	}
	if _, err := os.Stat(filepath.Join(dir, "AGENTS.md")); err != nil {
		t.Fatal("the usual panel files didn't go in")
	}
	if slices.Contains(r.Panels("p"), codeDir) || slices.Contains(r.PanelNames("p"), CodeName) {
		t.Fatal("Code listed as a panel of the person's")
	}
	if !slices.Contains(r.Projects(), key) {
		t.Fatalf("Code not mounted with the rest: %v", r.Projects())
	}
	if _, err := r.RemovePanel(key); err == nil {
		t.Fatal("Code removed")
	}
	if _, err := r.RenamePanel(key, "x"); err == nil {
		t.Fatal("Code renamed")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("Code's directory went")
	}
}
