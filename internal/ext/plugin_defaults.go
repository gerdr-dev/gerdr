package ext

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Defaults contain only local choices. A layer can include a plugin ("video")
// or opt out of an inherited one ("-video"). Omission follows the parent.
type PluginDefaults map[string][]string

func ReadPluginDefaults(raw json.RawMessage) PluginDefaults {
	var cfg struct {
		Defaults PluginDefaults `json:"agentPluginDefaults"`
	}
	if json.Unmarshal(raw, &cfg) != nil {
		return nil
	}
	return cfg.Defaults
}

// Use the full panel key: the project's own panel has the same ID as the
// project, and two installations of Superagent must remain independent.
func (d PluginDefaults) For(project, panel string) []string {
	var ids []string
	for _, key := range []string{"global", "project:" + project, "panel:" + panel} {
		if key == "panel:" {
			continue
		}
		ids = applyChoices(ids, d[key])
	}
	return ids
}

func applyChoices(ids, choices []string) []string {
	for _, s := range choices {
		id, off := strings.CutPrefix(s, "-")
		if off {
			ids = slices.DeleteFunc(ids, func(n string) bool { return n == id })
		} else if id != "" && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

// Resolve once at creation. Uninstalled defaults should not block all new
// conversations. Explicitly requested missing plugins still fail validation.
func (m *Manager) ResolvePluginTag(defaults PluginDefaults, project, panel, changes string) string {
	ids := defaults.For(project, panel)
	ids = slices.DeleteFunc(ids, func(id string) bool {
		if !validPlugin(id) {
			return true
		}
		_, err := os.Stat(filepath.Join(m.pluginDir(id), "plugin.json"))
		return os.IsNotExist(err)
	})
	return strings.Join(applyChoices(ids, strings.Split(changes, ",")), ",")
}
