package work

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// A Work is a whole app (pages, local functions, skills, schedules), so a project can have more than its own: panels
// installed from a git repository someone published (Install) or a zip file (zip.go), or blank ones to build (NewPanel). Adding never
// replaces anything; removing a panel moves it, data and all, to trash/panels/, never deletes it. Secrets aren't in
// a Work (secrets.json), so a panel finds them by name like any other.

// Source is where a project's Work came from, for the menu that updates it.
type Source struct {
	Git    bool   `json:"git"`
	Remote string `json:"remote,omitempty"`
	Branch string `json:"branch,omitempty"`
	// Dirty: changes not committed (the user's or their agent's edits); an update keeps them or refuses.
	Dirty bool `json:"dirty,omitempty"`
	// Behind: commits on the remote branch not here yet, as of the last fetch (FetchUpdates): an update waits. Only
	// told, never applied by itself: an update can change how the panel works under the person.
	Behind int `json:"behind,omitempty"`
	// Web: the remote as a page a browser opens (https://host/owner/repo), when it is one; empty for file:// and the like.
	Web string `json:"web,omitempty"`
	// Zip: the zip file it was installed or last updated from (zip.go), its name only.
	Zip string `json:"zip,omitempty"`
}

func (r *Runner) Source(project string) (Source, error) {
	project = r.Canon(project) // an old name of a renamed panel (rename.go)
	dir, err := r.Dir(project)
	if err != nil {
		return Source{}, err
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
		return Source{Zip: readZipOf(dir).Name}, nil
	}
	s := Source{Git: true, Zip: readZipOf(dir).Name}
	s.Remote, _ = git(dir, "remote", "get-url", "origin")
	s.Branch, _ = git(dir, "rev-parse", "--abbrev-ref", "HEAD")
	st, _ := git(dir, "status", "--porcelain")
	s.Dirty = st != ""
	s.Web = webURL(s.Remote)
	// Against what the last fetch saw of the branch it follows: no network here
	if n, err := git(dir, "rev-list", "--count", "HEAD..@{u}"); err == nil {
		s.Behind, _ = strconv.Atoi(n)
	}
	return s, nil
}

// FetchUpdates fetches the panel's remote (nothing else: the checkout stays as it is), so Source.Behind tells whether
// an update waits. A panel with no remote is left alone.
func (r *Runner) FetchUpdates(ctx context.Context, key string) error {
	key = r.Canon(key) // an old name of a renamed panel (rename.go)
	dir, err := r.Dir(key)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
		return nil
	}
	if remote, _ := git(dir, "remote", "get-url", "origin"); remote == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "fetch", "--quiet", "origin")
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0") // a private repo fails instead of waiting for a password nobody sees
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("git fetch: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

// webURL: a git remote as the page of its repository, for the hosts people publish on (https, git@host:path,
// ssh://…); "" for anything a browser can't open (file://, a local path).
func webURL(remote string) string {
	u := strings.TrimSuffix(strings.TrimSpace(remote), "/")
	switch {
	case strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "http://"):
		// drop credentials (https://user:token@host/…): not something to show or open
		if i := strings.Index(u, "@"); i >= 0 && i < strings.Index(u[8:]+"/", "/")+8 {
			u = u[:strings.Index(u, "://")+3] + u[i+1:]
		}
	case strings.HasPrefix(u, "git@"):
		host, path, ok := strings.Cut(strings.TrimPrefix(u, "git@"), ":")
		if !ok {
			return ""
		}
		u = "https://" + host + "/" + path
	case strings.HasPrefix(u, "ssh://"):
		rest := strings.TrimPrefix(u, "ssh://")
		if i := strings.Index(rest, "@"); i >= 0 {
			rest = rest[i+1:]
		}
		host, path, ok := strings.Cut(rest, "/")
		if !ok {
			return ""
		}
		host, _, _ = strings.Cut(host, ":") // the ssh port isn't the web one
		u = "https://" + host + "/" + path
	default:
		return ""
	}
	return strings.TrimSuffix(u, ".git")
}

// repoURL accepts what people copy from GitHub: https://github.com/o/r(.git), github.com/o/r, o/r, git@…:o/r.git.
var shortRepo = regexp.MustCompile(`^[\w.-]+/[\w.-]+$`)

func repoURL(s string) (string, error) {
	s = strings.TrimSpace(s)
	switch {
	case s == "":
		return "", errors.New("no repository given")
	case strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "git@") || strings.HasPrefix(s, "ssh://") || strings.HasPrefix(s, "file://"):
		return strings.TrimSuffix(s, "/"), nil
	case strings.HasPrefix(s, "github.com/") || strings.HasPrefix(s, "gitlab.com/"):
		return "https://" + strings.TrimSuffix(s, "/"), nil
	case shortRepo.MatchString(s):
		return "https://github.com/" + s, nil
	}
	return "", fmt.Errorf("%q doesn't look like a git repository address (https://github.com/owner/repo)", s)
}

