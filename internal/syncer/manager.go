package syncer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/objstore"
)

// Secrets keeps the storages' secret keys (config.Secrets: secrets.json, never served).
type Secrets interface {
	Get(name string) string
	Set(name, value string) error
}

func secretName(id string) string { return "storage/" + id }

// Manager has the storages and the syncs of this computer, <GERDR_DIR>/sync/config.json.
type Manager struct {
	dir     string
	secrets Secrets
	hooks   Hooks

	opMu    sync.Mutex // one change of the set of syncs at a time (stopping one waits for it)
	mu      sync.Mutex
	c       conf
	running map[string]*sync_
	started bool
}

type conf struct {
	Computer struct {
		ID   string `json:"id"`
		Name string `json:"name,omitempty"` // "" = the computer's own name
	} `json:"computer"`
	Storages []objstore.Storage `json:"storages"`
	Syncs    []Spec             `json:"syncs"`
}

// Open reads the config; nothing runs until Start.
func Open(gerdrDir string, secrets Secrets, h Hooks) (*Manager, error) {
	m := &Manager{dir: filepath.Join(gerdrDir, "sync"), secrets: secrets, hooks: h, running: map[string]*sync_{}}
	if m.hooks.Wrote == nil {
		m.hooks.Wrote = func(Spec, string) {}
	}
	b, err := os.ReadFile(filepath.Join(m.dir, "config.json"))
	if err == nil {
		err = json.Unmarshal(b, &m.c)
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	return m, err
}

// save: m.mu is held.
func (m *Manager) save() error {
	if err := os.MkdirAll(m.dir, 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(m.c, "", "  ")
	p := filepath.Join(m.dir, "config.json")
	if err := os.WriteFile(p+".tmp", b, 0o600); err != nil {
		return err
	}
	return os.Rename(p+".tmp", p)
}

func (m *Manager) me() (Computer, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.c.Computer.ID == "" {
		m.c.Computer.ID = randomID()
		if err := m.save(); err != nil {
			return Computer{}, "", err
		}
	}
	name := m.c.Computer.Name
	if name == "" {
		name, _ = os.Hostname()
		name, _, _ = strings.Cut(name, ".")
	}
	if name == "" {
		name = "computer"
	}
	return Computer{Name: name, Joined: time.Now().UnixMilli()}, m.c.Computer.ID, nil
}

// Me is this computer as the storage knows it.
func (m *Manager) Me() (id, name string) {
	c, id, _ := m.me()
	return id, c.Name
}

// Start runs every sync that isn't paused.
func (m *Manager) Start() {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	m.started = true
	specs := slices.Clone(m.c.Syncs)
	m.mu.Unlock()
	for _, s := range specs {
		if err := m.run(s); err != nil {
			m.hooks.Log.Warn("sync: not started", "id", s.ID, "err", err)
		}
	}
}

// Stop ends them all; transfers carry on where they were next time.
func (m *Manager) Stop() {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	m.started = false
	ids := slices.Collect(maps.Keys(m.running))
	m.mu.Unlock()
	for _, id := range ids {
		m.halt(id)
	}
}

// halt stops one (opMu held).
func (m *Manager) halt(id string) {
	m.mu.Lock()
	y := m.running[id]
	delete(m.running, id)
	m.mu.Unlock()
	if y != nil {
		y.stop()
	}
}

// run (re)starts one as its spec says (opMu held).
func (m *Manager) run(s Spec) error {
	m.halt(s.ID)
	m.mu.Lock()
	started := m.started
	m.mu.Unlock()
	if s.Paused || !started {
		return nil
	}
	st, err := m.storage(s.Storage)
	if err != nil {
		return err
	}
	me, id, err := m.me()
	if err != nil {
		return err
	}
	y := newSync(m.dir, s, st, me, id, m.hooks)
	m.mu.Lock()
	m.running[s.ID] = y
	m.mu.Unlock()
	y.start()
	return nil
}

// Storages: without their secrets.
func (m *Manager) Storages() []objstore.Storage {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]objstore.Storage{}, m.c.Storages...)
}

func (m *Manager) storage(id string) (objstore.Storage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.c.Storages {
		if s.ID == id {
			s.Secret = m.secrets.Get(secretName(id))
			if s.Secret == "" {
				return s, fmt.Errorf("storage %s: its secret key is missing", s.Name)
			}
			return s, nil
		}
	}
	return objstore.Storage{}, fmt.Errorf("no storage %q", id)
}

