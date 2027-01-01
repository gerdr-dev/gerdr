package work

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// A panel can also come as a zip file, for one handed over without a repository (`gerdr panel install board.zip`,
// `gerdr panel update board --zip board-2.zip`; command line only, it is the rare case). There is no git to merge with,
// so what the zip brought is remembered as hashes (zipFile): an update then replaces what the person left alone, keeps
// what they changed, and refuses, with nothing applied, where both sides changed the same file (as a git update does).

// zipFile, in a panel installed or updated from a zip: which one, and the hash of each file it brought.
const zipFile = ".gerdr-zip.json"

type zipOf struct {
	Name  string            `json:"name"`
	Files map[string]string `json:"files"`
}

// A panel is source files and some pictures; anything far bigger is a mistake (or a zip bomb).
const (
	maxZipBytes = 512 << 20
	maxZipFiles = 20000
)

func readZipOf(dir string) zipOf {
	var z zipOf
	b, _ := os.ReadFile(filepath.Join(dir, zipFile))
	_ = json.Unmarshal(b, &z)
	return z
}

func writeZipOf(dir string, z zipOf) error {
	b, err := json.MarshalIndent(z, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, zipFile), append(b, '\n'), 0o644)
}

// notPanel: files of a zip that aren't the panel. Someone who zips an installed panel's folder packs their own data
// (user/), their screen additions, its git and Gerdr's records along: none of that may land in another's panel.
func notPanel(rel string) bool {
	switch rel {
	case ScreenFile, ".builtin.json", zipFile, archiveFile:
		return true
	}
	parts := strings.Split(rel, "/")
	// Any case: on a disk that ignores case, USER/ and .GIT/ are the same folders
	if strings.EqualFold(parts[0], UserDir) || strings.EqualFold(parts[0], "__MACOSX") {
		return true
	}
	for _, p := range parts {
		if strings.EqualFold(p, ".git") || p == "node_modules" || p == ".DS_Store" {
			return true
		}
	}
	return false
}

// unzipPanel unpacks the panel in the zip file into dst (created) and returns what it brought. The panel is at the
// zip's top or in one folder there (GitHub's Download ZIP, a folder compressed in Finder). ui/ui.json is enough to tell
// one: ui/package.json is Gerdr's own file until the panel changes it, so a zip may well leave it out.
func unzipPanel(file, dst string) (zipOf, error) {
	out := zipOf{Name: filepath.Base(file), Files: map[string]string{}}
	z, err := zip.OpenReader(file)
	if err != nil {
		return out, fmt.Errorf(i18n.S("打不开 zip 文件 %s: %w", "can't open the zip file %s: %w"), file, err)
	}
	defer z.Close()
	root, found := "", false
	for _, f := range z.File {
		pre, ok := strings.CutSuffix(f.Name, "ui/ui.json")
		if !ok {
			pre, ok = strings.CutSuffix(f.Name, "ui/package.json")
		}
		if !ok || strings.HasPrefix(f.Name, "__MACOSX/") || strings.Count(pre, "/") > 1 || (pre != "" && !strings.HasSuffix(pre, "/")) {
			continue
		}
		if found && pre != root && pre != "" && root != "" {
			return out, fmt.Errorf(i18n.S("%s 里有不止一个面板", "%s holds more than one panel"), out.Name)
		}
		if !found || pre == "" {
			root, found = pre, true
		}
	}
	if !found {
		return out, fmt.Errorf(i18n.S("%s 不是 Gerdr 面板：里面没有 ui/ui.json", "%s isn't a Gerdr panel: it has no ui/ui.json"), out.Name)
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return out, err
	}
	left := int64(maxZipBytes)
	// Gerdr's own files in a zipped installed panel, by the hashes it kept there: left out while untouched, or they
	// would count as the panel's edits and never be upgraded again (install)
	marks := map[string]string{}
	for _, f := range z.File {
		rel, ok := strings.CutPrefix(f.Name, root)
		if !ok || rel == "" || strings.HasSuffix(rel, "/") {
			continue
		}
		if rel == ".builtin.json" {
			if in, err := f.Open(); err == nil {
				_ = json.NewDecoder(io.LimitReader(in, 1<<20)).Decode(&marks)
				in.Close()
			}
		}
		if path.Clean(rel) == rel && notPanel(rel) {
			continue
		}
		local, err := filepath.Localize(rel)
		if err != nil || strings.ContainsAny(rel, "\\:") || !f.Mode().IsRegular() {
			return out, fmt.Errorf(i18n.S("%s 里有不能解压的路径或链接：%s", "%s holds an unsafe path or a link: %s"), out.Name, f.Name)
		}
		if len(out.Files) >= maxZipFiles {
			return out, fmt.Errorf(i18n.S("%s 里的文件太多", "%s holds too many files"), out.Name)
		}
		b, err := readEntry(f, left)
		if err != nil {
			return out, fmt.Errorf("%s: %s: %w", out.Name, f.Name, err)
		}
		left -= int64(len(b))
		p := filepath.Join(dst, local)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return out, err
		}
		// O_EXCL: two names that are one file here (a disk that ignores case) fail instead of one winning silently
		if err := writeNew(p, b, 0o644|f.Mode().Perm()&0o111); err != nil {
			return out, err
		}
		out.Files[rel] = hash(b)
	}
	for rel, h := range marks {
		if out.Files[rel] == h {
			delete(out.Files, rel)
			if err := os.Remove(filepath.Join(dst, filepath.FromSlash(rel))); err != nil {
				return out, err
			}
		}
	}
	return out, nil
}

