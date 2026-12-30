package addons

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Panel templates are small, project-local copies. Shared executables and assets
// live once, outside the templates, in the defining add-on's directory.
type PanelSpec struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Default bool   `json:"default,omitempty"`
}

type PanelOffer struct {
	PanelSpec
	Addon      string `json:"addon"`
	Name       string `json:"name"`
	Version    string `json:"version,omitempty"`
	Source     string `json:"source,omitempty"`
	Hash       string `json:"hash,omitempty"`
	Installed  bool   `json:"installed"`
	HasService bool   `json:"hasService,omitempty"`
}

const bindingFile = ".gerdr-addon.json"

type PanelBinding struct {
	Addon    string `json:"addon"`
	ID       string `json:"id"`
	Template string `json:"template"`
}

func Binding(dir string) (b PanelBinding) {
	data, err := os.ReadFile(filepath.Join(dir, bindingFile))
	if err != nil || json.Unmarshal(data, &b) != nil || !validID(b.Addon) || !validID(b.ID) {
		return PanelBinding{}
	}
	return b
}

func template(dir, id string) string { return filepath.Join(dir, "panels", id) }
func (m *Manifest) supported() bool {
	return len(m.Platforms) == 0 || slices.Contains(m.Platforms, runtime.GOOS+"-"+runtime.GOARCH)
}

func (m *Manifest) validatePanels(dir string) error {
	seen := map[string]bool{}
	for _, p := range m.Panels {
		if !validID(p.ID) || strings.Contains(p.ID, ".") || seen[p.ID] || strings.TrimSpace(p.Title) == "" {
			return fmt.Errorf(i18n.S("无效或重复的面板 %q，请检查 id 和 title", "Invalid or duplicate panel %q: check id and title"), p.ID)
		}
		seen[p.ID] = true
		if dir == "" {
			continue
		}
		src := template(dir, p.ID)
		for _, f := range []string{bindingFile, "user", "ui/src/screen.tsx"} {
			if _, err := os.Lstat(filepath.Join(src, f)); !os.IsNotExist(err) {
				return fmt.Errorf("panels/%s: %s reserved for local data", p.ID, f)
			}
		}
		if info, err := os.Stat(filepath.Join(src, "ui", "package.json")); err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("panels/%s/ui/package.json: %w", p.ID, fs.ErrNotExist)
		}
	}
	for _, rel := range m.Requires {
		if !fs.ValidPath(rel) || !filepath.IsLocal(rel) || strings.Contains(rel, "\\") {
			return fmt.Errorf("requires: %q", rel)
		}
		if dir != "" {
			if st, err := os.Stat(filepath.Join(dir, rel)); err != nil || !st.Mode().IsRegular() {
				return fmt.Errorf(i18n.S("扩展缺少文件 %s", "Missing add-on file %s"), rel)
			}
		}
	}
	return nil
}

// Prefer the installed version, even if its store is offline. Adding a second
// panel must never silently upgrade the first or change the trusted publisher.
func (m *Manager) PanelOffers() []PanelOffer {
	var out = []PanelOffer{}
	installed := map[string]bool{}
	state := m.readState()
	for _, id := range m.ids() {
		installed[id] = true
		mf, err := readManifest(filepath.Join(m.dir, id))
		if err != nil || mf == nil || !mf.supported() {
			continue
		}
		for _, p := range mf.Panels {
			out = append(out, PanelOffer{p, id, mf.Name, mf.Version, state.Installed[id].Store, "", true, mf.Service != nil})
		}
	}
	for _, store := range m.Stores() {
		for _, a := range store.Addons {
			if installed[a.ID] {
				continue
			}
			for _, p := range a.Panels {
				out = append(out, PanelOffer{p, a.ID, a.Name, a.Version, store.Source, a.Hash, false, a.HasService})
			}
		}
	}
	return out
}

