package work

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/gerdr-dev/gerdr/sysenv"
)

// A panel's name and its button on the rail ("title", "icon", "color") come from two files:
//
//	ui/ui.json     the panel's own, written by its author (or their agent) and shared through git
//	user/ui.json   this person's rename / icon pick, over it; never shared
//
// The person's choice used to be written into ui/ui.json. In an installed panel that is a change to a file git
// tracks, so every update had to stash it and put it back, and once the panel's own ui.json changed too the
// choice stayed behind in the stash: the panel went back to its published name with nothing said. In user/ an update
// never sees it.
const uiFile = "ui.json"

// UIPrefKeys: what a person may set for a panel on top of its ui.json.
var UIPrefKeys = []string{"title", "icon", "color"}

func isUIPref(k string) bool {
	for _, p := range UIPrefKeys {
		if p == k {
			return true
		}
	}
	return false
}

func readJSONMap(p string) (map[string]any, error) {
	m := map[string]any{}
	raw, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	return m, nil
}

// writeJSONMap writes the whole file at once (a temporary file renamed over it): written in place, a reader in
// between (the panel list, another write's read) found it empty, took it for broken and went on without its keys,
// which a composition saved then wrote back without the panel's title and icon (TestUIPrefsOverlappingSaves).
func writeJSONMap(p string, m map[string]any) error {
	out, _ := json.MarshalIndent(m, "", "  ")
	return writeFileAtomic(p, append(out, '\n'))
}