func readEntry(f *zip.File, left int64) ([]byte, error) {
	in, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer in.Close()
	b, err := io.ReadAll(io.LimitReader(in, left+1))
	if err == nil && int64(len(b)) > left {
		err = errors.New(i18n.S("解压出来太大", "too big unpacked"))
	}
	return b, err
}

func writeNew(p string, b []byte, mode fs.FileMode) error {
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	return errors.Join(err, f.Close())
}

// panelMeta: what a panel says about itself in ui/ui.json that an install from a zip looks at. Title is compared as it
// is written (a text, or one per language).
func panelMeta(dir string) (title, minGerdr string) {
	var c struct {
		Title    any    `json:"title"`
		MinGerdr string `json:"minGerdr"`
	}
	b, _ := os.ReadFile(filepath.Join(dir, "ui", "ui.json"))
	_ = json.Unmarshal(b, &c)
	if c.Title != nil {
		t, _ := json.Marshal(c.Title)
		title = string(t)
	}
	return title, strings.TrimSpace(c.MinGerdr)
}

func checkMinGerdr(dir, version string) error {
	if _, need := panelMeta(dir); need != "" && version != "" && !strings.HasSuffix(version, "-dev") && compareVersions(version, need) < 0 {
		return fmt.Errorf("%w (%s)", ErrNeedsNewer, need)
	}
	return nil
}

// InstallZip adds the panel in a zip file to the project, named name (or after the file). version: the running Gerdr.
func (r *Runner) InstallZip(project, file, name, version string) (string, error) {
	if name == "" {
		base := filepath.Base(file)
		name = nameFromURL(strings.TrimSuffix(base, filepath.Ext(base)))
	}
	return r.addPanel(project, name, func(dir string) error {
		z, err := unzipPanel(file, dir)
		if err != nil {
			return err
		}
		if err := checkMinGerdr(dir, version); err != nil {
			return err
		}
		return writeZipOf(dir, z)
	})
}

// ZipUpdate: what UpdateZip did, paths relative to the panel.
type ZipUpdate struct {
	Written []string `json:"written"`
	Removed []string `json:"removed,omitempty"`
	// Kept: the person's own changes the zip had nothing new for
	Kept []string `json:"kept,omitempty"`
	// Backup: where the replaced and removed files went
	Backup string `json:"backup,omitempty"`
}

