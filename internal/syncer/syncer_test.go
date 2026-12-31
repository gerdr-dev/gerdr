package syncer

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"io"
	"log/slog"
	mrand "math/rand/v2"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/objstore"
	"github.com/gerdr-dev/gerdr/internal/objstore/miniotest"
)

type mem struct {
	mu sync.Mutex
	m  map[string]string
}

func (s *mem) Get(n string) string { s.mu.Lock(); defer s.mu.Unlock(); return s.m[n] }
func (s *mem) Set(n, v string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.m[n] = v
	return nil
}

// box is one computer.
type box struct {
	t     *testing.T
	name  string
	m     *Manager
	dir   string // its synced folder
	trash string
	merge func(MergeInput) (string, bool)
	wants chan Status
}

func quick(t *testing.T) {
	e, r, s, b := Every, RemoteDue, Settle, SettleBig
	Every, RemoteDue, Settle, SettleBig = 60*time.Millisecond, 60*time.Millisecond, 0, 0
	t.Cleanup(func() { Every, RemoteDue, Settle, SettleBig = e, r, s, b })
}

func newBox(t *testing.T, name string, st objstore.Storage) *box {
	b := &box{t: t, name: name, dir: filepath.Join(t.TempDir(), "files"), trash: t.TempDir(), wants: make(chan Status, 100)}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	if testing.Verbose() {
		log = slog.New(slog.NewTextHandler(os.Stderr, nil)).With("box", name)
	}
	n := 0
	var err error
	b.m, err = Open(t.TempDir(), &mem{m: map[string]string{}}, Hooks{
		Log: log,
		Trash: func(p string) error {
			n++
			return os.Rename(p, filepath.Join(b.trash, fmt.Sprintf("%d-%s", n, filepath.Base(p))))
		},
		Merge: func(_ context.Context, _, _ string, in MergeInput) (string, bool) {
			if b.merge == nil {
				return "", false
			}
			return b.merge(in)
		},
		Attention: func(s Status) { b.wants <- s },
	})
	if err != nil {
		t.Fatal(err)
	}
	b.m.c.Computer.Name = name
	st.ID = ""
	saved, err := b.m.PutStorage(t.Context(), st)
	if err != nil {
		t.Fatal(err)
	}
	b.m.Start()
	t.Cleanup(b.m.Stop)
	if err := b.m.Set(Spec{ID: "x", Storage: saved.ID, Name: "x", Roots: map[string]string{"r": b.dir}, Merge: "m"}); err != nil {
		t.Fatal(err)
	}
	return b
}

func (b *box) write(p, text string) {
	b.t.Helper()
	full := filepath.Join(b.dir, p)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		b.t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(text), 0o644); err != nil {
		b.t.Fatal(err)
	}
}

// tree: every file, "path=text", but not the temporary ones.
func (b *box) tree() string {
	var out []string
	_ = filepath.WalkDir(b.dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.Contains(p, ".gerdr-tmp-") {
			return nil
		}
		c, _ := os.ReadFile(p)
		if len(c) > 100 {
			c = c[:100]
		}
		rel, _ := filepath.Rel(b.dir, p)
		out = append(out, rel+"="+string(c))
		return nil
	})
	sort.Strings(out)
	return strings.Join(out, " ")
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("never: " + what)
}

func is(t *testing.T, want string, bs ...*box) {
	t.Helper()
	defer func() {
		if t.Failed() {
			for _, b := range bs {
				s, _ := b.m.Get("x")
				t.Logf("%s: %q\n%+v", b.name, b.tree(), s)
			}
		}
	}()
	eventually(t, want, func() bool {
		for _, b := range bs {
			if b.tree() != want {
				return false
			}
		}
		return true
	})
}

func TestTwoComputers(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	a.write("one.md", "1")
	a.write("deep/er/two.md", "2")
	b := newBox(t, "B", st)
	is(t, "deep/er/two.md=2 one.md=1", a, b)
	b.write("one.md", "1b")
	is(t, "deep/er/two.md=2 one.md=1b", a, b)

	// Deleted: into the other's Trash, the emptied folders gone
	os.RemoveAll(filepath.Join(a.dir, "deep"))
	is(t, "one.md=1b", a, b)
	if es, _ := os.ReadDir(b.trash); len(es) != 1 {
		t.Fatal("not in the Trash", es)
	}
	if _, err := os.Stat(filepath.Join(b.dir, "deep")); err == nil {
		t.Fatal("an empty folder stayed")
	}

	// Both changed while B was away: both kept, on both, and known as a conflict
	b.m.Pause("x", true)
	b.write("one.md", "from b")
	a.write("one.md", "from a")
	eventually(t, "a's is up", func() bool {
		s, _ := a.m.Get("x")
		return s.State == "ok" && s.Synced > 0 && sha(a, "r/one.md") == shaOf("from a")
	})
	b.m.Pause("x", false)
	is(t, "one (B).md=from b one.md=from a", a, b)
	eventually(t, "conflict known", func() bool {
		s, _ := a.m.Get("x")
		return len(s.Conflicts) == 1 && s.Conflicts[0] == Conflict{"r/one.md", "r/one (B).md", "B"}
	})
	os.Remove(filepath.Join(a.dir, "one (B).md"))
	is(t, "one.md=from a", a, b)
	eventually(t, "settled", func() bool { s, _ := b.m.Get("x"); return len(s.Conflicts) == 0 })

	// Changed here, deleted there: the change wins
	b.m.Pause("x", true)
	b.write("one.md", "kept")
	os.Remove(filepath.Join(a.dir, "one.md"))
	eventually(t, "deleted there", func() bool { return sha(a, "r/one.md") == "" })
	b.m.Pause("x", false)
	is(t, "one.md=kept", a, b)
}

