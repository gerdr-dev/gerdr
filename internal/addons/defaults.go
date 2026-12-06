package addons

import (
	"context"
	"os"
	"path/filepath"
	"slices"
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
