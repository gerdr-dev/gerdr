package artifacts

import (
	"os"
	"path/filepath"
	"testing"
)

// A folder made on another computer, under another panel key there, is found by its key here.
func TestAdopt(t *testing.T) {
	there, here := t.TempDir(), t.TempDir()
	a := New(func() string { return there })
	p := a.ForOwner("lb", "lb", Owner{Panel: "lb/content", Task: "n80"}, "content", "n80")
	if _, err := a.Ensure(p, Owner{Panel: "lb/content", Task: "n80"}, "lb"); err != nil {
		t.Fatal(err)
	}
	b := New(func() string { return here })
	o := Owner{Panel: "default/content", Task: "n80"}
	// Asked for before it came: a path is reserved, nothing is there
	if got := b.ForOwner("default", "my", o, "content", "n80"); got != filepath.Join(here, "my", "content", "n80") {
		t.Fatal(got)
	}
	to := filepath.Join(here, "my", "content", "n80_2")
	if err := os.CopyFS(to, os.DirFS(p)); err != nil {
		t.Fatal(err)
	}
	b.Adopt(to, "default/content")
	if got := b.ForOwner("default", "my", o, "content", "n80"); got != to {
		t.Fatal(got)
	}
	if f, err := b.Ensure(to, o, "default"); err != nil || f.Path != to {
		t.Fatal(f, err)
	}
	// One of this computer's own that is there stays
	own := b.ForOwner("default", "my", Owner{Panel: "default/content", Task: "n1"}, "content", "n1")
	if _, err := b.Ensure(own, Owner{Panel: "default/content", Task: "n1"}, "default"); err != nil {
		t.Fatal(err)
	}
	q := a.ForOwner("lb", "lb", Owner{Panel: "lb/content", Task: "n1"}, "content", "n1")
	if _, err := a.Ensure(q, Owner{Panel: "lb/content", Task: "n1"}, "lb"); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(here, "my", "content", "n1_9")
	if err := os.CopyFS(other, os.DirFS(q)); err != nil {
		t.Fatal(err)
	}
	b.Adopt(other, "default/content")
	if got := b.ForOwner("default", "my", Owner{Panel: "default/content", Task: "n1"}, "content", "n1"); got != own {
		t.Fatal(got)
	}
}
