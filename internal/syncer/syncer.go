// Package syncer keeps folders on this computer the same as a copy in object storage, and so the same on every
// computer that syncs with that copy (docs/dev/SYNC.md).
//
// The files stay ordinary files here: agents, Finder and video editors need real paths, and a panel that reads a
// hundred small files for one list can't do it over the network. What the storage holds for one sync:
//
//	<prefix>/<name>/index.json         every file's path → sha256, what was deleted, the computers (Index)
//	<prefix>/<name>/blobs/<ab>/<sha>   the contents, named by their sha256
//
// Contents never change under their name, so a reader can't see half of a write, and the only object two computers
// can fight over is the index: it is written with If-Match, and who loses reads it again and re-applies. A change
// is applied only where the index still has the version this computer last saw; anything else is settled by the next
// pass, which compares three things per file — here, there, and the last version both agreed on (the base).
package syncer

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/folder"
	"github.com/gerdr-dev/gerdr/internal/objstore"
)

// Tunables; tests shorten them.
var (
	Every     = 5 * time.Second  // how often the folders here are looked at
	RemoteDue = 20 * time.Second // how often the index there is asked for
	Settle    = 2 * time.Second  // a file changed more recently than this is still being written
	SettleBig = 10 * time.Second
	KeepGone  = 30 * 24 * time.Hour // deleted contents stay in the storage this long
)

const (
	// bigFile: files over it go one by one in a lane of their own, so a page's edit never waits for a video
	bigFile  = 8 << 20
	mergeMax = 1 << 20
	// Deleting this many files of one folder at once, and at least half of it (or all of it, however few), looks like a disk that isn't mounted or
	// a folder emptied by accident: it waits for a yes
	heldMin = 20
)

// File is one file in the index.
type File struct {
	Sha   string `json:"sha256"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"` // unix ms
	Mode  uint32 `json:"mode,omitempty"`
	By    string `json:"by,omitempty"` // the computer it came from (Index.Computers)
	// CopyOf: a conflict copy: the version of that file which lost when two computers changed it
	CopyOf string `json:"copyOf,omitempty"`
}

type Gone struct {
	Sha string `json:"sha256"`
	At  int64  `json:"at"`
	By  string `json:"by,omitempty"`
}

type Computer struct {
	Name   string `json:"name"`
	Joined int64  `json:"joined"`
}

// Index is index.json. A path is "<root>/<path in it>".
type Index struct {
	V         int                 `json:"v"`
	ID        string              `json:"id"` // made with it: a bucket emptied and filled again is not the one synced before
	Files     map[string]File     `json:"files"`
	Gone      map[string]Gone     `json:"gone,omitempty"`
	Computers map[string]Computer `json:"computers"`
}

func (x *Index) fill() {
	if x.Files == nil {
		x.Files = map[string]File{}
	}
	if x.Gone == nil {
		x.Gone = map[string]Gone{}
	}
	if x.Computers == nil {
		x.Computers = map[string]Computer{}
	}
}

// Spec is one thing being synced: some folders here and where they go.
type Spec struct {
	ID      string            `json:"id"`              // the panel's key, or what `gerdr sync add` named it
	Panel   string            `json:"panel,omitempty"` // the panel it is for ("" = set up by hand)
	Storage string            `json:"storage"`
	Name    string            `json:"name"`  // its folder in the storage: computers with the same one share it
	Roots   map[string]string `json:"roots"` // name there → absolute folder here
	// Merge: a local function of the panel that settles a text file changed on two computers ("sync.merge")
	Merge  string `json:"merge,omitempty"`
	Paused bool   `json:"paused,omitempty"`
}

var nameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// Validate checks a spec and makes its paths clean.
func (s *Spec) Validate() error {
	if !nameRe.MatchString(s.Name) || strings.Contains(s.Name, "..") {
		return fmt.Errorf("name: letters, digits and . _ - only: %q", s.Name)
	}
	if s.Roots == nil {
		s.Roots = map[string]string{}
	}
	for n, d := range s.Roots {
		if n == "" || strings.ContainsAny(n, "/\\\x00") || n == "." || n == ".." {
			return fmt.Errorf("bad folder name %q", n)
		}
		if !filepath.IsAbs(d) {
			return fmt.Errorf("need an absolute path for %s: %q", n, d)
		}
		s.Roots[n] = filepath.Clean(d)
	}
	for n, d := range s.Roots {
		for m, e := range s.Roots {
			if n != m && (d == e || strings.HasPrefix(e, d+string(filepath.Separator))) {
				return fmt.Errorf("%s (%s) is inside %s (%s)", m, e, n, d)
			}
		}
	}
	return nil
}

// baseEntry: the version of a file both sides last agreed on. Size and Mtime are the file's here (Mtime in ns), for
// the hash cache.
type baseEntry struct {
	Sha   string `json:"sha"`
	Size  int64  `json:"size,omitempty"`
	Mtime int64  `json:"mtime,omitempty"`
}

// state is what a sync remembers between runs, <GERDR_DIR>/sync/<hash>.json.
type state struct {
	IndexID string               `json:"indexId"`
	Etag    string               `json:"etag"`
	Index   Index                `json:"index"`
	Base    map[string]baseEntry `json:"base"`
	Copies  map[string]string    `json:"copies,omitempty"`  // conflict copies made here, not uploaded yet → what of
	Uploads map[string]string    `json:"uploads,omitempty"` // sha → multipart upload in progress
	Swept   int64                `json:"swept,omitempty"`   // when unused contents were last removed
}

// Progress of the big file moving now.
type Progress struct {
	Path string `json:"path"`
	Up   bool   `json:"up"`
	Done int64  `json:"done"`
	Size int64  `json:"size"`
}