// Install adds a panel to the project: a clone of url, named name (or after the repository). Its key is returned.
func (r *Runner) Install(ctx context.Context, project, url, name string) (string, error) {
	u, err := repoURL(url)
	if err != nil {
		return "", err
	}
	if name == "" {
		name = nameFromURL(u)
	}
	return r.addPanel(project, name, func(dir string) error {
		cmd := exec.CommandContext(ctx, "git", "clone", "--", u, dir)
		cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0") // a private repo fails instead of waiting for a password nobody sees
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("git clone %s: %s", u, strings.TrimSpace(string(out)))
		}
		if _, err := os.Stat(filepath.Join(dir, "ui", "package.json")); err != nil {
			return fmt.Errorf("%s isn't a Gerdr panel: it has no ui/package.json", u)
		}
		return nil
	})
}

// NewPanel adds a blank panel (the built-in Work) to the project, for its agent to build.
func (r *Runner) NewPanel(project, name string) (string, error) {
	return r.addPanel(project, name, func(dir string) error { return os.MkdirAll(dir, 0o755) })
}

// ErrWorkRemoved: the project's own Work was removed by the user; RestoreWork brings a blank one back.
var ErrWorkRemoved = errors.New("this project's own panel was removed (restore it in Settings → Panels)")

// removedMark: next to a removed Work directory, so Ensure doesn't make it again the next time anything asks for it.
func removedMark(dir string) string { return dir + ".removed" }

// WorkRemoved: the project's own Work was removed.
func (r *Runner) WorkRemoved(project string) bool {
	dir, err := r.Dir(project)
	if err != nil {
		return false
	}
	_, err = os.Stat(removedMark(dir))
	return err == nil
}

// RestoreWork gives the project its own Work again: a blank one (the removed one is in the trash to copy back from).
func (r *Runner) RestoreWork(project string) error {
	dir, err := r.Dir(project)
	if err != nil {
		return err
	}
	if err := os.Remove(removedMark(dir)); err != nil && !os.IsNotExist(err) {
		return err
	}
	_, err = r.Ensure(project)
	return err
}

// RemovePanel moves a panel to trash/panels/<project>-<name>-<time>. A project's own Work can go too: it then stays
// away (removedMark) until RestoreWork.
func (r *Runner) RemovePanel(key string) (string, error) {
	key = r.Canon(key) // an old name of a renamed panel (rename.go)
	project, panel := SplitKey(key)
	if panel == CodeName {
		return "", errCodeFixed()
	}
	label := panel
	if panel == "" {
		label = "work"
	}
	dir, err := r.Dir(key)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(dir); err != nil {
		return "", fmt.Errorf("no panel %q in %s", label, project)
	}
	base := filepath.Join(r.Root, "trash", PanelsDir)
	if err := os.MkdirAll(base, 0o755); err != nil {
		return "", err
	}
	trash := filepath.Join(base, project+"-"+label+"-"+time.Now().Format("20060102-150405"))
	if panel == "" {
		if err := os.WriteFile(removedMark(dir), []byte(trash+"\n"), 0o644); err != nil {
			return "", err
		}
	}
	if err := os.Rename(dir, trash); err != nil {
		if panel == "" {
			_ = os.Remove(removedMark(dir))
		}
		return "", err
	}
	r.mu.Lock()
	delete(r.installed, dir)
	r.mu.Unlock()
	return trash, nil
}

// UnremovePanel puts a panel RemovePanel moved to trash back where it was (the undo in the toast). trash must be
// one of Gerdr's trash/panels directories, and the panel's place must be free (not added again meanwhile).
func (r *Runner) UnremovePanel(key, trash string) error {
	dir, err := r.Dir(key)
	if err != nil {
		return err
	}
	base := filepath.Join(r.Root, "trash", PanelsDir)
	if rel, err := filepath.Rel(base, trash); err != nil || rel == "." || strings.HasPrefix(rel, "..") || strings.ContainsRune(rel, filepath.Separator) {
		return fmt.Errorf("%s isn't a removed panel", trash)
	}
	if _, err := os.Stat(trash); err != nil {
		return fmt.Errorf("%s is gone from the trash", trash)
	}
	if _, err := os.Stat(dir); err == nil {
		return fmt.Errorf("there is a panel at %s again; it wasn't replaced", dir)
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return err
	}
	if err := r.checkRestore(trash); err != nil {
		return err
	}
	if err := os.Rename(trash, dir); err != nil {
		return err
	}
	_ = os.Remove(removedMark(dir)) // a project's own panel: no longer removed
	r.mu.Lock()
	delete(r.installed, dir)
	r.mu.Unlock()
	_, err = r.Ensure(key)
	return err
}