// UpdateZip brings a panel to what a zip file holds. user/ and files the zip never brought stay. force: the zip's
// version wins where the person changed the same file, and a zip of a differently named panel is taken; the files it
// replaces are in the trash either way.
func (r *Runner) UpdateZip(key, file, version string, force bool) (ZipUpdate, error) {
	r.zipMu.Lock()
	defer r.zipMu.Unlock()
	res := ZipUpdate{Written: []string{}}
	key = r.Canon(key)
	project, panel := SplitKey(key)
	if panel == CodeName {
		return res, errCodeFixed()
	}
	dir, err := r.Ensure(key)
	if err != nil {
		return res, err
	}
	// Those have an update of their own, which files changed behind its back would only get in the way of
	if b := addons.Binding(dir); b.Addon != "" {
		return res, fmt.Errorf(i18n.S("这个面板来自扩展 %s，请更新那个扩展", "this panel comes from the add-on %s: update that instead"), b.Addon)
	}
	if src, err := r.Source(key); err != nil {
		return res, err
	} else if src.Git && src.Remote != "" {
		return res, fmt.Errorf(i18n.S("这个面板跟着仓库 %s 更新，请用 gerdr panel update；要用 zip 就另装一份：gerdr panel install <zip>", "this panel follows the repository %s: use gerdr panel update, or install the zip as another panel (gerdr panel install <zip>)"), src.Remote)
	}
	if _, err := os.Stat(filepath.Join(dir, archiveFile)); err == nil {
		return res, errors.New(i18n.S("这个面板跟着它的 GitHub 仓库更新，不能用 zip 更新", "this panel follows its GitHub repository and can't be updated from a zip"))
	}

	// Beside the panel, so moving a file in is a rename
	tmp, err := os.MkdirTemp(filepath.Dir(dir), ".adding-")
	if err != nil {
		return res, err
	}
	defer os.RemoveAll(tmp)
	staged := filepath.Join(tmp, "panel")
	next, err := unzipPanel(file, staged)
	if err != nil {
		return res, err
	}
	if err := checkMinGerdr(staged, version); err != nil {
		return res, err
	}
	was, _ := panelMeta(dir)
	if now, _ := panelMeta(staged); !force && was != "" && now != "" && was != now {
		return res, fmt.Errorf(i18n.S("zip 里的面板叫 %s，要更新的这个叫 %s，像是两个面板，没有更新。确认就是它的话加 --force", "the zip holds the panel %s, this one is %s: they look like two panels, nothing was updated. Add --force if it is the right one"), now, was)
	}

	prev := readZipOf(dir)
	marks := map[string]string{}
	if b, err := os.ReadFile(filepath.Join(dir, ".builtin.json")); err == nil {
		_ = json.Unmarshal(b, &marks)
	}
	var write, remove, clash []string
	for rel, h := range next.Files {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		b, err := os.ReadFile(p)
		gone := errors.Is(err, fs.ErrNotExist)
		if err != nil && !gone {
			return res, err
		}
		cur := ""
		if !gone {
			cur = hash(b)
		}
		switch {
		case cur == h:
		case h == prev.Files[rel] && !gone && cur == marks[rel]: // Gerdr's own file, upgraded by Gerdr since
		case gone && prev.Files[rel] == "", !gone && (cur == prev.Files[rel] || cur == marks[rel]):
			write = append(write, rel)
		case h == prev.Files[rel]: // only the person changed (or removed) it
			res.Kept = append(res.Kept, rel)
		default:
			clash = append(clash, rel)
			write = append(write, rel)
		}
	}
	for rel, h := range prev.Files {
		if _, still := next.Files[rel]; still {
			continue
		}
		// One the person changed stays, now theirs
		b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(rel)))
		switch {
		case err != nil || hash(b) == marks[rel]: // gone already, or Gerdr's own file: install looks after it
		case hash(b) == h:
			remove = append(remove, rel)
		default:
			res.Kept = append(res.Kept, rel)
		}
	}
	for _, l := range [][]string{write, remove, clash, res.Kept} {
		sort.Strings(l)
	}
	if len(clash) > 0 && !force {
		return ZipUpdate{Written: []string{}}, fmt.Errorf(i18n.S("这些文件在本机改过，zip 里也不一样，没有更新：\n  %s\n加 --force 用 zip 里的版本（本机的会放进回收站）", "these files were changed here and differ in the zip, nothing was updated:\n  %s\nAdd --force to take the zip's (yours go to the trash)"), strings.Join(clash, "\n  "))
	}

	if len(write)+len(remove) > 0 {
		label := panel
		if label == "" {
			label = "work"
		}
		base := filepath.Join(r.Root, "trash", "panel-files")
		if err := os.MkdirAll(base, 0o755); err != nil {
			return res, err
		}
		backup, err := os.MkdirTemp(base, project+"-"+label+"-"+time.Now().Format("20060102-150405")+"-")
		if err != nil {
			return res, err
		}
		saved, err := swapFiles(dir, staged, backup, write, remove)
		if err != nil {
			return ZipUpdate{Written: []string{}}, err
		}
		if saved {
			res.Backup = backup
		} else {
			_ = os.Remove(backup)
		}
	}
	res.Written, res.Removed = append(res.Written, write...), remove
	if err := writeZipOf(dir, next); err != nil {
		return res, err
	}
	r.mu.Lock()
	delete(r.installed, dir) // built-in files it doesn't have come back
	r.mu.Unlock()
	_, err = r.Ensure(key)
	return res, err
}