// Status is what a person or a panel sees of a sync.
type Status struct {
	Spec
	// State: syncing (something is moving or waiting to), ok, offline, error, paused
	State    string    `json:"state"`
	Error    string    `json:"error,omitempty"`
	Synced   int64     `json:"synced,omitempty"` // unix ms: last time everything was compared and nothing was left to do
	Files    int       `json:"files"`            // in the storage
	Bytes    int64     `json:"bytes"`
	Up       int       `json:"up"` // files waiting to go
	UpBytes  int64     `json:"upBytes"`
	Down     int       `json:"down"`
	DownByte int64     `json:"downBytes"`
	Now      *Progress `json:"now,omitempty"`
	// Unplaced: folders there with no folder here yet (the panel says where: Place). Missing: folders here that aren't
	// where they were; nothing of theirs is taken as deleted.
	Unplaced []string `json:"unplaced"`
	Missing  []string `json:"missing"`
	// Held: this many files of a folder vanished at once; not deleted elsewhere until confirmed (Now with deletes)
	Held      map[string]int    `json:"held,omitempty"`
	Conflicts []Conflict        `json:"conflicts"`
	Failed    map[string]string `json:"failed,omitempty"` // path → why
	Computers []string          `json:"computers"`
	Computer  string            `json:"computer"` // this one's name
}

// Conflict: a file two computers changed; both versions are kept.
type Conflict struct {
	Path string `json:"path"` // <root>/<path>
	Copy string `json:"copy"`
	By   string `json:"by"` // whose version the copy is
}

// Hooks is what a sync needs from the rest of Gerdr.
type Hooks struct {
	Log *slog.Logger
	// Trash puts a file another computer deleted into this one's Trash
	Trash func(full string) error
	// Merge runs a panel's merge function; ok false = keep both
	Merge func(ctx context.Context, panel, fn string, in MergeInput) (text string, ok bool)
	// Wrote: a sync wrote or removed this file here
	Wrote func(s Spec, full string)
	// Changed: a sync's status is different now
	Changed func(Status)
	// Attention: folders to place, folders missing or conflicts changed
	Attention func(Status)
}

// MergeInput: a text file's three versions. Base "" with NoBase: they never agreed on one.
type MergeInput struct {
	Path   string `json:"path"`
	Base   string `json:"base"`
	NoBase bool   `json:"noBase"`
	Mine   string `json:"mine"`
	Theirs string `json:"theirs"`
	By     string `json:"by"` // the computer theirs is from
}

type sync_ struct {
	spec Spec
	c    *objstore.Client
	h    Hooks
	me   Computer
	myID string
	file string // where state is kept

	commitMu sync.Mutex // one index write at a time

	mu       sync.Mutex // everything below
	st       state
	busy     map[string]bool // paths the other lane is on
	queue    []op            // big files waiting, smallest first
	deletes  bool            // held deletions were confirmed
	status   Status
	asked    time.Time // when the index was last asked for
	told     string    // the status report last showed
	attended string    // what Attention was last told
	failed   map[string]failure
	// touched: paths this sync itself changed since the plan started reading the disk: what it read of them is old
	touched map[string]bool
	shown   time.Time

	wake   chan struct{}
	bigs   chan struct{}
	cancel context.CancelFunc
	done   chan struct{}
}

// failure: a file that couldn't be moved, left alone until then.
type failure struct {
	why   string
	until time.Time
}

type op struct {
	kind string // up | del | down | trash | conflict
	path string
	size int64
	mine folder.Entry
	base string
	live File // what the index has ("" Sha: nothing)
}

func stateFile(dir string, s Spec) string {
	h := sha256.Sum256([]byte(s.ID + "\x00" + s.Storage + "\x00" + s.Name))
	return filepath.Join(dir, hex.EncodeToString(h[:8])+".json")
}

func newSync(dir string, s Spec, st objstore.Storage, me Computer, myID string, h Hooks) *sync_ {
	y := &sync_{spec: s, c: objstore.New(st), h: h, me: me, myID: myID, file: stateFile(dir, s), busy: map[string]bool{}, failed: map[string]failure{}, touched: map[string]bool{}, wake: make(chan struct{}, 1), bigs: make(chan struct{}, 1), done: make(chan struct{})}
	if b, err := os.ReadFile(y.file); err == nil {
		_ = json.Unmarshal(b, &y.st)
	}
	y.fillState()
	for p, b := range y.st.Base {
		if full := y.local(p); full != "" && b.Mtime != 0 {
			folder.Seed(full, b.Size, time.Unix(0, b.Mtime), b.Sha)
		}
	}
	y.status = Status{State: "syncing"}
	return y
}

func (y *sync_) fillState() {
	y.st.Index.fill()
	if y.st.Base == nil {
		y.st.Base = map[string]baseEntry{}
	}
	if y.st.Copies == nil {
		y.st.Copies = map[string]string{}
	}
	if y.st.Uploads == nil {
		y.st.Uploads = map[string]string{}
	}
}

func (y *sync_) start() {
	ctx, cancel := context.WithCancel(context.Background())
	y.cancel = cancel
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); y.loop(ctx) }()
	go func() { defer wg.Done(); y.bigLane(ctx) }()
	go func() { wg.Wait(); close(y.done) }()
}

func (y *sync_) stop() { y.cancel(); <-y.done }

func (y *sync_) kick(remote bool) {
	y.mu.Lock()
	if remote {
		y.asked = time.Time{}
	}
	y.mu.Unlock()
	select {
	case y.wake <- struct{}{}:
	default:
	}
}

