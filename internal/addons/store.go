package addons

// Stores: where add-ons are installed from. A store is a GitHub repository, any other git repository (a self-hosted
// GitLab / Gitea, a private repo), a list on a website (webstore.go), or, for writing one, a local folder, whose folders holding an addon.json are add-ons:
//
//	<repo>/duplicate-tab/addon.json, index.ts …
//	<repo>/addons/band/addon.json …          (one level deeper works too)
//
// No index file to keep in sync: refreshing downloads the repository's tarball (one request to codeload, which has no
// API rate limit; another git host gets a shallow `git clone` instead) and unpacks it into the cache, so browsing the store, its icons and READMEs, works offline and costs
// nothing until the next manual refresh. Installing copies a folder from that cache into ~/.gerdr/addons.
//
// Borrowed from Claude Code's plugin marketplaces (owner/repo as the address, a folder per plugin), without their
// index file: a folder is listed by having an addon.json.

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// ErrConflict: installing would overwrite an add-on that didn't come from this store, or one changed locally.
var ErrConflict = errors.New("conflict")

// StoreAddon is one add-on a store offers.
type StoreAddon struct {
	Panels      []PanelSpec `json:"panels,omitempty"`
	ID          string      `json:"id"`
	Path        string      `json:"path"` // its folder in the store, slash-separated
	Name        string      `json:"name"`
	Version     string      `json:"version,omitempty"`
	Description string      `json:"description,omitempty"`
	Icon        string      `json:"icon,omitempty"`
	Readme      string      `json:"readme,omitempty"` // README.md of its folder
	Screenshots []string    `json:"screenshots,omitempty"`
	HasService  bool        `json:"hasService,omitempty"`
	Hash        string      `json:"hash"`
	// I18n: addon.json's texts in other languages; Readmes: README.<locale>.md files by locale (README.en.md → "en"),
	// shown instead of README.md in that language
	I18n    map[string]ManifestText `json:"i18n,omitempty"`
	Readmes map[string]string       `json:"readmes,omitempty"`
}

// StoreView is a store as Settings → Add-ons → Store shows it.
type StoreView struct {
	Source    string `json:"source"`
	Local     bool   `json:"local,omitempty"` // a folder on this machine: read as it is, no download
	Default   bool   `json:"default,omitempty"`
	FetchedAt int64  `json:"fetchedAt,omitempty"` // unix ms; 0 = never downloaded
	// AutoUpdate: what was installed from it is updated without a click (autoupdate.go)
	AutoUpdate bool         `json:"autoUpdate,omitempty"`
	Error      string       `json:"error,omitempty"` // why the last refresh failed (what was fetched before stays)
	Addons     []StoreAddon `json:"addons"`
	// Categories: the store's store.json, if it has one (in its order; Addons already follow it)
	Categories []StoreCategory `json:"categories,omitempty"`
}

var ghRE = regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9._-]+?)(?:\.git)?(?:#([A-Za-z0-9._/-]+))?$`)

// gitURLRE: a git repository on another host, cloned with the computer's git (and its credentials, so a private one
// works when `git clone` does in a terminal): https:// / http:// / ssh:// URLs and scp-style git@host:path, with an
// optional #ref (branch or tag).
var gitURLRE = regexp.MustCompile(`^(?:(?:https?|ssh)://[^\s#/]+/[^\s#]+|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s#]+)(?:#([A-Za-z0-9._/-]+))?$`)

// NormalizeSource: "owner/repo", "owner/repo#ref", a github.com URL, another git host's URL, or an absolute (or ~)
// folder path.
func NormalizeSource(s string) (string, error) {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			s = filepath.Join(home, s[2:])
		}
	}
	if filepath.IsAbs(s) {
		if st, err := os.Stat(s); err != nil || !st.IsDir() {
			return "", fmt.Errorf("%s is not a folder", s)
		}
		return filepath.Clean(s), nil
	}
	if isWeb(s) {
		return s, nil
	}
	for _, p := range []string{"https://github.com/", "http://github.com/", "github.com/"} {
		s = strings.TrimPrefix(s, p)
	}
	s = strings.TrimSuffix(s, "/")
	// GitHub stays owner/repo (its tarball needs no git and no credentials); anything else with a scheme is a git URL
	if !ghRE.MatchString(s) && gitURLRE.MatchString(s) {
		ref := ""
		if i := strings.Index(s, "#"); i >= 0 {
			s, ref = s[:i], s[i:]
		}
		return strings.TrimSuffix(s, "/") + ref, nil
	}
	g := ghRE.FindStringSubmatch(s)
	if g == nil {
		return "", fmt.Errorf("%q: give a GitHub repository as owner/repo, a git repository's URL, or the https address of a store's .json list", s)
	}
	s = g[1] + "/" + g[2]
	if g[3] != "" {
		s += "#" + g[3]
	}
	return s, nil
}

