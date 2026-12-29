package work

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/edition"
)

// An edition starts with its own panel, from the add-on in its folder, in place of Gerdr's: installed once, not put
// back once removed, and brought up to date with the App's copy, but not over what the person changed.
func TestEditionPanel(t *testing.T) {
	ed := t.TempDir()
	put := func(rel, s string) {
		p := filepath.Join(ed, "addons", "studio", rel)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	manifest := func(v string) {
		put("addon.json", `{"name":"Studio","version":"`+v+`","panels":[{"id":"studio","title":"Studio"}]}`)
	}
	manifest("1.0.0")
	put("panels/studio/ui/package.json", "{}")
	put("shared.txt", "one")
	edition.Set(&edition.Edition{Dir: ed, Name: "Example Studio", AddonStores: []string{"./addons"}, DefaultPanels: []string{"studio/studio"}})
	t.Cleanup(func() { edition.Set(nil) })

	root := t.TempDir()
	r, m := New(root, nil), addons.New(root, nil)
	todo := r.PendingDefaults()
	if len(todo) != 1 || todo[0].Key() != "default/studio" || todo[0].Title != "Example Studio" {
		t.Fatalf("pending: %+v", todo)
	}
	key, err := r.InstallDefaultAddon(context.Background(), m, todo[0])
	if err != nil || key != "default/studio" {
		t.Fatal(key, err)
	}
	if left := r.PendingDefaults(); len(left) != 0 {
		t.Fatalf("offered again: %+v", left)
	}

	// The App was updated, and moved: the store is the edition's folder wherever that is
	moved := filepath.Join(t.TempDir(), "edition")
	if err := os.Rename(ed, moved); err != nil {
		t.Fatal(err)
	}
	ed = moved
	edition.Set(&edition.Edition{Dir: ed, Name: "Example Studio", AddonStores: []string{"./addons"}, DefaultPanels: []string{"studio/studio"}})
	manifest("1.1.0")
	put("shared.txt", "two")
	shared := filepath.Join(root, "addons", "studio", "shared.txt")
	m.InstallDefaults(context.Background())
	if b, _ := os.ReadFile(shared); string(b) != "two" {
		t.Fatalf("not updated: %q", b)
	}
	if err := os.WriteFile(shared, []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	manifest("1.2.0")
	m.InstallDefaults(context.Background())
	if b, _ := os.ReadFile(shared); string(b) != "mine" {
		t.Fatalf("the person's change was overwritten: %q", b)
	}

	if _, err := r.RemovePanel(key); err != nil {
		t.Fatal(err)
	}
	_ = os.Remove(filepath.Join(root, offeredFile))
	if left := r.PendingDefaults(); len(left) != 0 {
		t.Fatalf("removed, and back: %+v", left)
	}
}