func (y *sync_) loop(ctx context.Context) {
	wait := time.Duration(0)
	for fails := 0; ; {
		select {
		case <-ctx.Done():
			return
		case <-y.wake:
		case <-time.After(wait):
		}
		again, err := y.pass(ctx)
		if ctx.Err() != nil {
			return
		}
		wait = Every
		if err != nil {
			fails++
			wait = min(Every<<min(fails, 4), time.Minute)
			y.h.Log.Warn("sync", "id", y.spec.ID, "err", err)
		} else {
			fails = 0
			if again {
				wait = 50 * time.Millisecond
			}
		}
		y.report(err)
	}
}

// local is where an index path is on this computer; "" when its folder has no place here or the path is no path at all
// (the index comes from outside).
func (y *sync_) local(p string) string {
	root, rel, ok := strings.Cut(p, "/")
	dir := y.spec.Roots[root]
	if !ok || dir == "" || rel != path.Clean(rel) || !filepath.IsLocal(filepath.FromSlash(rel)) || strings.ContainsAny(rel, "\\\x00") {
		return ""
	}
	return filepath.Join(dir, filepath.FromSlash(rel))
}

func rootOf(p string) string { r, _, _ := strings.Cut(p, "/"); return r }

// refresh gets the index when it is due, and notices a storage that isn't the one synced with before.
//
// Under commitMu: an index read before a commit and put in place after it would make what was just uploaded look
// deleted elsewhere.
func (y *sync_) refresh(ctx context.Context, force bool) error {
	y.commitMu.Lock()
	defer y.commitMu.Unlock()
	return y.refreshLocked(ctx, force)
}

func (y *sync_) refreshLocked(ctx context.Context, force bool) error {
	y.mu.Lock()
	due, etag := force || time.Since(y.asked) >= RemoteDue, y.st.Etag
	y.mu.Unlock()
	if !due {
		return nil
	}
	x, tag, err := y.fetchIndex(ctx, etag)
	if errors.Is(err, objstore.ErrNotModified) {
		y.mu.Lock()
		y.asked = time.Now()
		y.mu.Unlock()
		return nil
	}
	if err != nil {
		return err
	}
	y.mu.Lock()
	defer y.mu.Unlock()
	y.asked = time.Now()
	if x.ID != y.st.IndexID {
		// Emptied, or another one: what was agreed on means nothing there. Without this an emptied bucket would read as
		// "everything was deleted elsewhere" and the files here would go to the Trash.
		y.st.Base, y.st.Uploads = map[string]baseEntry{}, map[string]string{}
		y.st.IndexID = x.ID
	}
	y.st.Index, y.st.Etag = x, tag
	y.save()
	return nil
}

func (y *sync_) key(k string) string { return y.spec.Name + "/" + k }
func (y *sync_) blob(sha string) string {
	return y.key("blobs/" + sha[:2] + "/" + sha)
}

// fetchIndex: an index that isn't there is an empty one with no ID.
func (y *sync_) fetchIndex(ctx context.Context, etag string) (Index, string, error) {
	return readIndex(ctx, y.c, y.spec.Name, etag)
}

func readIndex(ctx context.Context, c *objstore.Client, name, etag string) (Index, string, error) {
	var x Index
	r, tag, err := c.Get(ctx, name+"/index.json", etag, 0)
	if errors.Is(err, fs.ErrNotExist) {
		x.fill()
		return x, "", nil
	}
	if err != nil {
		return x, "", err
	}
	defer r.Close()
	if err := json.NewDecoder(r).Decode(&x); err != nil {
		return x, "", fmt.Errorf("index.json: %w", err)
	}
	if x.V != 1 {
		return x, "", fmt.Errorf("index.json: version %d, this Gerdr knows 1: update Gerdr", x.V)
	}
	x.fill()
	return x, tag, nil
}

// change is one path's new state for the index: File, or nil for deleted. was: the sha this computer saw there.
type change struct {
	path string
	was  string
	file *File
}

// commit writes changes into the index, each only where the index still has what this computer saw, and returns the
// ones that are in it now.
func (y *sync_) commit(ctx context.Context, cs []change) (map[string]bool, error) {
	y.commitMu.Lock()
	defer y.commitMu.Unlock()
	for try := 0; try < 10; try++ {
		y.mu.Lock()
		b, _ := json.Marshal(y.st.Index)
		etag, known := y.st.Etag, y.st.IndexID
		y.mu.Unlock()
		var x Index
		_ = json.Unmarshal(b, &x)
		x.fill()
		dirty := false
		if x.ID == "" {
			x.V, x.ID, dirty = 1, randomID(), true
		}
		if c := x.Computers[y.myID]; c.Name != y.me.Name {
			x.Computers[y.myID], dirty = y.me, true
		}
		in := map[string]bool{}
		now := time.Now().UnixMilli()
		for _, c := range cs {
			cur := x.Files[c.path].Sha
			want := ""
			if c.file != nil {
				want = c.file.Sha
			}
			switch {
			case cur == want:
				in[c.path] = true
			case cur != c.was:
			case c.file == nil:
				delete(x.Files, c.path)
				x.Gone[c.path] = Gone{Sha: cur, At: now, By: y.myID}
				in[c.path], dirty = true, true
			default:
				f := *c.file
				f.By = y.myID
				x.Files[c.path] = f
				delete(x.Gone, c.path)
				in[c.path], dirty = true, true
			}
		}
		if !dirty {
			return in, nil
		}
		for p, g := range x.Gone {
			if now-g.At > KeepGone.Milliseconds() {
				delete(x.Gone, p)
			}
		}
		b, _ = json.Marshal(x)
		cond := objstore.Cond{IfMatch: etag, IfNew: etag == ""}
		tag, err := y.c.PutBytes(ctx, y.key("index.json"), b, cond)
		if errors.Is(err, objstore.ErrPrecondition) || (errors.Is(err, fs.ErrNotExist) && etag != "") {
			if err := y.refreshLocked(ctx, true); err != nil {
				return nil, err
			}
			y.mu.Lock()
			other := known != "" && y.st.IndexID != known
			y.mu.Unlock()
			if other {
				return nil, errors.New("the storage was emptied or replaced; comparing again")
			}
			continue
		}
		if err != nil {
			return nil, err
		}
		y.mu.Lock()
		y.st.Index, y.st.Etag, y.st.IndexID = x, tag, x.ID
		y.save()
		y.mu.Unlock()
		return in, nil
	}
	return nil, errors.New("the index kept changing; trying again later")
}