// A local store: a folder of the person's by its path, or one of the edition's ("./addons", edition.Path).
func isLocal(source string) bool { return filepath.IsAbs(source) || strings.HasPrefix(source, "./") }

// isGit: a store on a git host other than GitHub, fetched with git clone.
func isGit(source string) bool {
	return !isLocal(source) && !isWeb(source) && !ghRE.MatchString(source)
}

func storeKey(source string) string {
	h := sha256.Sum256([]byte(source))
	clean := regexp.MustCompile(`[^A-Za-z0-9._-]+`).ReplaceAllString(source, "_")
	if len(clean) > 40 {
		clean = clean[len(clean)-40:]
	}
	return strings.Trim(clean, "_") + "-" + hex.EncodeToString(h[:4])
}

func (m *Manager) storeCache(source string) string {
	return filepath.Join(m.root, "cache", "addon-stores", storeKey(source))
}

// storeRoot: where a store's files are on disk (the folder itself for a local store).
func (m *Manager) storeRoot(source string) string {
	if isLocal(source) {
		return edition.Path(source)
	}
	return filepath.Join(m.storeCache(source), "repo")
}

type storeMeta struct {
	FetchedAt int64  `json:"fetchedAt,omitempty"`
	Error     string `json:"error,omitempty"`
	// Packages: a web store's archives the cache was made from, id → SHA-256
	Packages map[string]string `json:"packages,omitempty"`
	// Seeded: the edition's own copies already put into the cache once, id → hash (seedStore)
	Seeded map[string]string `json:"seeded,omitempty"`
}

func (m *Manager) readMeta(source string) storeMeta {
	var mt storeMeta
	if b, err := os.ReadFile(filepath.Join(m.storeCache(source), "meta.json")); err == nil {
		_ = json.Unmarshal(b, &mt)
	}
	return mt
}

func (m *Manager) writeMeta(source string, mt storeMeta) {
	_ = os.MkdirAll(m.storeCache(source), 0o755)
	b, _ := json.Marshal(mt)
	_ = os.WriteFile(filepath.Join(m.storeCache(source), "meta.json"), b, 0o644)
}

// Stores lists the stores and what each offers, from the cache (no network).
func (m *Manager) Stores() []StoreView {
	out := []StoreView{}
	st := m.readState()
	for _, src := range st.stores() {
		v := StoreView{Source: src, Local: isLocal(src), Default: src == DefaultStore, AutoUpdate: st.auto(src), Addons: []StoreAddon{}}
		mt := m.readMeta(src)
		v.FetchedAt, v.Error = mt.FetchedAt, mt.Error
		if v.Local {
			v.FetchedAt = time.Now().UnixMilli()
		}
		root := m.storeRoot(src)
		v.Addons = scanStore(root)
		v.Categories = readCatalog(root)
		sortByCatalog(v.Addons, v.Categories)
		out = append(out, v)
	}
	return out
}

