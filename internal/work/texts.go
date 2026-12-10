package work

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Texts is every panel's dictionary for locale merged: each panel's i18n/<locale>.json (a flat { key: text } with
// {name} placeholders), read from every project. What a panel stores for people to read (a fold line, an inbox item,
// its own data) can be a key and variables instead of a sentence, so each device shows it in its own language: the
// backend's language is one for every device, and stored text is shared by all of them (2026-12-10: the App in
// English, the system in Chinese, wait lines written by a schedule still in Chinese). Keys are the panel's own,
// prefixed with its name by convention ("superagent.wait.came"); two installs of a panel bring the same texts.
func (r *Runner) Texts(locale string) map[string]string {
	out := map[string]string{}
	if locale != "zh" && locale != "en" {
		return out
	}
	for _, key := range r.Projects() {
		d, err := r.Dir(key)
		if err != nil {
			continue
		}
		b, err := os.ReadFile(filepath.Join(d, "i18n", locale+".json"))
		if err != nil {
			continue
		}
		var m map[string]string
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		for k, v := range m {
			out[k] = v
		}
	}
	return out
}