func randomID() string { b := make([]byte, 8); _, _ = rand.Read(b); return hex.EncodeToString(b) }

// save writes the state; y.mu is held.
func (y *sync_) save() {
	b, _ := json.Marshal(y.st)
	tmp := y.file + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err == nil {
		err = os.Rename(tmp, y.file)
		if err != nil {
			y.h.Log.Warn("sync: state not saved", "err", err)
		}
	}
}

// pass looks at both sides once and does what is small; big files are queued for the other lane. again: there is more
// to do right away.
func (y *sync_) pass(ctx context.Context) (again bool, err error) {
	if err := y.refresh(ctx, false); err != nil {
		return false, err
	}
	y.mu.Lock()
	id := y.st.IndexID
	joined := y.st.Index.Computers[y.myID].Name == y.me.Name
	y.mu.Unlock()
	if id == "" || !joined {
		if _, err := y.commit(ctx, nil); err != nil {
			return false, err
		}
	}
	ops, unsettled, err := y.plan()
	if err != nil {
		return false, err
	}
	var small, big []op
	for _, o := range ops {
		if o.size > bigFile && (o.kind == "up" || o.kind == "down" || o.kind == "conflict") {
			big = append(big, o)
		} else {
			small = append(small, o)
		}
	}
	y.mu.Lock()
	y.queue = big
	y.count(ops)
	y.mu.Unlock()
	if len(ops) > 0 {
		y.show(false)
	}
	if len(big) > 0 {
		select {
		case y.bigs <- struct{}{}:
		default:
		}
	}
	if err := y.small(ctx, small); err != nil {
		return false, err
	}
	y.mu.Lock()
	sweep := time.Since(time.UnixMilli(y.st.Swept)) > 24*time.Hour
	y.mu.Unlock()
	if sweep {
		if err := y.sweep(ctx); err != nil {
			return false, err
		}
	}
	y.mu.Lock()
	defer y.mu.Unlock()
	if len(ops) == 0 && !unsettled {
		y.status.Synced = time.Now().UnixMilli()
	}
	// Something was done: what it uncovers (a conflict copy to upload) follows at once. What failed is left out of the
	// next plan for a while, so this ends.
	return len(small) > 0, nil
}

// count: what is left to move. y.mu is held.
func (y *sync_) count(ops []op) {
	s := &y.status
	s.Up, s.UpBytes, s.Down, s.DownByte = 0, 0, 0, 0
	for _, o := range ops {
		switch o.kind {
		case "up", "conflict":
			s.Up++
			s.UpBytes += o.mine.Size
		case "down":
			s.Down++
			s.DownByte += o.size
		}
	}
}

