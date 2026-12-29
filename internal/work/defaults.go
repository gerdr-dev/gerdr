package work

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// Default panels: official panels every Gerdr gets in its default project without being asked (the person, 2026-12-23:
// a new user should find the Superagent there, not have to install it). Like addons.DefaultAddons, each is offered once
// per computer: one the person removed doesn't come back, and a computer that has it already, under whatever name or
// project, a fork or a local clone too, gets no second one. The server runs it and shows it on the rail
// (server/defaultpanels.go).

// DefaultPanel is one of them, with the name shown while it installs (its own ui.json isn't here yet).
type DefaultPanel struct {
	Name  string // its directory, and so its key: default/<Name>
	Title string
	Repo  string // "owner/repo" on GitHub
	Was   []string
	// Addon: an add-on's panel instead of a repository's (an edition's): "<add-on>/<panel>"
	Addon string
}

// defaults: an edition's own (edition.json defaultPanels) in place of Gerdr's.
func defaults() []DefaultPanel {
	e := edition.Current()
	if e == nil {
		return DefaultPanels
	}
	out := []DefaultPanel{}
	for _, a := range e.DefaultPanels {
		_, panel, _ := strings.Cut(a, "/")
		out = append(out, DefaultPanel{Name: panel, Title: e.Name, Addon: a})
	}
	return out
}

// DefaultPanels: a variable so tests can change it. Was: earlier names of the repository, still what older installs
// were cloned from.
var DefaultPanels = []DefaultPanel{
	{Name: "superagent", Title: "Superagent", Repo: "gerdr-dev/gerdr-panel-superagent", Was: []string{"gerdr-panel-taskboard"}},
}

func (d DefaultPanel) Key() string { return PanelKey(DefaultProject, d.Name) }

// offeredFile lists the default panels this computer was given (or had).
const offeredFile = "default-panels.json"

func (r *Runner) offered() []string {
	var l []string
	b, _ := os.ReadFile(filepath.Join(r.Root, offeredFile))
	_ = json.Unmarshal(b, &l)
	return l
}

// MarkOffered: this default panel is done with here, installed or not wanted.
func (r *Runner) MarkOffered(name string) error {
	l := r.offered()
	if slices.Contains(l, name) {
		return nil
	}
	b, _ := json.Marshal(append(l, name))
	return os.WriteFile(filepath.Join(r.Root, offeredFile), append(b, '\n'), 0o644)
}

// PendingDefaults: the default panels still to install here.
func (r *Runner) PendingDefaults() []DefaultPanel {
	// What addPanel left behind when Gerdr was quit in the middle of an install
	left, _ := filepath.Glob(filepath.Join(r.Root, PanelsDir, ".adding-*"))
	for _, p := range left {
		if fi, err := os.Stat(p); err == nil && time.Since(fi.ModTime()) > time.Hour {
			_ = os.RemoveAll(p)
		}
	}
	var out []DefaultPanel
	for _, d := range defaults() {
		if slices.Contains(r.offered(), d.Name) {
			continue
		}
		// A folder of its name with no UI in it was never a panel: an older Gerdr made it to save the layout of a panel
		// that wasn't there (server/panellayout.go). To the trash, or the real one would be named superagent-2.
		if dir, err := r.Dir(d.Key()); err == nil {
			if _, err := os.Stat(dir); err == nil && !isPanel(dir) {
				if _, err := r.RemovePanel(d.Key()); err != nil && r.Log != nil {
					r.Log.Warn("panel: clearing an empty folder", "key", d.Key(), "err", err)
				}
			}
		}
		if r.hasPanel(d) {
			_ = r.MarkOffered(d.Name)
			continue
		}
		out = append(out, d)
	}
	return out
}

func isPanel(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, "ui"))
	return err == nil
}

// hasPanel: it is in some project, or was and the person removed it (it's in the trash).
func (r *Runner) hasPanel(d DefaultPanel) bool {
	if dir, err := r.Dir(d.Key()); err == nil {
		if _, err := os.Stat(dir); err == nil {
			return true
		}
	}
	var dirs []string
	for _, key := range r.Projects() {
		if dir, err := r.Dir(key); err == nil {
			dirs = append(dirs, dir)
		}
	}
	trash := filepath.Join(r.Root, "trash", PanelsDir)
	ents, _ := os.ReadDir(trash)
	for _, e := range ents {
		dirs = append(dirs, filepath.Join(trash, e.Name()))
	}
	if d.Addon != "" {
		return slices.ContainsFunc(dirs, func(dir string) bool {
			b := addons.Binding(dir)
			return b.Addon+"/"+b.ID == d.Addon
		})
	}
	_, repo, _ := strings.Cut(d.Repo, "/")
	names := append([]string{repo}, d.Was...)
	for _, dir := range dirs {
		// The files, not `git remote`: this must answer without git too
		conf, _ := os.ReadFile(filepath.Join(dir, ".git", "config"))
		from, _ := os.ReadFile(filepath.Join(dir, archiveFile))
		for _, n := range names {
			if bytes.Contains(conf, []byte("/"+n)) || bytes.Contains(from, []byte("/"+n)) {
				return true
			}
		}
	}
	return false
}