// PutStorage tests a storage and saves it: a new one (no ID), or a changed one (secret "" = the one it has).
func (m *Manager) PutStorage(ctx context.Context, s objstore.Storage) (objstore.Storage, error) {
	if err := s.Validate(); err != nil {
		return s, err
	}
	if s.ID != "" && s.Secret == "" {
		s.Secret = m.secrets.Get(secretName(s.ID))
	}
	if s.Secret == "" {
		return s, errors.New("secret key: missing")
	}
	if s.Name = strings.TrimSpace(s.Name); s.Name == "" {
		s.Name = s.Bucket
	}
	if err := objstore.New(s).Test(ctx); err != nil {
		return s, err
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	if s.ID == "" {
		s.ID = randomID()[:8]
		m.c.Storages = append(m.c.Storages, s)
	} else if i := slices.IndexFunc(m.c.Storages, func(x objstore.Storage) bool { return x.ID == s.ID }); i >= 0 {
		m.c.Storages[i] = s
	} else {
		m.mu.Unlock()
		return s, fmt.Errorf("no storage %q", s.ID)
	}
	err := m.secrets.Set(secretName(s.ID), s.Secret)
	if err == nil {
		err = m.save()
	}
	specs := slices.Clone(m.c.Syncs)
	m.mu.Unlock()
	if err != nil {
		return s, err
	}
	for _, x := range specs {
		if x.Storage == s.ID {
			if err := m.run(x); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// TestStorage tries a saved storage again.
func (m *Manager) TestStorage(ctx context.Context, id string) error {
	s, err := m.storage(id)
	if err != nil {
		return err
	}
	return objstore.New(s).Test(ctx)
}

// RemoveStorage forgets a storage nothing syncs with. What is in the bucket stays.
func (m *Manager) RemoveStorage(id string) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.c.Syncs {
		if s.Storage == id {
			return fmt.Errorf("%s still syncs with it", s.ID)
		}
	}
	n := len(m.c.Storages)
	m.c.Storages = slices.DeleteFunc(m.c.Storages, func(s objstore.Storage) bool { return s.ID == id })
	if len(m.c.Storages) == n {
		return fmt.Errorf("no storage %q", id)
	}
	if err := m.save(); err != nil {
		return err
	}
	return m.secrets.Set(secretName(id), "")
}

func (m *Manager) spec(id string) (Spec, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.c.Syncs {
		if s.ID == id {
			s.Roots = maps.Clone(s.Roots)
			return s, true
		}
	}
	return Spec{}, false
}

// put saves a spec and runs it (opMu held).
func (m *Manager) put(s Spec) error {
	m.mu.Lock()
	if i := slices.IndexFunc(m.c.Syncs, func(x Spec) bool { return x.ID == s.ID }); i >= 0 {
		m.c.Syncs[i] = s
	} else {
		m.c.Syncs = append(m.c.Syncs, s)
	}
	err := m.save()
	m.mu.Unlock()
	if err != nil {
		return err
	}
	return m.run(s)
}

// Set makes or changes a sync. A folder that isn't there yet is made.
func (m *Manager) Set(s Spec) error {
	if s.ID == "" {
		return errors.New("id: missing")
	}
	if err := s.Validate(); err != nil {
		return err
	}
	if _, err := m.storage(s.Storage); err != nil {
		return err
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	for _, o := range m.c.Syncs {
		if o.ID != s.ID && o.Storage == s.Storage && o.Name == s.Name {
			m.mu.Unlock()
			return fmt.Errorf("%s already syncs as %q in this storage", o.ID, s.Name)
		}
	}
	m.mu.Unlock()
	old, had := m.spec(s.ID)
	// Only what is new: a folder synced before and gone is a folder missing, not an empty one
	for n, d := range s.Roots {
		if !had || old.Roots[n] != d {
			if err := os.MkdirAll(d, 0o755); err != nil {
				return err
			}
		}
	}
	// What was agreed on says "gone here = deleted" and "different here = edited", which is only true of the folder it
	// was agreed about. Found with a sync turned off, its folder emptied, and turned on again: it deleted everything on
	// the other computer. So joining starts from nothing (the same files agree again by their sha256), and so does a
	// folder that is somewhere else now.
	m.halt(s.ID)
	file := stateFile(m.dir, s)
	if !had || old.Storage != s.Storage || old.Name != s.Name {
		if err := os.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	} else {
		var moved []string
		for n, d := range s.Roots {
			if was := old.Roots[n]; was != "" && was != d {
				moved = append(moved, n)
			}
		}
		if err := forget(file, moved); err != nil {
			return err
		}
	}
	return m.put(s)
}

// forget drops what was agreed on about some roots.
func forget(file string, roots []string) error {
	b, err := os.ReadFile(file)
	if len(roots) == 0 || errors.Is(err, os.ErrNotExist) {
		return nil
	}
	var st state
	if err == nil {
		err = json.Unmarshal(b, &st)
	}
	if err != nil {
		return err
	}
	maps.DeleteFunc(st.Base, func(p string, _ baseEntry) bool {
		root, _, _ := strings.Cut(p, "/")
		return slices.Contains(roots, root)
	})
	if b, err = json.Marshal(st); err != nil {
		return err
	}
	return os.WriteFile(file, b, 0o600)
}

// Place says where folders of a sync are here; ones it has already keep going (a new path: it moved).
func (m *Manager) Place(id string, roots map[string]string) error {
	s, ok := m.spec(id)
	if !ok {
		return fmt.Errorf("no sync %q", id)
	}
	same := true
	for n, d := range roots {
		if s.Roots[n] != filepath.Clean(d) {
			same = false
		}
		s.Roots[n] = d
	}
	if same {
		return nil
	}
	return m.Set(s)
}

// Pause holds a sync, or lets it go on.
func (m *Manager) Pause(id string, paused bool) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	s, ok := m.spec(id)
	if !ok {
		return fmt.Errorf("no sync %q", id)
	}
	s.Paused = paused
	return m.put(s)
}

// Remove ends a sync. The files stay on both sides; what they agreed on is forgotten (see Set).
func (m *Manager) Remove(id string) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.halt(id)
	m.mu.Lock()
	defer m.mu.Unlock()
	n := len(m.c.Syncs)
	m.c.Syncs = slices.DeleteFunc(m.c.Syncs, func(s Spec) bool {
		if s.ID == id {
			_ = os.Remove(stateFile(m.dir, s))
		}
		return s.ID == id
	})
	if len(m.c.Syncs) == n {
		return fmt.Errorf("no sync %q", id)
	}
	return m.save()
}

// RenamePanel: a panel's sync follows its new key, with what was agreed on.
func (m *Manager) RenamePanel(from, to, fromDir, toDir string) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	s, ok := m.spec(from)
	if !ok {
		return
	}
	m.halt(from)
	old := stateFile(m.dir, s)
	s.ID, s.Panel = to, to
	for n, d := range s.Roots {
		if d == fromDir || strings.HasPrefix(d, fromDir+string(filepath.Separator)) {
			s.Roots[n] = toDir + strings.TrimPrefix(d, fromDir)
		}
	}
	_ = os.Rename(old, stateFile(m.dir, s))
	m.mu.Lock()
	m.c.Syncs = slices.DeleteFunc(m.c.Syncs, func(x Spec) bool { return x.ID == from })
	m.mu.Unlock()
	if err := m.put(s); err != nil {
		m.hooks.Log.Warn("sync: renamed panel", "from", from, "to", to, "err", err)
	}
}

// Now looks at both sides right away. deletes: files held back because many vanished at once are deleted elsewhere too.
func (m *Manager) Now(id string, deletes bool) error {
	m.mu.Lock()
	y := m.running[id]
	m.mu.Unlock()
	if y == nil {
		if _, ok := m.spec(id); !ok {
			return fmt.Errorf("no sync %q", id)
		}
		return errors.New("it is paused, or its storage isn't usable")
	}
	if deletes {
		y.mu.Lock()
		y.deletes = true
		y.mu.Unlock()
	}
	y.kick(true)
	return nil
}

// Touched: a file changed here (a panel's function wrote it): its sync looks sooner than the next round.
func (m *Manager) Touched(full string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, y := range m.running {
		for _, d := range y.spec.Roots {
			if strings.HasPrefix(full, d+string(filepath.Separator)) {
				time.AfterFunc(Settle+100*time.Millisecond, func() { y.kick(false) })
				return
			}
		}
	}
}

// Get is one sync's status.
func (m *Manager) Get(id string) (Status, bool) {
	s, ok := m.spec(id)
	if !ok {
		return Status{}, false
	}
	m.mu.Lock()
	y := m.running[id]
	m.mu.Unlock()
	if y != nil {
		return y.view(), true
	}
	st := Status{Spec: s, State: "paused", Unplaced: []string{}, Missing: []string{}, Conflicts: []Conflict{}, Computers: []string{}}
	if !s.Paused {
		st.State, st.Error = "error", "not running"
		if _, err := m.storage(s.Storage); err != nil {
			st.Error = err.Error()
		}
	}
	return st, true
}

func (m *Manager) List() []Status {
	m.mu.Lock()
	ids := make([]string, 0, len(m.c.Syncs))
	for _, s := range m.c.Syncs {
		ids = append(ids, s.ID)
	}
	m.mu.Unlock()
	sort.Strings(ids)
	out := []Status{}
	for _, id := range ids {
		if s, ok := m.Get(id); ok {
			out = append(out, s)
		}
	}
	return out
}

// Remote is what a storage has under a name, before joining it.
type Remote struct {
	Exists bool `json:"exists"`
	// Joined: this computer synced with it before
	Joined    bool              `json:"joined"`
	Files     map[string]string `json:"files"` // path → sha256
	Computers []string          `json:"computers"`
	Bytes     int64             `json:"bytes"`
}

// Peek reads it.
func (m *Manager) Peek(ctx context.Context, storage, name string) (Remote, error) {
	r := Remote{Files: map[string]string{}, Computers: []string{}}
	if !nameRe.MatchString(name) {
		return r, fmt.Errorf("name: letters, digits and . _ - only: %q", name)
	}
	st, err := m.storage(storage)
	if err != nil {
		return r, err
	}
	x, _, err := readIndex(ctx, objstore.New(st), name, "")
	if err != nil {
		return r, err
	}
	r.Exists = x.ID != ""
	me, _ := m.Me()
	_, r.Joined = x.Computers[me]
	for p, f := range x.Files {
		r.Files[p] = f.Sha
		r.Bytes += f.Size
	}
	for _, c := range x.Computers {
		r.Computers = append(r.Computers, c.Name)
	}
	sort.Strings(r.Computers)
	return r, nil
}