// plan compares here, there and the base, and says what to do.
func (y *sync_) plan() (ops []op, unsettled bool, err error) {
	y.mu.Lock()
	y.touched = map[string]bool{}
	y.mu.Unlock()
	here := map[string]folder.Entry{}
	roots := map[string]bool{} // folders that are here and could be read
	var missing []string
	for name, dir := range y.spec.Roots {
		if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
			missing = append(missing, name)
			continue
		}
		es, err := folder.WalkWith(dir, folder.Options{})
		if err != nil {
			return nil, false, fmt.Errorf("%s: %w", dir, err)
		}
		roots[name] = true
		for _, e := range es {
			here[name+"/"+e.Path] = e
		}
	}
	sort.Strings(missing)
	now := time.Now()

	y.mu.Lock()
	defer y.mu.Unlock()
	x := &y.st.Index
	unplaced := map[string]bool{}
	all := map[string]bool{}
	for p := range here {
		all[p] = true
	}
	for p := range y.st.Base {
		all[p] = true
	}
	for p := range x.Files {
		all[p] = true
		if y.spec.Roots[rootOf(p)] == "" {
			unplaced[rootOf(p)] = true
		}
	}
	inBase, dels := map[string]int{}, map[string]int{}
	saved := false
	for p := range all {
		root := rootOf(p)
		if !roots[root] || y.busy[p] || y.touched[p] {
			continue
		}
		full := y.local(p)
		if full == "" {
			continue
		}
		mine, isHere := here[p]
		live, base := x.Files[p], y.st.Base[p]
		if base.Sha != "" {
			inBase[root]++
		}
		if !isHere {
			// Not listed is not the same as deleted: it may be ignored since, or in a folder that can't be read
			if _, err := os.Lstat(full); !errors.Is(err, fs.ErrNotExist) {
				continue
			}
		} else {
			settle := Settle
			if mine.Size > bigFile {
				settle = SettleBig
			}
			if age := now.Sub(time.UnixMilli(mine.Mtime)); mine.Sha != base.Sha && mine.Sha != live.Sha && age >= 0 && age < settle {
				unsettled = true
				continue
			}
		}
		o := op{path: p, size: max(mine.Size, live.Size), mine: mine, base: base.Sha, live: live}
		switch {
		case mine.Sha == live.Sha:
			if base.Sha != mine.Sha || (isHere && base.Mtime == 0) {
				y.agree(p, mine.Sha, full)
				saved = true
			}
			delete(y.failed, p)
			continue
		case mine.Sha == base.Sha: // only there changed
			o.kind = "down"
			if live.Sha == "" {
				o.kind = "trash"
			}
		case live.Sha == base.Sha: // only here changed
			o.kind = "up"
			if !isHere {
				o.kind = "del"
				dels[root]++
			}
		case !isHere: // deleted here, changed there: the change wins
			o.kind = "down"
		case live.Sha == "": // deleted there, changed here: the change wins
			o.kind = "up"
		default:
			o.kind = "conflict"
		}
		if f, ok := y.failed[p]; ok {
			if now.Before(f.until) {
				unsettled = true
				continue
			}
			delete(y.failed, p)
		}
		ops = append(ops, o)
	}
	for p := range y.failed {
		if !all[p] {
			delete(y.failed, p)
		}
	}
	held := map[string]int{}
	if !y.deletes {
		for root, n := range dels {
			if n >= heldMin && n*2 >= inBase[root] || n > 2 && n == inBase[root] {
				held[root] = n
			}
		}
	}
	if len(held) > 0 {
		kept := ops[:0]
		for _, o := range ops {
			if o.kind != "del" || held[rootOf(o.path)] == 0 {
				kept = append(kept, o)
			}
		}
		ops = kept
	} else {
		y.deletes = false
	}
	if saved {
		y.save()
	}
	sort.Slice(ops, func(i, j int) bool {
		if ops[i].size != ops[j].size {
			return ops[i].size < ops[j].size
		}
		return ops[i].path < ops[j].path
	})
	y.status.Held, y.status.Missing, y.status.Unplaced = held, missing, keys(unplaced)
	y.status.Conflicts = nil
	for p, f := range x.Files {
		if f.CopyOf != "" {
			y.status.Conflicts = append(y.status.Conflicts, Conflict{Path: f.CopyOf, Copy: p, By: x.Computers[f.By].Name})
		}
	}
	sort.Slice(y.status.Conflicts, func(i, j int) bool { return y.status.Conflicts[i].Copy < y.status.Conflicts[j].Copy })
	return ops, unsettled, nil
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// agree records that both sides have sha of p ("" = both have nothing). y.mu is held.
func (y *sync_) agree(p, sha, full string) {
	y.touched[p] = true
	if sha == "" {
		delete(y.st.Base, p)
		return
	}
	b := baseEntry{Sha: sha}
	if fi, err := os.Stat(full); err == nil {
		if h, err := folder.Hash(full, fi); err == nil && h == sha {
			b.Size, b.Mtime = fi.Size(), fi.ModTime().UnixNano()
		}
	}
	y.st.Base[p] = b
	delete(y.st.Copies, p)
}

// small does the ops that are quick, uploads first in batches of one index write.
func (y *sync_) small(ctx context.Context, ops []op) error {
	var cs []change
	flush := func() error {
		if len(cs) == 0 {
			return nil
		}
		in, err := y.commit(ctx, cs)
		if err != nil {
			return err
		}
		y.mu.Lock()
		for _, c := range cs {
			if in[c.path] {
				sha := ""
				if c.file != nil {
					sha = c.file.Sha
				}
				y.agree(c.path, sha, y.local(c.path))
			}
		}
		y.save()
		y.mu.Unlock()
		cs = nil
		return nil
	}
	var bytes int64
	for _, o := range ops {
		switch o.kind {
		case "up":
			f, err := y.upload(ctx, o, nil)
			if err != nil {
				if fatal(ctx, err) {
					return errors.Join(err, flush())
				}
				y.fail(o.path, err)
				continue
			}
			cs = append(cs, change{o.path, o.live.Sha, f})
			bytes += o.size
		case "del":
			cs = append(cs, change{o.path, o.live.Sha, nil})
		}
		if len(cs) >= 200 || bytes > 32<<20 {
			if err := flush(); err != nil {
				return err
			}
			bytes = 0
			y.show(false)
		}
	}
	if err := flush(); err != nil {
		return err
	}
	n := 0
	defer func() {
		y.mu.Lock()
		y.save()
		y.mu.Unlock()
	}()
	for _, o := range ops {
		var err error
		switch o.kind {
		case "down":
			err = y.download(ctx, o, nil)
		case "trash":
			err = y.trash(o)
		case "conflict":
			err = y.conflict(ctx, o)
		default:
			continue
		}
		if err != nil {
			if fatal(ctx, err) {
				return err
			}
			y.fail(o.path, err)
			continue
		}
		if n++; n%50 == 0 {
			y.mu.Lock()
			y.save()
			y.mu.Unlock()
			y.show(false)
		}
	}
	return nil
}

func (y *sync_) fail(p string, err error) {
	wait := 30 * time.Second
	if errors.Is(err, objstore.ErrSource) || errors.Is(err, errMoved) {
		wait = Settle // it is being written: seen as it is then
	}
	y.mu.Lock()
	y.failed[p] = failure{err.Error(), time.Now().Add(wait)}
	y.mu.Unlock()
}

// fatal: not about this one file; the whole pass stops and tries later.
func fatal(ctx context.Context, err error) bool {
	if ctx.Err() != nil || errors.Is(err, objstore.ErrStalled) {
		return true
	}
	var e *objstore.Error
	var n net.Error
	var u *url.Error
	return errors.As(err, &e) || errors.As(err, &u) || (errors.As(err, &n) && !errors.Is(err, fs.ErrPermission))
}

