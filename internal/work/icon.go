package work

import (
	"path/filepath"

	"github.com/gerdr-dev/gerdr/internal/iconfile"
)

// panelIcon resolves an icon file named in the panel's ui.json (relative to it, inside ui/). One that can't be read is
// "": the default icon shows.
func (r *Runner) panelIcon(key, dir, icon string) string {
	v, err := iconfile.Resolve(filepath.Join(dir, "ui"), icon)
	if err != nil && r.Log != nil {
		r.Log.Warn("panel: icon file", "key", key, "icon", icon, "err", err)
	}
	return v
}