// swapFiles puts staged's write files into dir and takes the remove ones out, what was there copied to backup first
// (saved: there was any). An error on the way puts everything back.
func swapFiles(dir, staged, backup string, write, remove []string) (saved bool, err error) {
	had := map[string]bool{}
	for _, rel := range append(append([]string{}, write...), remove...) {
		rel = filepath.FromSlash(rel)
		b, err := os.ReadFile(filepath.Join(dir, rel))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return false, err
		}
		if err := putFile(filepath.Join(dir, rel), filepath.Join(backup, rel), b); err != nil {
			return false, err
		}
		had[rel] = true
	}
	var done []string
	defer func() {
		if err == nil {
			return
		}
		for _, rel := range done {
			p := filepath.Join(dir, rel)
			if !had[rel] {
				_ = os.Remove(p)
			} else if b, e := os.ReadFile(filepath.Join(backup, rel)); e == nil {
				err = errors.Join(err, putFile(filepath.Join(backup, rel), p, b))
			}
		}
	}()
	// Removals first: a file the new version turned into a folder must make room
	for _, rel := range remove {
		rel = filepath.FromSlash(rel)
		done = append(done, rel)
		if err := os.Remove(filepath.Join(dir, rel)); err != nil {
			return false, err
		}
		// Folders left empty go too; Remove refuses one with anything in it
		for d := filepath.Dir(rel); d != "."; d = filepath.Dir(d) {
			if os.Remove(filepath.Join(dir, d)) != nil {
				break
			}
		}
	}
	for _, rel := range write {
		rel = filepath.FromSlash(rel)
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return false, err
		}
		done = append(done, rel)
		if err := os.Rename(filepath.Join(staged, rel), p); err != nil {
			return false, err
		}
	}
	return len(had) > 0, nil
}

// putFile writes b to dst with the permissions of the file it came from.
func putFile(from, dst string, b []byte) error {
	mode := fs.FileMode(0o644)
	if st, err := os.Stat(from); err == nil {
		mode = st.Mode().Perm()
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.WriteFile(dst, b, mode)
}