var badName = regexp.MustCompile(`[/\\.\s]+`)

// nameFromURL: the repository's name ("https://github.com/o/task-board.git" → "task-board").
func nameFromURL(u string) string {
	u = strings.TrimSuffix(strings.TrimSuffix(u, "/"), ".git")
	if i := strings.LastIndexAny(u, "/:"); i >= 0 {
		u = u[i+1:]
	}
	u = strings.Trim(badName.ReplaceAllString(u, "-"), "-")
	if u == "" {
		u = "panel"
	}
	return u
}

// addPanel makes <panels>/<name> (another name if it's taken: name-2…) with fill, then adds the built-in files it
// lacks (a repository's own versions of them count as edited and stay). A failed fill leaves nothing behind. It is
// filled beside its place and moved in when complete: a clone takes a while, and until it ended the rail listed the
// half of a panel that was there, and mounting it wrote built-in files under the clone.
func (r *Runner) addPanel(project, name string, fill func(dir string) error) (string, error) {
	if project == "" {
		project = DefaultProject
	}
	name = strings.TrimSpace(name)
	if !validProject(name) {
		return "", fmt.Errorf("bad panel name %q: no / \\ . or control characters", name)
	}
	key := PanelKey(project, name)
	dir, err := r.Dir(key)
	if err != nil {
		return "", err
	}
	for i := 2; ; i++ {
		if _, err := os.Stat(dir); os.IsNotExist(err) {
			break
		}
		key = PanelKey(project, fmt.Sprintf("%s-%d", name, i))
		if dir, err = r.Dir(key); err != nil {
			return "", err
		}
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return "", err
	}
	// A dot-name is no panel (validProject), so nothing lists it
	tmp, err := os.MkdirTemp(filepath.Dir(dir), ".adding-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	staged := filepath.Join(tmp, "panel")
	if err := fill(staged); err != nil {
		return "", err
	}
	// Windows refuses to move a folder while a virus scanner still reads the files just written: give it a moment
	for try := 0; ; try++ {
		err := os.Rename(staged, dir)
		if err == nil {
			break
		}
		if try == 10 || runtime.GOOS != "windows" {
			return "", err
		}
		time.Sleep(300 * time.Millisecond)
	}
	r.mu.Lock()
	delete(r.installed, dir)
	r.mu.Unlock()
	if _, err := r.Ensure(key); err != nil {
		return key, err
	}
	return key, nil
}

// Update pulls the panel's repository. The user's own changes stay on top: their workflow (skills/), edits their
// agent made, committed or not, are rebased onto what came in (--rebase --autostash), so a published panel's defaults
// never overwrite their choices. A conflict is undone and reported, nothing is half-applied.
// It returns git's output and how many commits came in: the UI says the count, as git's output is a wall of text
// nobody reads in a toast.
func (r *Runner) Update(ctx context.Context, project string) (string, int, error) {
	project = r.Canon(project) // an old name of a renamed panel (rename.go)
	dir, err := r.Dir(project)
	if err != nil {
		return "", 0, err
	}
	// Measured on the upstream, not HEAD: the person's own commits are rebased, so HEAD moves even when nothing came in
	before, err := git(dir, "rev-parse", "@{u}")
	if err != nil {
		before, _ = git(dir, "rev-parse", "HEAD")
	}
	liftUIPrefs(dir) // a rename older Gerdr wrote into ui/ui.json would be stashed, and lost on a conflict
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "-c", "user.name=Gerdr", "-c", "user.email=gerdr@localhost", "pull", "--rebase", "--autostash")
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		_ = exec.Command("git", "-C", dir, "rebase", "--abort").Run()
		return "", 0, fmt.Errorf("git pull: %s", strings.TrimSpace(string(out)))
	}
	n := 0
	if before != "" {
		if c, err := git(dir, "rev-list", "--count", before+"..@{u}"); err == nil {
			n, _ = strconv.Atoi(c)
		}
	}
	r.mu.Lock()
	delete(r.installed, dir) // built-in files it doesn't have come back
	r.mu.Unlock()
	if _, err := r.Ensure(project); err != nil {
		return "", 0, err
	}
	return strings.TrimSpace(string(out)), n, nil
}

func git(dir string, args ...string) (string, error) {
	out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
	return strings.TrimSpace(string(out)), err
}
