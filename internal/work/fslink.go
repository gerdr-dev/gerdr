package work

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// A folder of the panel's user/ kept among the person's own files (ctx.fs.link). What a person writes in a panel sits in
// its user/, a hidden folder next to the panel's program; its files sit in ~/Gerdr/<project>. A panel whose pages
// belong with those files moves them there and leaves a link: its functions, patterns, pages and old paths go on saying
// user/notes, and there is one folder to look in, back up or sync. The link is the whole record: nothing to keep in
// step, and the paths work for every program. Only right under user/, so finding a panel's links is one ReadDir; only
// into the project's own folder, as ctx.fs otherwise stays inside the panel's directory.

// Links are this panel's linked folders: "user/notes" → where it is.
func (r *Runner) Links(key string) map[string]string {
	dir, err := r.Dir(key)
	if err != nil {
		return nil
	}
	list, _ := os.ReadDir(filepath.Join(dir, "user"))
	var out map[string]string
	for _, e := range list {
		if e.IsDir() || e.Type().IsRegular() {
			continue
		}
		// Readlink rather than the mode: a Windows junction isn't a symlink to Go
		to, err := os.Readlink(filepath.Join(dir, "user", e.Name()))
		if err != nil || !filepath.IsAbs(to) || !r.inFolder(key, to) {
			continue
		}
		if out == nil {
			out = map[string]string{}
		}
		out["user/"+e.Name()] = filepath.Clean(to)
	}
	return out
}

// linked: where rel is when it is in a linked folder of the panel at dir, by reading that one link.
func linked(dir, rel string) (string, bool) {
	in, ok := strings.CutPrefix(rel, "user/")
	if !ok {
		return "", false
	}
	name, in, _ := strings.Cut(in, "/")
	to, err := os.Readlink(filepath.Join(dir, "user", name))
	if err != nil || !filepath.IsAbs(to) {
		return "", false
	}
	return filepath.Join(to, filepath.FromSlash(in)), true
}

// RealPath is where a path of the panel's is, through its links.
func (r *Runner) RealPath(key, rel string) (string, error) {
	dir, err := r.Dir(key)
	if err != nil {
		return "", err
	}
	if to, ok := linked(dir, rel); ok && r.inFolder(key, to) {
		return to, nil
	}
	return filepath.Join(dir, filepath.FromSlash(rel)), nil
}

// PanelPath is the other way: what the panel calls the file at full, false when it isn't one of its files.
func (r *Runner) PanelPath(key, full string) (string, bool) {
	dir, err := r.Dir(key)
	if err != nil {
		return "", false
	}
	if rel, err := filepath.Rel(dir, full); err == nil && filepath.IsLocal(rel) {
		return filepath.ToSlash(rel), true
	}
	for from, to := range r.Links(key) {
		if rel, err := filepath.Rel(to, full); err == nil && filepath.IsLocal(rel) {
			return strings.TrimSuffix(from+"/"+filepath.ToSlash(rel), "/."), true
		}
	}
	return "", false
}

// inFolder: p (absolute, there or not) is inside the project's folder under ~/Gerdr.
func (r *Runner) inFolder(key, p string) bool {
	return within(r.folder(key), p)
}

// folder is the project's folder with links resolved, "" when there is none.
func (r *Runner) folder(key string) string {
	if r == nil || r.Folder == nil {
		return ""
	}
	home := r.Folder(key)
	if home == "" {
		return ""
	}
	return realOf(home)
}

func within(home, p string) bool {
	return home != "" && strings.HasPrefix(realOf(p), home+string(filepath.Separator))
}

// inHome is inFolder for a run, which asks for every file it reads: the folder is looked up once.
func (r *runner) inHome(p string) bool {
	if r.home == nil {
		home := r.r.folder(r.project)
		r.home = &home
	}
	return within(*r.home, p)
}

// realOf resolves the links in p as far as it exists.
func realOf(p string) string {
	p = filepath.Clean(p)
	rest := ""
	for at := p; ; {
		if real, err := filepath.EvalSymlinks(at); err == nil {
			return filepath.Join(real, rest)
		}
		up := filepath.Dir(at)
		if up == at {
			return p
		}
		at, rest = up, filepath.Join(filepath.Base(at), rest)
	}
}

// link: the folder at p of the panel lives at to from now on. What is in it moves there.
func (r *runner) link(p, to string) error {
	rel, err := cleanRel(p)
	if err != nil {
		return err
	}
	if name, ok := strings.CutPrefix(rel, "user/"); !ok || name == "" || strings.Contains(name, "/") {
		return fmt.Errorf("%s: only a folder right under user/ can be linked", p)
	}
	if !filepath.IsAbs(to) || !r.inHome(to) {
		return fmt.Errorf("%s: a panel's folder can only be linked into its project's folder (ctx.artifacts)", to)
	}
	to = filepath.Clean(to)
	full := filepath.Join(r.dir, filepath.FromSlash(rel))
	fsWrite.Lock()
	defer fsWrite.Unlock()
	there, err := os.ReadDir(to)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if st, err := os.Lstat(full); err == nil && st.IsDir() {
		// A folder of files: it becomes the one at to, whole, in one step, so nothing is ever half there
		if len(there) > 0 {
			return fmt.Errorf("%s already has files in it", to)
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			return err
		}
		if err := os.Remove(to); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if err := os.Rename(full, to); err != nil {
			return err
		}
		if err := makeLink(to, full); err != nil {
			if back := os.Rename(to, full); back != nil {
				return fmt.Errorf("%w; the files are in %s now, and couldn't be moved back: %v", err, to, back)
			}
			return err
		}
	} else {
		if err == nil {
			if _, err := os.Readlink(full); err != nil {
				return fmt.Errorf("%s is a file", p)
			}
			if err := os.Remove(full); err != nil {
				return err
			}
		}
		if err := os.MkdirAll(to, 0o755); err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := makeLink(to, full); err != nil {
			return err
		}
	}
	r.changed(rel)
	return nil
}

// makeLink: a symlink; on Windows, where making one takes a privilege most people don't have, a junction.
func makeLink(to, at string) error {
	err := os.Symlink(to, at)
	if err == nil || runtime.GOOS != "windows" {
		return err
	}
	if out, e := exec.Command("cmd", "/c", "mklink", "/J", at, to).CombinedOutput(); e != nil {
		return fmt.Errorf("mklink: %s", strings.TrimSpace(string(out)))
	}
	return nil
}
