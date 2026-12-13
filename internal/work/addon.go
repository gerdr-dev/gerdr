package work

import (
	"errors"
	"path/filepath"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Each project owns its panel, even when it shares an add-on with other projects.
// Resolve by binding rather than folder name so renaming and repeated installs work.
func (r *Runner) AddonPanels(project string) map[string]string {
	if project == "" {
		project = DefaultProject
	}
	out := map[string]string{}
	for _, name := range r.Panels(project) {
		key := PanelKey(project, name)
		if dir, err := r.Dir(key); err == nil {
			if b := addons.Binding(dir); b.Addon != "" {
				out[b.Addon+"/"+b.ID] = key
			}
		}
	}
	return out
}

func (r *Runner) InstallAddon(m *addons.Manager, project, id, store, hash string, ids []string) ([]string, error) {
	if project == "" {
		project = DefaultProject
	}
	if !validProject(project) {
		return nil, errBadProject(project)
	}
	if m == nil {
		return nil, errors.New(i18n.S("扩展不可用", "Add-ons unavailable"))
	}
	var keys []string
	err := m.Bind(id, store, hash, ids, func(panels []addons.PanelSpec, dir string) error {
		existing := r.AddonPanels(project)
		var created []string
		for _, p := range panels {
			if key := existing[id+"/"+p.ID]; key != "" {
				keys = append(keys, key)
				continue
			}
			key, err := r.addPanel(project, p.ID, func(dst string) error {
				return addons.CopyPanel(dir, id, p.ID, dst)
			})
			if key != "" {
				created = append(created, key)
			}
			if err != nil {
				for _, k := range created {
					_, e := r.RemovePanel(k)
					err = errors.Join(err, e)
				}
				return err
			}
			keys = append(keys, key)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return keys, nil
}

func (r *Runner) addonRoot(dir string) string {
	if b := addons.Binding(dir); b.Addon != "" {
		return filepath.Join(r.Root, "addons", b.Addon)
	}
	return ""
}

func (r *Runner) checkRestore(dir string) error {
	if b := addons.Binding(dir); b.Addon != "" {
		m := addons.New(r.Root, r.Log)
		if !m.Enabled(b.Addon) || !m.Matches(b) {
			return errors.New(i18n.S("请先安装并启用与此面板匹配的扩展", "Install and enable the matching add-on before restoring this panel"))
		}
	}
	return nil
}
