package addons

// Updating by itself, per store: off for a store the person added (its publisher could then run anything new here
// without being asked), on for the web stores a product built on Gerdr comes with (its add-on is the product, and nobody
// thinks of updating a part of the App in Settings). The update is the one the button does; this only decides when.

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// How often stores are asked (the App's own update has the same pace), and how often it looks whether an update that
// is ready can go in.
var (
	autoEvery = 4 * time.Hour
	autoRetry = 15 * time.Minute // after a store wasn't reached: a computer that started offline
	autoPoll  = 30 * time.Second
)

func (s *state) auto(source string) bool {
	if isLocal(source) { // a folder of the edition's updates with the App (updateBundled), the person's own is theirs
		return false
	}
	if on, ok := s.AutoUpdate[source]; ok {
		return on
	}
	e := edition.Current()
	return e != nil && isWeb(source) && slices.Contains(e.AddonStores, source)
}

// SetAutoUpdate switches it for one store.
func (m *Manager) SetAutoUpdate(source string, on bool) error {
	return m.updateState(func(st *state) error {
		if !slices.Contains(st.stores(), source) {
			return errors.New("no store " + source)
		}
		if isLocal(source) {
			return errors.New(i18n.S("本机文件夹里的商店不能自动更新", "A store that is a folder on this computer can't update by itself"))
		}
		if st.AutoUpdate == nil {
			st.AutoUpdate = map[string]bool{}
		}
		st.AutoUpdate[source] = on
		return nil
	})
}

type update struct{ store, id, hash string }

// refreshAuto asks the stores that update by themselves; those that answered. Their copies are what is published now,
// so a difference is an update even with a lower version: that is how a publisher takes a bad one back. A store not
// reached says nothing, its cache may be old.
func (m *Manager) refreshAuto(ctx context.Context, stores []string) (out []string) {
	for _, s := range stores {
		err := m.RefreshStore(ctx, s)
		if err != nil {
			m.logWarn("add-ons: check for updates", "store", s, "err", err)
		}
		if err == nil || errors.As(err, &partial{}) {
			out = append(out, s)
		}
	}
	return out
}

func (m *Manager) autoStores() (out []string) {
	st := m.readState()
	for _, s := range st.stores() {
		if st.auto(s) {
			out = append(out, s)
		}
	}
	return out
}

// updates: what is installed and switched on from these stores and differs from their copy. Asked again right before
// installing: an add-on may have been removed or switched off while this waited.
func (m *Manager) updates(stores []string) []update {
	var out []update
	st := m.readState()
	for _, s := range stores {
		if !st.auto(s) || !slices.Contains(st.stores(), s) {
			continue
		}
		for _, a := range scanStore(m.storeRoot(s)) {
			if rec, ok := st.Installed[a.ID]; ok && rec.Store == s && rec.Hash != a.Hash && !st.disabled(a.ID) {
				out = append(out, update{s, a.ID, a.Hash})
			}
		}
	}
	return out
}

func (m *Manager) applyUpdate(u update) error {
	m.installMu.Lock()
	err := m.installFromStore(u.store, u.id, false, "")
	m.installMu.Unlock()
	if err == nil {
		m.logInfo("add-on updated by itself", "id", u.id, "store", u.store)
		return nil // recordInstall cleared the last failure
	}
	m.logWarn("add-on: update by itself", "id", u.id, "err", err)
	msg := err.Error()
	if errors.Is(err, ErrConflict) {
		msg = i18n.S("有新版，但你改过这个扩展或它的面板，所以没有自动更新", "There is a new version, but you changed this add-on or its panel, so it wasn't updated by itself")
	}
	_ = m.updateState(func(st *state) error {
		if st.UpdateErrors == nil {
			st.UpdateErrors = map[string]string{}
		}
		st.UpdateErrors[u.id] = strings.TrimSpace(msg)
		return nil
	})
	return err
}

// AutoUpdate runs until ctx ends: asks at once and every few hours, and installs what is new when idle says nothing
// would be cut off. An update restarts the add-on's service, and agents' model calls may go through that one (routes).
// changed is called after each round that installed something, or failed to.
func (m *Manager) AutoUpdate(ctx context.Context, idle func() bool, changed func()) {
	var asked, stores []string // the stores last asked, and those of them that answered
	var next time.Time
	tried := map[update]bool{} // failed since the last check: once per check is enough
	tick := time.NewTicker(autoPoll)
	defer tick.Stop()
	for {
		// Also when the switch was turned on for one more, here or by the command (another process)
		if now := m.autoStores(); !time.Now().Before(next) || slices.ContainsFunc(now, func(s string) bool { return !slices.Contains(asked, s) }) {
			asked, stores = now, m.refreshAuto(ctx, now)
			clear(tried)
			next = time.Now().Add(autoEvery)
			if len(stores) < len(asked) {
				next = time.Now().Add(autoRetry)
			}
			if len(asked) > 0 {
				changed() // when they were last asked, or why they weren't reached
			}
		}
		did := false
		for _, u := range m.updates(stores) {
			if tried[u] || !idle() {
				continue
			}
			did = true
			if m.applyUpdate(u) != nil {
				tried[u] = true
			}
		}
		if did {
			changed()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// putSeed copies one into the store's cache, whole or not at all.
func (m *Manager) putSeed(a StoreAddon, e *edition.Edition, root string) error {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(root, ".seed-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := copyTree(filepath.Join(edition.Path(e.AddonSeed), filepath.FromSlash(a.Path)), tmp); err != nil {
		return err
	}
	dst := filepath.Join(root, a.ID)
	if err := os.RemoveAll(dst); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// seedStore: the copies in an edition's App (addonSeed) stand in for its first store until that is reached, so the
// product works at its first start without the network. Each copy once: a later start must not put it over what the
// store has published since.
func (m *Manager) seedStore() {
	e := edition.Current()
	if e == nil || e.AddonSeed == "" || len(e.AddonStores) == 0 || !m.hasStore(e.AddonStores[0]) {
		return
	}
	m.fetchMu.Lock()
	defer m.fetchMu.Unlock()
	store := e.AddonStores[0]
	mt, root := m.readMeta(store), m.storeRoot(store)
	cached := map[string]StoreAddon{}
	for _, a := range scanStore(root) {
		cached[a.ID] = a
	}
	for _, a := range scanStore(edition.Path(e.AddonSeed)) {
		if mt.Seeded[a.ID] == a.Hash {
			continue
		}
		if c, ok := cached[a.ID]; !ok || c.Hash != a.Hash && CompareVersions(a.Version, c.Version) >= 0 {
			if err := m.putSeed(a, e, root); err != nil {
				m.logWarn("bundled add-on: put into the store's cache", "id", a.ID, "err", err)
				continue
			}
			delete(mt.Packages, a.ID) // not the store's archive any more: the next check compares anew
		}
		if mt.Seeded == nil {
			mt.Seeded = map[string]string{}
		}
		mt.Seeded[a.ID] = a.Hash
		m.writeMeta(store, mt)
	}
}