// scanStore: the folders (one or two levels down) that hold an addon.json. The first folder of a name wins.
func scanStore(root string) []StoreAddon {
	out := []StoreAddon{}
	seen := map[string]bool{}
	var walk func(dir, rel string, depth int)
	walk = func(dir, rel string, depth int) {
		ents, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range ents {
			name := e.Name()
			if !e.IsDir() || strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") || name == "node_modules" {
				continue
			}
			full := filepath.Join(dir, name)
			r := name
			if rel != "" {
				r = rel + "/" + name
			}
			mf, err := readManifest(full)
			if err != nil || mf == nil {
				if depth < 2 {
					walk(full, r, depth+1)
				}
				continue
			}
			if seen[name] || !validID(name) {
				continue
			}
			seen[name] = true
			a := StoreAddon{ID: name, Path: r, Name: name, Version: mf.Version, Description: mf.Description, Icon: mf.Icon,
				Screenshots: mf.Screenshots, HasService: mf.Service != nil, Hash: hashDir(full), I18n: mf.I18n}
			if mf.supported() {
				a.Panels = mf.Panels
			}
			if mf.Name != "" {
				a.Name = mf.Name
			}
			if b, err := os.ReadFile(filepath.Join(full, "README.md")); err == nil && len(b) < 64<<10 {
				a.Readme = string(b)
			}
			a.Readmes = localReadmes(full)
			out = append(out, a)
		}
	}
	walk(root, "", 1)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// AddStore adds a store and downloads it.
func (m *Manager) AddStore(ctx context.Context, source string) (string, error) {
	src, err := NormalizeSource(source)
	if err != nil {
		return "", err
	}
	if err := m.updateState(func(st *state) error {
		list := st.stores()
		if !slices.Contains(list, src) {
			list = append(slices.Clone(list), src)
		}
		st.Stores = &list
		return nil
	}); err != nil {
		return "", err
	}
	return src, m.RefreshStore(ctx, src)
}

// RemoveStore forgets a store and its cache. What was installed from it stays installed.
func (m *Manager) RemoveStore(source string) error {
	if err := m.updateState(func(st *state) error {
		list := slices.DeleteFunc(slices.Clone(st.stores()), func(s string) bool { return s == source })
		st.Stores = &list
		return nil
	}); err != nil {
		return err
	}
	if !isLocal(source) {
		_ = os.RemoveAll(m.storeCache(source))
	}
	return nil
}

func (m *Manager) hasStore(source string) bool {
	return slices.Contains(m.readState().stores(), source)
}

// RefreshStore downloads a store again. A failed download keeps what was there and records why.
func (m *Manager) RefreshStore(ctx context.Context, source string) error {
	if !m.hasStore(source) {
		return fmt.Errorf("no store %q", source)
	}
	if isLocal(source) {
		return nil
	}
	m.fetchMu.Lock()
	defer m.fetchMu.Unlock()
	mt := m.readMeta(source)
	err := m.download(ctx, source, &mt)
	if err != nil {
		mt.Error = err.Error()
	} else {
		mt.Error, mt.FetchedAt = "", time.Now().UnixMilli()
	}
	m.writeMeta(source, mt)
	return err
}

// Limits for a store's tarball: it is a handful of small folders; anything far bigger is a mistake.
const (
	maxStoreBytes = 100 << 20
	maxStoreFile  = 20 << 20
)

var storeClient = &http.Client{Timeout: 2 * time.Minute}