func (y *sync_) bigLane(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-y.bigs:
		}
		for ctx.Err() == nil {
			y.mu.Lock()
			if len(y.queue) == 0 {
				y.mu.Unlock()
				break
			}
			o := y.queue[0]
			y.queue = y.queue[1:]
			y.busy[o.path] = true
			y.status.Now = &Progress{Path: o.path, Up: o.kind == "up", Size: o.size}
			y.mu.Unlock()
			y.show(true)
			moved := func(n int64) {
				y.mu.Lock()
				if y.status.Now != nil {
					y.status.Now.Done = n
				}
				y.mu.Unlock()
				y.show(false)
			}
			var err error
			if o.kind == "up" {
				var f *File
				if f, err = y.upload(ctx, o, moved); err == nil {
					var in map[string]bool
					if in, err = y.commit(ctx, []change{{o.path, o.live.Sha, f}}); err == nil && in[o.path] {
						y.mu.Lock()
						y.agree(o.path, f.Sha, y.local(o.path))
						y.mu.Unlock()
					}
				}
			} else if o.kind == "conflict" {
				err = y.conflict(ctx, o)
			} else {
				err = y.download(ctx, o, moved)
			}
			y.mu.Lock()
			delete(y.busy, o.path)
			y.status.Now = nil
			y.save()
			y.mu.Unlock()
			if err != nil && ctx.Err() == nil {
				y.h.Log.Warn("sync: big file", "path", o.path, "err", err)
				y.fail(o.path, err)
				if fatal(ctx, err) {
					break // the next pass queues it again
				}
			}
			y.show(true)
		}
		y.kick(false)
	}
}

// upload puts a file's content in the storage (when no file there has it) and returns its entry for the index.
func (y *sync_) upload(ctx context.Context, o op, moved func(int64)) (*File, error) {
	y.mu.Lock()
	there := false
	for _, f := range y.st.Index.Files {
		if f.Sha == o.mine.Sha {
			// Only a file in the index vouches for a content: one nobody names may be swept away any moment
			there = true
			break
		}
	}
	upload := y.st.Uploads[o.mine.Sha]
	copyOf := y.st.Copies[o.path]
	if copyOf == "" {
		copyOf = y.st.Index.Files[o.path].CopyOf
	}
	y.mu.Unlock()
	out := &File{Sha: o.mine.Sha, Size: o.mine.Size, Mtime: o.mine.Mtime, Mode: o.mine.Mode, CopyOf: copyOf}
	if there {
		return out, nil
	}
	f, err := os.Open(y.local(o.path))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if fi, err := f.Stat(); err != nil || fi.Size() != o.mine.Size {
		return nil, objstore.ErrSource
	}
	if o.mine.Size <= objstore.PartSize {
		b, err := io.ReadAll(f)
		if err != nil {
			return nil, err
		}
		if h := sha256.Sum256(b); hex.EncodeToString(h[:]) != o.mine.Sha {
			return nil, objstore.ErrSource
		}
		_, err = y.c.PutBytes(ctx, y.blob(o.mine.Sha), b, objstore.Cond{})
		return out, err
	}
	if moved == nil {
		moved = func(int64) {}
	}
	started := func(id string) {
		y.mu.Lock()
		if id == "" {
			delete(y.st.Uploads, o.mine.Sha)
		} else {
			y.st.Uploads[o.mine.Sha] = id
		}
		y.save()
		y.mu.Unlock()
	}
	return out, y.c.PutParts(ctx, y.blob(o.mine.Sha), f, o.mine.Size, o.mine.Sha, upload, started, moved)
}

var errMoved = errors.New("the file changed here while the other version was on its way")

// same: is the file here still what the plan saw ("" = not there)?
func same(full, sha string) bool {
	fi, err := os.Lstat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return sha == ""
	}
	if err != nil || !fi.Mode().IsRegular() || sha == "" {
		return false
	}
	h, err := folder.Hash(full, fi)
	return err == nil && h == sha
}