// writeFileAtomic writes b to p through a temporary file renamed over it: a reader in between (another request, the
// UI's file watcher) sees the old content or the new, never an empty file.
func writeFileAtomic(p string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), "."+filepath.Base(p)+".*")
	if err != nil {
		return err
	}
	_, err = tmp.Write(b)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), 0o644)
	}
	if err == nil {
		err = os.Rename(tmp.Name(), p)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// UIConfig is the panel's ui.json with this person's choices over it: what the rail shows. A broken user/ui.json is
// skipped (the panel's own still shows); a broken ui/ui.json is the error.
func (r *Runner) UIConfig(key string) (map[string]any, error) {
	key = r.Canon(key) // an old name of a renamed panel (rename.go)
	dir, err := r.Dir(key)
	if err != nil {
		return nil, err
	}
	cfg, err := readJSONMap(filepath.Join(dir, "ui", uiFile))
	if err != nil {
		cfg = map[string]any{}
	}
	if icon, ok := cfg["icon"].(string); ok {
		cfg["icon"] = r.panelIcon(key, dir, icon)
	}
	// The panel's own face under the person's pick: what "default" goes back to in the icon picker
	own := map[string]any{"icon": cfg["icon"], "color": cfg["color"]}
	if mine, err2 := readJSONMap(filepath.Join(dir, UserDir, uiFile)); err2 == nil {
		// No icon picked is the panel's own, with its colour unless they picked one. An "" used to hide the panel's
		// icon, so going back to the default showed the generic one.
		picked, _ := mine["icon"].(string)
		color, _ := mine["color"].(string)
		for k, v := range mine {
			if !isUIPref(k) || picked == "" && (k == "icon" || k == "color" && color == "") {
				continue
			}
			cfg[k] = v
		}
	}
	cfg["own"] = own
	if files := fileParts(dir); len(files) > 0 {
		// ui.json "parts" is how panels listed them before files did; an older panel's list stays, its files add to it
		parts, _ := cfg["parts"].([]any)
		listed := map[string]bool{}
		for _, p := range parts {
			if m, ok := p.(map[string]any); ok {
				if path, ok := m["path"].(string); ok {
					listed[path] = true
				}
			}
		}
		all := append([]any{}, parts...)
		for _, p := range files {
			if !listed[p["path"].(string)] {
				all = append(all, p)
			}
		}
		cfg["parts"] = all
	}
	return cfg, err
}

// fileParts: the parts a panel offers, one per file: its author's pages in ui/src/pages/part/ (the page /part/<name>)
// and the person's own components in user/ui/parts/ (user/ is never in the panel's git; drawn as the page
// /_user/parts/<file>: internal/uisite's mount entry renders user/ui/ files there with core UserView). The ⌥ tray
// lists them, and a split or a section draws one. A file says how it shows in its leading /** */ comment (partDoc), so
// a part is made by adding a file, by the panel's author and the person's agent alike: a list in ui.json beside the
// files was one more thing to keep in step, and one the person's own parts couldn't use (2026-12-18).
func fileParts(dir string) []map[string]any {
	var out []map[string]any
	add := func(sub string, path func(name, base string) string) {
		ents, err := os.ReadDir(filepath.Join(dir, sub))
		if err != nil {
			return
		}
		var these []map[string]any
		for _, e := range ents {
			name := e.Name()
			ext := filepath.Ext(name)
			base := strings.TrimSuffix(name, ext)
			// [id].tsx is a route with a parameter, not a page to place
			if e.IsDir() || strings.HasPrefix(name, ".") || strings.ContainsAny(base, "[]") || (ext != ".tsx" && ext != ".jsx") {
				continue
			}
			src, _ := os.ReadFile(filepath.Join(dir, sub, name))
			part := partDoc(string(src), base)
			part["path"] = path(name, base)
			these = append(these, part)
		}
		// @order first, lowest first; the rest after, by file name (ReadDir's order). Without it a panel's tray read
		// in the alphabet's order, not the one its author meant (目录 after 对话列表 because chats < contents)
		rank := func(p map[string]any) int {
			if n, ok := p["order"].(int); ok {
				return n
			}
			return math.MaxInt
		}
		sort.SliceStable(these, func(i, j int) bool { return rank(these[i]) < rank(these[j]) })
		for _, p := range these {
			delete(p, "order")
		}
		out = append(out, these...)
	}
	add(filepath.Join("ui", "src", "pages", "part"), func(_, base string) string {
		if base == "index" {
			return "/part"
		}
		return "/part/" + base
	})
	add(filepath.Join(UserDir, "ui", "parts"), func(name, _ string) string { return "/_user/parts/" + name })
	return out
}

// partDoc reads how a part shows from the /** */ comment heading its file (before its first export), in the shape ui.json parts had (the UI's
// parseParts reads both):
//
//	/**
//	 * Page count and the pages changed lately     ← its first line: the description under its title in the tray
//	 * @title 状态统计                              ← the title; without it, the file's name
//	 * @en Stats — page count and recent edits     ← English: the title, then " — " and the description
//	 * @page                                       ← a whole page: offered as a Tile, an entry, not a block
//	 * @icon chart                                 ← its own icon, else the panel's
//	 * @order 1                                     ← its place in the tray, lowest first; without, after those, by name
//	 */
//
// Read as text, never run: the tray lists parts before any of them is loaded.
func partDoc(src, name string) map[string]any {
	part := map[string]any{"title": name}
	// Only one before the file's code (imports aside): a comment further down is about something in it
	if k := strings.Index(src, "export "); k >= 0 {
		src = src[:k]
	}
	i := strings.Index(src, "/**")
	if i < 0 {
		return part
	}
	j := strings.Index(src[i:], "*/")
	if j < 0 {
		return part
	}
	desc := ""
	for _, line := range strings.Split(src[i+3:i+j], "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
		if !strings.HasPrefix(line, "@") {
			if desc == "" {
				desc = line
			}
			continue
		}
		tag, val, _ := strings.Cut(line[1:], " ")
		val = strings.TrimSpace(val)
		switch tag {
		case "title":
			if val != "" {
				part["title"] = val
			}
		case "page":
			part["page"] = true
		case "order":
			if n, err := strconv.Atoi(val); err == nil {
				part["order"] = n
			}
		case "icon":
			if val != "" {
				part["icon"] = val
			}
		case "en":
			title, d, _ := strings.Cut(val, " — ")
			if title = strings.TrimSpace(title); title != "" {
				part["titles"] = map[string]any{"en": title}
			}
			if d = strings.TrimSpace(d); d != "" {
				part["descriptions"] = map[string]any{"en": d}
			}
		}
	}
	if desc != "" {
		part["description"] = desc
	}
	return part
}

var uiPrefsMu sync.Mutex

// SetUIPrefs records this person's name / icon / color for the panel in user/ui.json. An empty value is kept as ""
// (not dropped): clearing a color has to hide the panel's own color, not fall back to it.
func (r *Runner) SetUIPrefs(key string, vals map[string]string) error {
	key = r.Canon(key) // an old name of a renamed panel (rename.go)
	dir, err := r.Dir(key)
	if err != nil {
		return err
	}
	ensureUserDir(dir)
	p := filepath.Join(dir, UserDir, uiFile)
	// One read-and-write at a time: two overlapping each wrote what it read, and one choice got lost
	uiPrefsMu.Lock()
	defer uiPrefsMu.Unlock()
	mine, err := readJSONMap(p)
	if err != nil {
		mine = map[string]any{} // broken: what is being set now replaces it
	}
	for k, v := range vals {
		if !isUIPref(k) {
			continue
		}
		// An icon may be an uploaded picture (a data URL); its caller checked it (server.IconError). It was cut off here
		// with the rest, so a picture picked for a panel was never kept.
		if v = strings.TrimSpace(v); len(v) > 64 && k != "icon" {
			v = ""
		}
		mine[k] = v
	}
	return writeJSONMap(p, mine)
}

// liftUIPrefs moves a person's choices that older Gerdr wrote into an installed panel's ui/ui.json over to
// user/ui.json and gives ui/ui.json back its committed content, so updates stop stashing it. Only for a panel
// installed from somewhere (a git origin) whose ui/ui.json differs from HEAD in title / icon / color alone: any other
// change there is someone working on the panel, left as it is. Best effort.
func liftUIPrefs(dir string) {
	if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
		return
	}
	if remote, _ := git(dir, "remote", "get-url", "origin"); remote == "" {
		return
	}
	p := filepath.Join(dir, "ui", uiFile)
	cur, err := os.ReadFile(p)
	if err != nil {
		return
	}
	head, err := sysenv.Git(nil, dir, "show", "HEAD:ui/"+uiFile).Output()
	if err != nil || bytes.Equal(cur, head) {
		return
	}
	var a, b map[string]any
	if json.Unmarshal(cur, &a) != nil || json.Unmarshal(head, &b) != nil {
		return
	}
	lifted := map[string]any{}
	for _, m := range []map[string]any{a, b} {
		for k := range m {
			ja, _ := json.Marshal(a[k])
			jb, _ := json.Marshal(b[k])
			if bytes.Equal(ja, jb) {
				continue
			}
			if !isUIPref(k) {
				return
			}
			if v, ok := a[k]; ok {
				lifted[k] = v
			} else {
				lifted[k] = ""
			}
		}
	}
	ensureUserDir(dir)
	up := filepath.Join(dir, UserDir, uiFile)
	mine, err := readJSONMap(up)
	if err != nil {
		return
	}
	for k, v := range lifted {
		if _, set := mine[k]; !set {
			mine[k] = v
		}
	}
	if writeJSONMap(up, mine) != nil {
		return
	}
	_ = os.WriteFile(p, head, 0o644)
}