func shaOf(s string) string { return fmt.Sprintf("%x", sum(s)) }

// sha: what the index has, as this computer last saw it.
func sha(b *box, p string) string {
	b.m.mu.Lock()
	y := b.m.running["x"]
	b.m.mu.Unlock()
	y.mu.Lock()
	defer y.mu.Unlock()
	return y.st.Index.Files[p].Sha
}

func TestMerge(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	a.write("n.md", "base")
	b := newBox(t, "B", st)
	is(t, "n.md=base", a, b)
	b.m.Pause("x", true)
	var got MergeInput
	b.merge = func(in MergeInput) (string, bool) { got = in; return in.Theirs + "+" + in.Mine, true }
	b.write("n.md", "bb")
	a.write("n.md", "aa")
	eventually(t, "a's is up", func() bool { return sha(a, "r/n.md") == shaOf("aa") })
	b.m.Pause("x", false)
	is(t, "n.md=aa+bb", a, b)
	if got != (MergeInput{Path: "r/n.md", Base: "base", Mine: "bb", Theirs: "aa", By: "A"}) {
		t.Fatalf("%+v", got)
	}
}

// What must never read as "delete everything".
func TestNoMassDelete(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	for i := range 30 {
		a.write(fmt.Sprintf("%02d", i), "x")
	}
	b := newBox(t, "B", st)
	all := a.tree()
	is(t, all, a, b)

	// The folder away (a disk not mounted): missing, and picked up when back
	os.Rename(a.dir, a.dir+".away")
	eventually(t, "missing", func() bool { s, _ := a.m.Get("x"); return len(s.Missing) == 1 })
	time.Sleep(300 * time.Millisecond)
	is(t, all, b)
	os.Rename(a.dir+".away", a.dir)

	// The bucket emptied: filled again from here
	s, _ := a.m.storage(a.m.Storages()[0].ID)
	c := objstore.New(s)
	l, _ := c.List(t.Context(), "")
	for _, o := range l {
		c.Delete(t.Context(), o.Key)
	}
	eventually(t, "filled again", func() bool { r, _ := a.m.Peek(t.Context(), s.ID, "x"); return len(r.Files) == 30 })
	time.Sleep(300 * time.Millisecond)
	is(t, all, a, b)

	// Everything in it deleted: held until confirmed. All at once: file by file, a busy computer's look came halfway,
	// passed the first few on as ordinary deletions and held only the rest
	os.Rename(a.dir, a.dir+".gone")
	os.Mkdir(a.dir, 0o755)
	eventually(t, "held", func() bool { s, _ := a.m.Get("x"); return s.Held["r"] == 30 })
	is(t, all, b)
	if err := a.m.Now("x", true); err != nil {
		t.Fatal(err)
	}
	is(t, "", a, b)
}

func TestRoots(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	b := newBox(t, "B", st)
	extra := filepath.Join(t.TempDir(), "n5")
	os.MkdirAll(filepath.Join(extra, ".gerdr"), 0o755)
	os.WriteFile(filepath.Join(extra, "video.txt"), []byte("v"), 0o644)
	os.WriteFile(filepath.Join(extra, ".gerdr", "folder.json"), []byte("a's"), 0o644)
	if err := a.m.Place("x", map[string]string{"n5": extra}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "b is told to place it", func() bool {
		for {
			select {
			case s := <-b.wants:
				if len(s.Unplaced) == 1 && s.Unplaced[0] == "n5" {
					return true
				}
			default:
				return false
			}
		}
	})
	there := filepath.Join(t.TempDir(), "n5")
	if err := b.m.Place("x", map[string]string{"n5": there}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "it comes", func() bool { b, _ := os.ReadFile(filepath.Join(there, "video.txt")); return string(b) == "v" })
	eventually(t, "with its identity", func() bool {
		b, _ := os.ReadFile(filepath.Join(there, ".gerdr", "folder.json"))
		return string(b) == "a's"
	})
}

