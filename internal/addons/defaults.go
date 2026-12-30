package addons

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// DefaultAddons: add-ons from the default store that every Gerdr gets without being asked, installed in the background
// when the backend starts. Each is installed once per computer: a person who uninstalls one doesn't get it back (the
// state file remembers it was offered), and a folder of that name already there is left alone. Failing (offline, the
// store removed, the store no longer has it) is only logged and tried again on the next start: nobody asked for it, so
// nobody is shown an error.
//
// usage-meter (额度): the plan quotas on the rail, which most people want in sight and few find in the store
// (2026-12-06).
var DefaultAddons = []string{"usage-meter"}

// defaultsStore: where DefaultAddons come from (a variable so tests can point it at a local folder).
var defaultsStore = DefaultStore

// InstallDefaults installs the DefaultAddons this computer hasn't been offered yet. Meant to run in its own goroutine.
func (m *Manager) InstallDefaults(ctx context.Context) {
	m.updateBundled()
	st := m.readState()
	if !slices.Contains(st.stores(), defaultsStore) {
		return // the person removed the default store: they chose their own add-ons
	}
	var todo []string
	for _, id := range DefaultAddons {
		if slices.Contains(st.Offered, id) {
			continue
		}
		if _, err := os.Stat(filepath.Join(m.dir, id)); err == nil {
			m.markOffered(id) // already here (installed by hand, or made locally): never touch it
			continue
		}
		todo = append(todo, id)
	}
	if len(todo) == 0 {
		return
	}
	// The store's cache may be old or missing: fetch it once before installing (one request to codeload)
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	if err := m.RefreshStore(ctx, defaultsStore); err != nil {
		m.logWarn("default add-ons: refresh store", "err", err)
		if _, err := os.Stat(m.storeRoot(defaultsStore)); err != nil {
			return // nothing cached either: next start
		}
	}
	for _, id := range todo {
		if err := m.InstallFromStore(defaultsStore, id, false); err != nil {
			m.logWarn("default add-ons: install", "id", id, "err", err)
			continue
		}
		m.markOffered(id)
		m.logInfo("default add-ons: installed", "id", id)
	}
}

// updateBundled: add-ons that came with the App (an edition's own folder) go to the copy in it when a new App brings
// one: it was tested with this one, and nobody thinks of updating a part of the App in Settings. One that was changed
// here is left alone, as every update leaves it.
func (m *Manager) updateBundled() {
	m.seedStore()
	for _, store := range m.readState().stores() {
		// The edition's store on the web: only a copy that came with the App (seedStore), the rest is AutoUpdate's
		var seeded map[string]string
		if !strings.HasPrefix(store, "./") {
			if seeded = m.readMeta(store).Seeded; len(seeded) == 0 || !m.readState().auto(store) {
				continue
			}
		}
		for _, a := range scanStore(m.storeRoot(store)) {
			if seeded != nil && seeded[a.ID] != a.Hash {
				continue
			}
			rec, ok := m.readState().Installed[a.ID]
			if !ok || rec.Store != store || rec.Hash == a.Hash || CompareVersions(a.Version, rec.Version) < 0 {
				continue
			}
			if err := m.InstallFromStore(store, a.ID, false); err != nil {
				m.logWarn("bundled add-on: update", "id", a.ID, "err", err)
				continue
			}
			m.logInfo("bundled add-on: updated", "id", a.ID, "version", a.Version)
		}
	}
}

// FindStore: the first store that has the add-on, one never downloaded looked into now.
func (m *Manager) FindStore(ctx context.Context, id string) (string, error) {
	m.seedStore() // the first start: this may come before InstallDefaults got to it
	var last error
	for _, s := range m.readState().stores() {
		if !isLocal(s) && m.readMeta(s).FetchedAt == 0 && len(scanStore(m.storeRoot(s))) == 0 {
			if err := m.RefreshStore(ctx, s); err != nil {
				last = err
				continue
			}
		}
		if _, err := m.storeAddon(s, id); err != nil {
			last = err
			continue
		}
		return s, nil
	}
	if last == nil {
		last = fmt.Errorf("no add-on store")
	}
	return "", last
}

func (m *Manager) markOffered(id string) {
	_ = m.updateState(func(st *state) error {
		if !slices.Contains(st.Offered, id) {
			st.Offered = append(st.Offered, id)
		}
		return nil
	})
}

func (m *Manager) logWarn(msg string, args ...any) {
	if m.log != nil {
		m.log.Warn(msg, args...)
	}
}

func (m *Manager) logInfo(msg string, args ...any) {
	if m.log != nil {
		m.log.Info(msg, args...)
	}
}