// ErrNeedsNewer: the panel's latest wants a newer Gerdr than this one; the next version tries again.
var ErrNeedsNewer = errors.New("the panel needs a newer Gerdr")

// InstallDefault installs a default panel: a clone, or its tarball where git is missing or can't get through (a new
// Mac has no git until Apple's developer tools are installed, and someone who only wants to use Gerdr may never have
// them). The tarball becomes a clone later, when git is there (adoptArchives), as updates go through git.
func (r *Runner) InstallDefault(ctx context.Context, d DefaultPanel, version string) (string, error) {
	url := "https://github.com/" + d.Repo
	key, err := r.addPanel(DefaultProject, d.Name, func(dir string) error {
		gitErr := errors.New("git isn't installed")
		if sysenv.GitReady() {
			gitErr = cloneDefault(ctx, url, dir)
		}
		if gitErr != nil {
			_ = os.RemoveAll(dir)
			commit, err := addons.FetchGitHub(ctx, d.Repo, dir)
			if err != nil {
				return fmt.Errorf("%w (%v)", err, gitErr)
			}
			b, _ := json.Marshal(archiveOf{URL: url, Commit: commit})
			if err := os.WriteFile(filepath.Join(dir, archiveFile), append(b, '\n'), 0o644); err != nil {
				return err
			}
		}
		if _, err := os.Stat(filepath.Join(dir, "ui", "package.json")); err != nil {
			return fmt.Errorf("%s isn't a Gerdr panel: it has no ui/package.json", url)
		}
		return checkMinGerdr(dir, version)
	})
	if err != nil {
		return "", err
	}
	return key, r.settle(key, d)
}

func (r *Runner) settle(key string, d DefaultPanel) error {
	// First on the rail, before Code (the person, 2026-12-23); from then on it moves like any other
	if err := r.MovePanel(key, 0); err != nil && r.Log != nil {
		r.Log.Warn("panel: putting the default panel first", "key", key, "err", err)
	}
	return r.MarkOffered(d.Name)
}

// InstallDefaultAddon installs a default panel that is an add-on's, with the add-on, from the first store that has it.
func (r *Runner) InstallDefaultAddon(ctx context.Context, m *addons.Manager, d DefaultPanel) (string, error) {
	id, panel, _ := strings.Cut(d.Addon, "/")
	store, err := m.FindStore(ctx, id)
	if err != nil {
		return "", err
	}
	keys, err := r.InstallAddon(m, DefaultProject, id, store, "", []string{panel})
	if err != nil {
		return "", err
	}
	return keys[0], r.settle(keys[0], d)
}

func cloneDefault(ctx context.Context, url, dir string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	cmd := sysenv.GitNet(ctx, "", "clone", "--quiet", "--single-branch", "-c", sysenv.GitKeepEOL, "--", url, dir)
	// A connection that stalls gives up after 20s, so the tarball gets its turn instead of the spinner turning for ever
	cmd.Env = append(cmd.Env, "GIT_HTTP_LOW_SPEED_LIMIT=1000", "GIT_HTTP_LOW_SPEED_TIME=20")
	_, err := sysenv.RunGitNet(cmd, url)
	return err
}

// archiveFile, in a panel installed from a tarball: where it came from.
const archiveFile = ".gerdr-archive.json"

type archiveOf struct {
	URL    string `json:"url"`
	Commit string `json:"commit"`
}

// adoptArchives turns panels installed from a tarball into clones once git is there, at the commit they were made
// from, so what the person changed since shows as changes and updates keep it. Nothing in the files moves.
func (r *Runner) adoptArchives(ctx context.Context) {
	for _, key := range r.Projects() {
		dir, err := r.Dir(key)
		if err != nil {
			continue
		}
		mark := filepath.Join(dir, archiveFile)
		b, err := os.ReadFile(mark)
		if err != nil {
			continue
		}
		var a archiveOf
		if json.Unmarshal(b, &a) != nil || a.URL == "" || a.Commit == "" || !sysenv.GitReady() {
			continue
		}
		if err := adopt(ctx, dir, a); err != nil {
			_ = os.RemoveAll(filepath.Join(dir, ".git")) // half a repository would pass for a clone
			if r.Log != nil {
				r.Log.Info("panel: turning the downloaded panel into a clone failed", "key", key, "err", err)
			}
			continue
		}
		_ = os.Remove(mark)
	}
}

func adopt(ctx context.Context, dir string, a archiveOf) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	for _, args := range [][]string{
		{"init", "--quiet"},
		{"config", "core.autocrlf", "false"}, // sysenv.GitKeepEOL
		{"symbolic-ref", "HEAD", "refs/heads/main"},
		{"remote", "add", "origin", a.URL},
		{"fetch", "--quiet", "origin"},
		{"reset", "--quiet", "--mixed", a.Commit},
		{"branch", "--quiet", "--set-upstream-to=origin/main", "main"},
	} {
		if out, err := sysenv.GitNet(ctx, dir, args...).CombinedOutput(); err != nil {
			return fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(out)))
		}
	}
	return nil
}