func TestBigFileCarriesOn(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	data := make([]byte, 60<<20)
	rand.Read(data)
	os.WriteFile(filepath.Join(a.dir, "v.mp4"), data, 0o644)
	// Stopped in the middle a few times
	for range 3 {
		time.Sleep(120 * time.Millisecond)
		a.m.Pause("x", true)
		a.m.Pause("x", false)
	}
	a.write("small.md", "s")
	b := newBox(t, "B", st)
	for range 3 {
		time.Sleep(100 * time.Millisecond)
		b.m.Pause("x", true)
		b.m.Pause("x", false)
	}
	eventually(t, "the video", func() bool {
		got, _ := os.ReadFile(filepath.Join(b.dir, "v.mp4"))
		return bytes.Equal(got, data)
	})
}

// Three computers doing random things at once end up the same, and no text anyone wrote last is lost.
func TestRandom(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	boxes := []*box{newBox(t, "A", st), newBox(t, "B", st), newBox(t, "C", st)}
	var wg sync.WaitGroup
	for i, b := range boxes {
		wg.Go(func() {
			r := mrand.New(mrand.NewPCG(uint64(i), 7))
			for n := range 60 {
				p := fmt.Sprintf("d%d/f%d.md", r.IntN(2), r.IntN(6))
				if r.IntN(5) == 0 {
					os.Remove(filepath.Join(b.dir, p))
				} else {
					b.write(p, fmt.Sprintf("%s%d", b.name, n))
				}
				// One nobody else touches: must be there at the end
				if n == 30 {
					b.write("own-"+b.name, "mine")
				}
				time.Sleep(time.Duration(r.IntN(60)) * time.Millisecond)
			}
		})
	}
	wg.Wait()
	calm := 0
	eventually(t, "the same everywhere", func() bool {
		if x := boxes[0].tree(); x != "" && x == boxes[1].tree() && x == boxes[2].tree() {
			calm++
		} else {
			calm = 0
		}
		return calm > 25
	})
	for _, b := range boxes {
		if !strings.Contains(boxes[0].tree(), "own-"+b.name+"=mine") {
			t.Fatal("lost", b.name, boxes[0].tree())
		}
		if s, _ := b.m.Get("x"); len(s.Failed) > 0 {
			t.Fatal(s.Failed)
		}
	}
}

func TestLocalRefusesOutside(t *testing.T) {
	y := &sync_{spec: Spec{Roots: map[string]string{"r": "/base"}}}
	for _, p := range []string{"r/../x", "r//x", "r/a/../../x", "r", "q/x", `r/a\b`, "r/./x", "r//etc/passwd"} {
		if got := y.local(p); got != "" {
			t.Fatalf("%q → %q", p, got)
		}
	}
	if y.local("r/a/b.md") != filepath.FromSlash("/base/a/b.md") {
		t.Fatal(y.local("r/a/b.md"))
	}
}

func sum(s string) [32]byte { return sha256.Sum256([]byte(s)) }

func TestMergeRecords(t *testing.T) {
	l := func(ids ...string) string {
		out := ""
		for _, id := range ids {
			k, v, _ := strings.Cut(id, "=")
			out += fmt.Sprintf("{\"id\":%q,\"text\":%q}\n", k, v)
		}
		return out
	}
	got := mergeRecords(l("a", "b", "c", "d"), l("a", "c=mine", "d", "m"), l("a", "b", "c", "t"))
	if want := l("a", "c=mine", "t", "m"); got != want {
		t.Fatalf("%s want %s", got, want)
	}
}

// A small folder emptied waits for a yes too.
func TestEmptiedIsHeld(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	for _, p := range []string{"1", "2", "3"} {
		a.write(p, p)
	}
	b := newBox(t, "B", st)
	is(t, "1=1 2=2 3=3", a, b)
	for _, p := range []string{"1", "2", "3"} {
		os.Remove(filepath.Join(b.dir, p))
	}
	eventually(t, "held", func() bool { s, _ := b.m.Get("x"); return s.Held["r"] == 3 })
	is(t, "1=1 2=2 3=3", a)
	if err := b.m.Now("x", true); err != nil {
		t.Fatal(err)
	}
	is(t, "", a, b)
}

// Turned off, emptied and turned on again; or given another folder: nothing missing here is a deletion, nothing
// different here an edit.
func TestJoiningAgainDeletesNothing(t *testing.T) {
	st := miniotest.Start(t)
	quick(t)
	a := newBox(t, "A", st)
	a.write("one.txt", "1")
	a.write("two.txt", "2")
	b := newBox(t, "B", st)
	is(t, "one.txt=1 two.txt=2", a, b)
	spec, _ := b.m.spec("x")
	if err := b.m.Remove("x"); err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(b.dir, "one.txt"))
	b.write("two.txt", "mine")
	if err := b.m.Set(spec); err != nil {
		t.Fatal(err)
	}
	is(t, "one.txt=1 two (B).txt=mine two.txt=2", a, b)
	b.dir = filepath.Join(t.TempDir(), "new")
	if err := b.m.Place("x", map[string]string{"r": b.dir}); err != nil {
		t.Fatal(err)
	}
	is(t, "one.txt=1 two (B).txt=mine two.txt=2", a, b)
}