// Bind adds just the requested panels to one project. Selecting by store and
// hash keeps a stale picker from installing different code after a refresh.
func (m *Manager) Bind(id, source, hash string, ids []string, add func([]PanelSpec, string) error) error {
	m.installMu.Lock()
	defer m.installMu.Unlock()
	if !validID(id) || len(ids) == 0 {
		return errors.New(i18n.S("请选择扩展和面板", "Choose an add-on and panel"))
	}
	seen := map[string]bool{}
	for _, key := range ids {
		if seen[key] || !validID(key) {
			return errors.New(i18n.S("面板不存在或重复", "Unknown or duplicate panel"))
		}
		seen[key] = true
	}
	dir := filepath.Join(m.dir, id)
	_, err := os.Lstat(dir)
	fresh := os.IsNotExist(err)
	if err != nil && !fresh {
		return err
	}
	if fresh {
		if source == "" {
			return errors.New(i18n.S("请指定扩展商店", "Specify an add-on store"))
		}
		a, err := m.storeAddon(source, id)
		if err != nil {
			return err
		}
		for _, key := range ids {
			if !slices.ContainsFunc(a.Panels, func(p PanelSpec) bool { return p.ID == key }) {
				return fmt.Errorf(i18n.S("找不到面板 %s", "Panel %s unavailable"), key)
			}
		}
		if hash == "" {
			hash = a.Hash
		}
		if err = m.installFromStore(source, id, false, hash); err != nil {
			return err
		}
	} else if source != "" && m.readState().Installed[id].Store != source {
		return fmt.Errorf("%w: %s", ErrConflict, id)
	}
	mf, err := readManifest(dir)
	if err != nil {
		return err
	}
	if mf == nil || !mf.supported() {
		return errors.New(i18n.S("扩展不可用或不支持这台电脑", "Add-on unavailable or unsupported on this computer"))
	}
	if err = mf.validatePanels(dir); err != nil {
		return err
	}
	selected := []PanelSpec{}
	for _, p := range mf.Panels {
		if slices.Contains(ids, p.ID) {
			selected = append(selected, p)
		}
	}
	if len(selected) != len(ids) {
		return errors.New(i18n.S("面板不存在或重复", "Unknown or duplicate panel"))
	}
	if m.readState().disabled(id) {
		return fmt.Errorf(i18n.S("请先在设置里启用扩展 %s", "Enable %s in Settings first"), id)
	}
	if !fresh {
		if err := m.prepareCommands(id, mf); err != nil {
			return err
		}
	}
	err = add(selected, dir)
	if fresh && err != nil {
		// A failed first mount must not leave a service installed on its own.
		err = errors.Join(err, m.uninstall(id))
	}
	return err
}

func CopyPanel(dir, id, panel, dst string) error {
	source := template(dir, panel)
	if err := copyTree(source, dst); err != nil {
		return err
	}
	data, _ := json.Marshal(PanelBinding{id, panel, hashDir(source)})
	return os.WriteFile(filepath.Join(dst, bindingFile), data, 0644)
}

func (m *Manager) bindings(id string) map[string]PanelBinding {
	out := map[string]PanelBinding{}
	visit := func(base string) {
		entries, _ := os.ReadDir(base)
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			dir := filepath.Join(base, e.Name())
			if b := Binding(dir); b.Addon == id {
				out[dir] = b
			}
		}
	}
	visit(filepath.Join(m.root, "panels"))
	projects, _ := os.ReadDir(filepath.Join(m.root, "projects"))
	for _, p := range projects {
		if p.IsDir() {
			visit(filepath.Join(m.root, "projects", p.Name(), "panels"))
		}
	}
	return out
}

func (m *Manager) checkUnused(id string) error {
	for dir := range m.bindings(id) {
		return fmt.Errorf(i18n.S("请先移除使用该扩展的面板 %s", "Remove the panel using this add-on first: %s"), dir)
	}
	return nil
}

func (m *Manager) Matches(b PanelBinding) bool {
	dir := filepath.Join(m.dir, b.Addon)
	mf, err := readManifest(dir)
	return err == nil && mf != nil && slices.ContainsFunc(mf.Panels, func(p PanelSpec) bool { return p.ID == b.ID }) && hashDir(template(dir, b.ID)) == b.Template
}