// fetch brings a content into a temporary file next to where it goes, so putting it there is one rename. A big one cut
// off is carried on from where it stopped.
func (y *sync_) fetch(ctx context.Context, o op, moved func(int64)) (root *os.Root, tmp string, err error) {
	name, rel, _ := strings.Cut(o.path, "/")
	// Through os.Root: a symlink inside the folder can't lead a write out of it
	root, err = os.OpenRoot(y.spec.Roots[name])
	if err != nil {
		return nil, "", err
	}
	defer func() {
		if err != nil {
			root.Close()
		}
	}()
	dir := path.Dir(rel)
	if dir != "." {
		if err = root.MkdirAll(dir, 0o755); err != nil {
			return
		}
	}
	tmp = path.Join(dir, ".gerdr-tmp-"+o.live.Sha[:16])
	f, err := root.OpenFile(tmp, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	h := sha256.New()
	at, err := io.Copy(h, f)
	if err != nil {
		return
	}
	if at > o.live.Size || o.live.Size <= bigFile {
		if err = f.Truncate(0); err != nil {
			return
		}
		_, _ = f.Seek(0, io.SeekStart)
		h.Reset()
		at = 0
	}
	if at < o.live.Size {
		var r io.ReadCloser
		if r, _, err = y.c.Get(ctx, y.blob(o.live.Sha), "", at); err != nil {
			return
		}
		w := io.MultiWriter(f, h)
		buf := make([]byte, 256<<10)
		for {
			n, rerr := r.Read(buf)
			if n > 0 {
				if _, err = w.Write(buf[:n]); err != nil {
					r.Close()
					return
				}
				at += int64(n)
				if moved != nil {
					moved(at)
				}
			}
			if rerr == io.EOF {
				break
			}
			if rerr != nil {
				r.Close()
				err = &url.Error{Op: "Get", URL: o.path, Err: rerr}
				return
			}
		}
		r.Close()
	}
	if hex.EncodeToString(h.Sum(nil)) != o.live.Sha {
		_ = root.Remove(tmp)
		err = errors.New("what came down isn't the file the index names")
		return
	}
	if err = f.Close(); err != nil {
		return
	}
	if o.live.Mode != 0 {
		_ = root.Chmod(tmp, os.FileMode(o.live.Mode).Perm()|0o600)
	}
	if o.live.Mtime > 0 {
		t := time.UnixMilli(o.live.Mtime)
		_ = root.Chtimes(tmp, t, t)
	}
	return root, tmp, nil
}

func (y *sync_) download(ctx context.Context, o op, moved func(int64)) error {
	root, tmp, err := y.fetch(ctx, o, moved)
	if err != nil {
		return err
	}
	defer root.Close()
	full := y.local(o.path)
	if !same(full, o.mine.Sha) {
		_ = root.Remove(tmp)
		return errMoved
	}
	_, rel, _ := strings.Cut(o.path, "/")
	if err := root.Rename(tmp, rel); err != nil {
		return err
	}
	y.landed(o.path, o.live.Sha, full)
	return nil
}

func (y *sync_) landed(p, sha, full string) {
	y.mu.Lock()
	y.agree(p, sha, full)
	y.mu.Unlock()
	y.h.Wrote(y.spec, full)
}

func (y *sync_) trash(o op) error {
	full := y.local(o.path)
	if !same(full, o.mine.Sha) {
		return errMoved
	}
	if err := y.h.Trash(full); err != nil {
		return err
	}
	// Folders left empty go too, up to the synced folder itself
	top := y.spec.Roots[rootOf(o.path)]
	for d := filepath.Dir(full); d != top && strings.HasPrefix(d, top); d = filepath.Dir(d) {
		_ = os.Remove(filepath.Join(d, ".DS_Store"))
		if os.Remove(d) != nil {
			break
		}
	}
	y.landed(o.path, "", full)
	return nil
}

// conflict: both sides changed a file. A text the panel can merge is merged; else the version that was there first
// keeps the name and this computer's goes beside it as "name (computer).ext", for every computer to see.
func (y *sync_) conflict(ctx context.Context, o op) error {
	full := y.local(o.path)
	if strings.HasSuffix(o.path, "/.gerdr/folder.json") {
		// The same folder opened on two computers before they met: it is one folder, with the identity that was there first
		return y.download(ctx, o, nil)
	}
	if text, ok, err := y.merged(ctx, o, full); err != nil {
		return err
	} else if ok {
		if !same(full, o.mine.Sha) {
			return errMoved
		}
		if err := writeOver(full, text); err != nil {
			return err
		}
		// Theirs is in it, so theirs is what this is a change of: the next pass sends it up
		y.mu.Lock()
		y.st.Base[o.path] = baseEntry{Sha: o.live.Sha}
		y.touched[o.path] = true
		y.mu.Unlock()
		y.h.Wrote(y.spec, full)
		return nil
	}
	root, tmp, err := y.fetch(ctx, o, nil)
	if err != nil {
		return err
	}
	defer root.Close()
	if !same(full, o.mine.Sha) {
		_ = root.Remove(tmp)
		return errMoved
	}
	_, rel, _ := strings.Cut(o.path, "/")
	as := folder.ConflictName(rel, y.me.Name)
	for n := 2; ; n++ {
		if _, err := root.Lstat(as); errors.Is(err, fs.ErrNotExist) {
			break
		}
		as = folder.ConflictName(rel, fmt.Sprintf("%s %d", y.me.Name, n))
	}
	y.mu.Lock()
	y.st.Copies[rootOf(o.path)+"/"+as] = o.path
	y.save()
	y.mu.Unlock()
	if err := root.Rename(rel, as); err != nil {
		return err
	}
	if err := root.Rename(tmp, rel); err != nil {
		return err
	}
	y.h.Wrote(y.spec, y.local(rootOf(o.path)+"/"+as))
	y.landed(o.path, o.live.Sha, full)
	return nil
}

func (y *sync_) merged(ctx context.Context, o op, full string) (string, bool, error) {
	records := strings.HasSuffix(o.path, "/.gerdr/items.jsonl")
	if (!records && (y.spec.Merge == "" || y.h.Merge == nil)) || max(o.mine.Size, o.live.Size) > mergeMax {
		return "", false, nil
	}
	mine, err := os.ReadFile(full)
	if err != nil || !utf8.Valid(mine) {
		return "", false, err
	}
	get := func(sha string) ([]byte, error) {
		r, _, err := y.c.Get(ctx, y.blob(sha), "", 0)
		if err != nil {
			return nil, err
		}
		defer r.Close()
		return io.ReadAll(io.LimitReader(r, mergeMax+1))
	}
	theirs, err := get(o.live.Sha)
	if err != nil || !utf8.Valid(theirs) {
		return "", false, err
	}
	in := MergeInput{Path: o.path, Mine: string(mine), Theirs: string(theirs), NoBase: true}
	if o.base != "" {
		// Swept away by now, after a long time apart: merged without it
		if b, err := get(o.base); err == nil && len(b) <= mergeMax && utf8.Valid(b) {
			in.Base, in.NoBase = string(b), false
		} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return "", false, err
		}
	}
	if records {
		return mergeRecords(in.Base, in.Mine, in.Theirs), true, nil
	}
	y.mu.Lock()
	in.By = y.st.Index.Computers[o.live.By].Name
	y.mu.Unlock()
	text, ok := y.h.Merge(ctx, y.spec.Panel, y.spec.Merge, in)
	return text, ok, nil
}