// download replaces a store's cached copy; mt gets what a web store's was made from.
func (m *Manager) download(ctx context.Context, source string, mt *storeMeta) error {
	cache := m.storeCache(source)
	if err := os.MkdirAll(cache, 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(cache, ".dl-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	var incomplete partial
	if isWeb(source) {
		var got map[string]string
		got, err = fetchWeb(ctx, source, tmp, m.storeRoot(source), mt.Packages)
		if errors.As(err, &incomplete) {
			err = nil
		}
		if err == nil {
			mt.Packages = got
		}
	} else if isGit(source) {
		err = gitFetch(ctx, source, tmp)
	} else {
		_, err = FetchGitHub(ctx, source, tmp)
	}
	if err != nil {
		return err
	}
	old := filepath.Join(cache, "repo.old")
	_ = os.RemoveAll(old)
	dst := filepath.Join(cache, "repo")
	if _, err := os.Stat(dst); err == nil {
		if err := os.Rename(dst, old); err != nil {
			return err
		}
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Rename(old, dst)
		return err
	}
	_ = os.RemoveAll(old)
	if incomplete.error != nil {
		return incomplete
	}
	return nil
}

// FetchGitHub unpacks a GitHub repository's tarball ("owner/repo" or "owner/repo#ref") into dst and returns the commit
// it was made from. No git needed.
func FetchGitHub(ctx context.Context, source, dst string) (string, error) {
	g := ghRE.FindStringSubmatch(source)
	if g == nil {
		return "", fmt.Errorf("bad store %q", source)
	}
	ref := g[3]
	if ref == "" {
		ref = "HEAD"
	}
	url := fmt.Sprintf("https://codeload.github.com/%s/%s/tar.gz/%s", g[1], g[2], ref)
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return "", err
	}
	resp, err := storeClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		// codeload only serves public repositories; a private one goes through git, with the computer's credentials
		return "", fmt.Errorf("%s/%s not found (a private repository: add it as git@github.com:%s/%s.git, so it is cloned with git)", g[1], g[2], g[1], g[2])
	}
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("download %s: %s", url, resp.Status)
	}
	return untar(resp.Body, dst)
}

// gitFetch: a shallow clone of a git store into dst, its .git dropped (the cache is a snapshot like a tarball's, and a
// stray .git would make the store's folders look like work in progress). The computer's git does it, so whatever
// lets `git clone` reach a private repository in a terminal (a credential helper, an SSH key) works here too; a
// prompt for a password would wait forever with nobody to answer it, so it fails instead.
func gitFetch(ctx context.Context, source, dst string) error {
	url, ref, _ := strings.Cut(source, "#")
	args := []string{"clone", "--depth", "1", "--quiet", "-c", sysenv.GitKeepEOL}
	if ref != "" {
		args = append(args, "--branch", ref)
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if _, err := sysenv.RunGitNet(sysenv.GitNet(ctx, "", append(args, "--", url, dst)...), url); err != nil {
		return err
	}
	return os.RemoveAll(filepath.Join(dst, ".git"))
}

// untar unpacks a GitHub tarball into dst, dropping its top folder (<repo>-<sha>/). Regular files and folders only:
// no links, nothing outside dst. Returns the commit GitHub writes into the tarball's global header (git archive's), ""
// when there is none.
func untar(r io.Reader, dst string) (string, error) { return unarchive(r, dst, true) }

// unpack: an add-on's own archive, its files at the top. All of it or an error: a file left out would be an add-on that
// only fails later.
func unpack(r io.Reader, dst string) error {
	_, err := unarchive(r, dst, false)
	return err
}

func unarchive(r io.Reader, dst string, repo bool) (string, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return "", err
	}
	tr := tar.NewReader(gz)
	var total int64
	commit := ""
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return commit, nil
		}
		if err != nil {
			return "", err
		}
		if h.Typeflag == tar.TypeXGlobalHeader {
			commit = h.PAXRecords["comment"]
			continue
		}
		name := filepath.ToSlash(h.Name)
		if i := strings.IndexByte(name, '/'); !repo {
			name = strings.TrimPrefix(name, "./")
		} else if i >= 0 {
			name = name[i+1:]
		} else {
			continue
		}
		if name == "" {
			continue
		}
		p, err := within(dst, name)
		if err != nil {
			if !repo {
				return "", fmt.Errorf("%s: %w", h.Name, err)
			}
			continue
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(p, 0o755); err != nil {
				return "", err
			}
		case tar.TypeReg:
			if h.Size > maxStoreFile {
				if !repo {
					return "", fmt.Errorf("%s is over %d MB", h.Name, maxStoreFile>>20)
				}
				continue
			}
			total += h.Size
			if total > maxStoreBytes {
				return "", errors.New("store is too big (over 100MB)")
			}
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return "", err
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755 // a service's script or binary stays runnable
			}
			f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
			if err != nil {
				return "", err
			}
			_, err = io.Copy(f, io.LimitReader(tr, h.Size))
			f.Close()
			if err != nil {
				return "", err
			}
		}
	}
}

func (m *Manager) storeAddon(source, id string) (StoreAddon, error) {
	if !m.hasStore(source) {
		return StoreAddon{}, fmt.Errorf("no store %q", source)
	}
	for _, a := range scanStore(m.storeRoot(source)) {
		if a.ID == id {
			return a, nil
		}
	}
	return StoreAddon{}, fmt.Errorf("store %s has no add-on %q (refresh it?)", source, id)
}

// StoreFile resolves a file of an add-on in a store (its icon in the store list).
func (m *Manager) StoreFile(source, id, rel string) (string, error) {
	a, err := m.storeAddon(source, id)
	if err != nil {
		return "", err
	}
	return within(filepath.Join(m.storeRoot(source), filepath.FromSlash(a.Path)), rel)
}

// InstallFromStore copies an add-on from a store's cache into the add-on directory, replacing the installed copy
// when it came from a store and wasn't changed since. Otherwise (a folder of that name someone made, or one edited
// after installing) it returns ErrConflict unless force.
func (m *Manager) InstallFromStore(source, id string, force bool) error {
	m.installMu.Lock()
	defer m.installMu.Unlock()
	return m.installFromStore(source, id, force, "")
}

func (m *Manager) installFromStore(source, id string, force bool, expected string) error {
	a, err := m.storeAddon(source, id)
	if err != nil {
		return err
	}
	dst := filepath.Join(m.dir, id)
	if !isEmptyDir(dst) && !force { // empty: what an uninstall leaves on Windows (moveDir)
		rec, ok := m.readState().Installed[id]
		switch {
		case !ok:
			return fmt.Errorf("%w: %s already exists and didn't come from a store", ErrConflict, dst)
		case hashDir(dst) != rec.Hash:
			return fmt.Errorf("%w: %s was changed after it was installed", ErrConflict, dst)
		}
	}
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return err
	}
	// Copy next to it under a dot name (skipped by the scanner), then swap: a window never sees half an add-on.
	tmp, err := os.MkdirTemp(m.dir, ".install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := copyTree(filepath.Join(m.storeRoot(source), filepath.FromSlash(a.Path)), tmp); err != nil {
		return err
	}
	hash := hashDir(tmp)
	if expected != "" && hash != expected {
		return fmt.Errorf("%w: %s", ErrConflict, id)
	}
	mf, err := readManifest(tmp)
	if err != nil {
		return err
	}
	if mf == nil || !mf.supported() {
		return fmt.Errorf("%s: %s", id, i18n.S("不支持当前平台", "Unsupported platform"))
	}
	if tooOld(mf.MinGerdr) {
		return needsGerdr(id, mf.MinGerdr)
	}
	if err = mf.validatePanels(tmp); err != nil {
		return err
	}
	// Resolve dependencies before swapping out a working install.
	if err = mf.validateCommands(); err != nil {
		return err
	}
	if err = m.prepareCommands(id, mf); err != nil {
		return err
	}
	changes, err := m.panelChanges(id, tmp, mf)
	if err != nil {
		return err
	}
	old, err := m.aside(id)
	if err != nil {
		return err
	}
	if _, err := os.Stat(dst); err == nil {
		if err := moveDir(dst, old); err != nil {
			return err
		}
	}
	if err := moveDir(tmp, dst); err != nil {
		_ = moveDir(old, dst)
		return err
	}
	if err := applyChanges(changes, func() error { return m.recordInstall(id, Installed{Store: source, Version: a.Version, Hash: hash}) }); err != nil {
		_ = moveDir(dst, tmp)
		_ = moveDir(old, dst)
		return err
	}
	_ = os.RemoveAll(filepath.Dir(old))
	return nil
}