// mergeRecords merges a folder's records (internal/artifacts items.jsonl), one JSON with an id per line: what either side
// added, minus what either removed; one edited here keeps this side's.
func mergeRecords(base, mine, theirs string) string {
	parse := func(s string) (ids []string, by map[string]string) {
		by = map[string]string{}
		for _, l := range strings.Split(s, "\n") {
			if l = strings.TrimSpace(l); l == "" {
				continue
			}
			var it struct{ ID string }
			_ = json.Unmarshal([]byte(l), &it)
			if it.ID == "" {
				it.ID = l
			}
			if _, ok := by[it.ID]; !ok {
				ids = append(ids, it.ID)
			}
			by[it.ID] = l
		}
		return
	}
	_, b := parse(base)
	mi, m := parse(mine)
	ti, t := parse(theirs)
	var out strings.Builder
	for _, id := range ti {
		l := t[id]
		if own, ok := m[id]; ok {
			if own != b[id] {
				l = own
			}
		} else if b[id] == l {
			continue // removed here
		}
		out.WriteString(l + "\n")
	}
	for _, id := range mi {
		if _, ok := t[id]; !ok && b[id] != m[id] {
			out.WriteString(m[id] + "\n")
		}
	}
	return out.String()
}

func writeOver(full, text string) error {
	tmp := filepath.Join(filepath.Dir(full), ".gerdr-tmp-"+randomID())
	mode := os.FileMode(0o644)
	if fi, err := os.Stat(full); err == nil {
		mode = fi.Mode().Perm()
	}
	if err := os.WriteFile(tmp, []byte(text), mode); err != nil {
		return err
	}
	if err := os.Rename(tmp, full); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// sweep removes contents no file has: replaced versions, and deleted files after KeepGone. A content just uploaded by
// another computer isn't in the index yet, so only old ones are looked at; one named again is uploaded again (upload),
// which makes it new.
func (y *sync_) sweep(ctx context.Context) error {
	list, err := y.c.List(ctx, y.key("blobs/"))
	if err != nil {
		return err
	}
	if err := y.refresh(ctx, true); err != nil {
		return err
	}
	used := map[string]bool{}
	y.mu.Lock()
	id := y.st.IndexID
	for _, f := range y.st.Index.Files {
		used[f.Sha] = true
	}
	for _, g := range y.st.Index.Gone {
		used[g.Sha] = true
	}
	y.mu.Unlock()
	if id == "" {
		return nil
	}
	n := 0
	for _, o := range list {
		if used[path.Base(o.Key)] || time.Since(o.Modified) < KeepGone {
			continue
		}
		if err := y.c.Delete(ctx, o.Key); err != nil {
			return err
		}
		n++
	}
	if n > 0 {
		y.h.Log.Info("sync: unused contents removed", "id", y.spec.ID, "n", n)
	}
	y.mu.Lock()
	y.st.Swept = time.Now().UnixMilli()
	y.save()
	y.mu.Unlock()
	return nil
}

// report sets the state after a pass and tells who listens.
func (y *sync_) report(err error) {
	y.mu.Lock()
	s := &y.status
	s.Error = ""
	var e *objstore.Error
	switch {
	case err != nil && !errors.As(err, &e) && fatal(context.Background(), err):
		s.State, s.Error = "offline", err.Error()
	case err != nil:
		s.State, s.Error = "error", err.Error()
	case len(y.queue) > 0 || s.Now != nil:
		s.State = "syncing"
	default:
		s.State = "ok"
	}
	y.mu.Unlock()
	st := y.view()
	// Every round ends here; listeners hear of it only when something is different
	quiet := st
	quiet.Synced = 0
	q, _ := json.Marshal(quiet)
	y.mu.Lock()
	same := string(q) == y.told
	y.told = string(q)
	y.mu.Unlock()
	if !same {
		y.show(true)
	}
	b, _ := json.Marshal([]any{st.Unplaced, st.Missing, st.Conflicts})
	y.mu.Lock()
	news := err == nil && string(b) != y.attended
	if news {
		y.attended = string(b)
	}
	y.mu.Unlock()
	if news && y.h.Attention != nil {
		y.h.Attention(st)
	}
}

// show tells the listeners how it stands, at most once a second unless now.
func (y *sync_) show(now bool) {
	if y.h.Changed == nil {
		return
	}
	y.mu.Lock()
	if !now && time.Since(y.shown) < time.Second {
		y.mu.Unlock()
		return
	}
	y.shown = time.Now()
	y.mu.Unlock()
	y.h.Changed(y.view())
}

func (y *sync_) view() Status {
	y.mu.Lock()
	defer y.mu.Unlock()
	s := y.status
	s.Spec = y.spec
	if s.Now != nil {
		p := *s.Now
		s.Now = &p
		s.State = "syncing"
	}
	s.Files, s.Bytes = len(y.st.Index.Files), 0
	for _, f := range y.st.Index.Files {
		s.Bytes += f.Size
	}
	s.Computers = []string{}
	for _, c := range y.st.Index.Computers {
		s.Computers = append(s.Computers, c.Name)
	}
	sort.Strings(s.Computers)
	s.Computer = y.me.Name
	s.Failed = map[string]string{}
	for k, v := range y.failed {
		s.Failed[k] = v.why
	}
	if s.Unplaced == nil {
		s.Unplaced = []string{}
	}
	if s.Missing == nil {
		s.Missing = []string{}
	}
	s.Conflicts = append([]Conflict{}, s.Conflicts...)
	return s
}