// Uninstall deletes an add-on's folder (its data in addon-data stays: installing it again picks it up).
func (m *Manager) Uninstall(id string) error {
	m.installMu.Lock()
	defer m.installMu.Unlock()
	return m.uninstall(id)
}
func (m *Manager) uninstall(id string) error {
	if err := m.checkUnused(id); err != nil {
		return err
	}
	if !validID(id) {
		return errors.New("bad add-on id")
	}
	dir := filepath.Join(m.dir, id)
	if _, err := os.Stat(dir); err != nil {
		return err
	}
	// Moved away first: deleting in place could stop halfway, and on Windows the folder itself outlives its service
	old, err := m.aside(id)
	if err != nil {
		return err
	}
	if err := moveDir(dir, old); err != nil {
		return err
	}
	_ = os.RemoveAll(filepath.Dir(old))
	return m.updateState(func(st *state) error {
		delete(st.Installed, id)
		st.Disabled = slices.DeleteFunc(st.Disabled, func(x string) bool { return x == id })
		return nil
	})
}

// aside: where an add-on's folder goes while it is replaced or removed, a new place each time: on Windows a program
// still running from an earlier one can't be deleted. Those are deleted here, once they can be.
func (m *Manager) aside(id string) (string, error) {
	left, _ := filepath.Glob(filepath.Join(m.dir, ".old-*"))
	for _, d := range left {
		_ = os.RemoveAll(d)
	}
	tmp, err := os.MkdirTemp(m.dir, ".old-")
	return filepath.Join(tmp, id), err
}

// moveDir renames a folder, or, when it can't be renamed, moves its files one by one. Windows doesn't rename a folder
// some process works in, and an add-on's service works in the add-on's: such an add-on could never be updated or
// removed there while it ran. The files themselves can be moved, a running program's too. Moved one by one, from stays
// as an empty folder and to may be there already; a move that fails puts back what was moved.
func moveDir(from, to string) error {
	if _, err := os.Stat(from); err != nil {
		return err
	}
	if os.Rename(from, to) == nil {
		return nil
	}
	return moveFiles(from, to)
}

func moveFiles(from, to string) error {
	var files, dirs []string
	err := filepath.WalkDir(from, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, p)
		if d.IsDir() {
			dirs = append(dirs, rel)
		} else {
			files = append(files, rel)
		}
		return err
	})
	if err != nil {
		return err
	}
	for _, d := range dirs {
		if err := os.MkdirAll(filepath.Join(to, d), 0o755); err != nil {
			return err
		}
	}
	for i, f := range files {
		if err := os.Rename(filepath.Join(from, f), filepath.Join(to, f)); err != nil {
			for _, back := range files[:i] {
				_ = os.Rename(filepath.Join(to, back), filepath.Join(from, back))
			}
			return err
		}
	}
	for _, d := range slices.Backward(dirs) { // deepest first; the one worked in stays
		_ = os.Remove(filepath.Join(from, d))
	}
	return nil
}

// isEmptyDir: nothing is there, or a folder with nothing in it.
func isEmptyDir(dir string) bool {
	ents, err := os.ReadDir(dir)
	return os.IsNotExist(err) || err == nil && len(ents) == 0
}

// copyTree copies regular files and folders (no links, no .git, no node_modules).
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
			return filepath.SkipDir
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		in, err := os.Open(p)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
		if err != nil {
			return err
		}
		_, err = io.Copy(out, in)
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		return err
	})
}

// readmeLocale matches README.<locale>.md: a language code, optionally with a region (README.en.md, README.zh-CN.md).
var readmeLocale = regexp.MustCompile(`^README\.([a-z]{2}(?:-[A-Za-z]{2,4})?)\.md$`)

// localReadmes reads an add-on folder's README.<locale>.md files, by locale. Same size cap as README.md.
func localReadmes(dir string) map[string]string {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out map[string]string
	for _, e := range ents {
		m := readmeLocale.FindStringSubmatch(e.Name())
		if m == nil || !e.Type().IsRegular() {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil || len(b) >= 64<<10 {
			continue
		}
		if out == nil {
			out = map[string]string{}
		}
		out[m[1]] = string(b)
	}
	return out
}

// Offers reports whether the store's copy (storeVersion, storeHash) is worth offering as an update to an installed
// add-on: it differs from what was installed from the store, and it isn't an older version than the folder holds now.
// Someone working on an add-on copies a newer one in by hand, and "update" would then be a downgrade.
// The UI's newer() in AddonSettings.tsx follows the same rule.
func Offers(in *Addon, storeVersion, storeHash string) bool {
	if in.Source == nil || in.Source.Hash == storeHash {
		return false
	}
	return storeVersion == "" || in.Version == "" || CompareVersions(storeVersion, in.Version) >= 0
}

// CompareVersions compares dotted versions ("0.10.1" > "0.9"; a leading v is dropped, a part that isn't a number is 0).
func CompareVersions(x, y string) int {
	parts := func(v string) []int {
		var out []int
		for _, p := range strings.FieldsFunc(strings.TrimPrefix(v, "v"), func(r rune) bool { return r == '.' || r == '-' || r == '+' }) {
			n, _ := strconv.Atoi(p)
			out = append(out, n)
		}
		return out
	}
	a, b := parts(x), parts(y)
	for i := 0; i < max(len(a), len(b)); i++ {
		var p, q int
		if i < len(a) {
			p = a[i]
		}
		if i < len(b) {
			q = b[i]
		}
		if p != q {
			return p - q
		}
	}
	return 0
}

// StoreCategory is one group of a store's store.json: a store says how its add-ons are grouped and ordered, as its
// maintainer wants them shown (the most useful first), rather than by folder name. Without store.json a store is one
// list by id, as before.
//
//	{"categories": [{"id": "messages", "name": "消息来源", "i18n": {"en": {"name": "Message sources"}},
//	                 "addons": ["slack-me", "slack", "email"]}]}
//
// Add-ons it doesn't list come after, by id; ids it lists that the store doesn't have are ignored.
type StoreCategory struct {
	ID     string                  `json:"id"`
	Name   string                  `json:"name"`
	I18n   map[string]CategoryText `json:"i18n,omitempty"`
	Addons []string                `json:"addons"`
}

// CategoryText is a category's name in another language (store.json "i18n").
type CategoryText struct {
	Name string `json:"name,omitempty"`
}

// readCatalog reads a store's store.json; nil when there is none or it can't be read (the store still shows, unsorted).
func readCatalog(root string) []StoreCategory {
	b, err := os.ReadFile(filepath.Join(root, "store.json"))
	if err != nil || len(b) > 1<<20 {
		return nil
	}
	var c struct {
		Categories []StoreCategory `json:"categories"`
	}
	if json.Unmarshal(b, &c) != nil {
		return nil
	}
	return c.Categories
}

// sortByCatalog puts add-ons in store.json's order: by category, then by place in it; the rest after, by id.
func sortByCatalog(list []StoreAddon, cats []StoreCategory) {
	if len(cats) == 0 {
		return
	}
	rank := map[string]int{}
	for _, c := range cats {
		for _, id := range c.Addons {
			if _, ok := rank[id]; !ok {
				rank[id] = len(rank)
			}
		}
	}
	at := func(id string) int {
		if r, ok := rank[id]; ok {
			return r
		}
		return len(rank)
	}
	sort.SliceStable(list, func(i, j int) bool { return at(list[i].ID) < at(list[j].ID) })
}
