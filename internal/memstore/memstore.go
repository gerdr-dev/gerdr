// Package memstore is the back end of Settings → Memory: the person's memory in its three layers (internal/memlayer,
// docs/dev/MEMORY.md) listed, read, edited and deleted — global (<GERDR_DIR>/memory), each Gerdr project's
// (<GERDR_DIR>/projects/<id>/memory) and each repository's notes (<GERDR_DIR>/repo-memory, internal/repomem).
//
// The agents write these files themselves; this is where a person sees and changes them, and the agents' next turn
// reads what was changed. Safety: only .md files in those folders (Allowed), symlinks resolved first — these
// endpoints write files and mustn't reach anywhere else.
package memstore

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/memlayer"
	"github.com/gerdr-dev/gerdr/internal/repomem"
)

const Index = "MEMORY.md"

type Entry struct {
	File        string `json:"file"` // 文件名（相对记忆目录）
	Path        string `json:"path"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Type        string `json:"type,omitempty"`
	Size        int64  `json:"size"`
	ModTime     int64  `json:"modTime"` // unix ms
}

type Store struct {
	ID string `json:"id"` // 记忆目录的路径（唯一）
	// Agent: which layer — global | project | repo (named agent from when it listed each agent's own memory)
	Agent string `json:"agent"`
	// Project: the Gerdr project's id, for agent "project".
	Project string `json:"project,omitempty"`
	Scope   string `json:"scope"` // global | project | repo
	// File: a repository's notes file (agent "repo"): the whole of its notes, one "- " line each (its entries)
	File string `json:"file,omitempty"`
	// Label：给人看的。项目的是项目路径（从目录名认不回来时就是目录名）
	Label   string  `json:"label"`
	Dir     string  `json:"dir"`
	Index   bool    `json:"index"` // 有没有 MEMORY.md
	Entries []Entry `json:"entries"`
	ModTime int64   `json:"modTime"` // 最近一次改动，排序用
}

// Roots are the three layers' folders.
type Roots struct {
	Global string // <GERDR_DIR>/memory (memlayer.GlobalDir)
	// Projects: <GERDR_DIR>/projects, each Gerdr project's memory in <id>/memory (agentwire.MemoryPrompt).
	Projects string
	Repos    string // <GERDR_DIR>/repo-memory (repomem.Dir)
}

func DefaultRoots(gerdrDir string) Roots {
	return Roots{Global: memlayer.GlobalDir(gerdrDir), Projects: filepath.Join(gerdrDir, "projects"), Repos: repomem.Dir(gerdrDir)}
}

// ListAll is every layer: global first, then the projects (names: id → name, see ListProjects), then the
// repositories with notes.
func ListAll(r Roots, names map[string]string) []Store {
	out := []Store{scan(Store{ID: r.Global, Agent: "global", Scope: "global", Label: i18n.S("全局", "Global"), Dir: r.Global})}
	out = append(out, ListProjects(r, names)...)
	return append(out, listRepos(r)...)
}

// listRepos: each repository's notes as a store whose entries are its lines (all in one file, edited whole).
func listRepos(r Roots) []Store {
	var out []Store
	for _, n := range repomem.List(filepath.Dir(r.Repos)) {
		st := Store{ID: n.Path, Agent: "repo", Scope: "repo", Label: n.Repo, Dir: r.Repos, File: n.Path, Index: true}
		var mod int64
		if fi, err := os.Stat(n.Path); err == nil {
			mod = fi.ModTime().UnixMilli()
		}
		st.ModTime = mod
		for _, l := range strings.Split(n.Text, "\n") {
			if l = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), "- ")); l != "" {
				st.Entries = append(st.Entries, Entry{File: filepath.Base(n.Path), Path: n.Path, Name: l, ModTime: mod})
			}
		}
		out = append(out, st)
	}
	return out
}

// ListProjects lists the Gerdr projects' shared memories (agent "project"): every project in names (id → name),
// even one with nothing saved yet, so there's a place to start one, plus any other project directory that has a
// memory. By name.
func ListProjects(r Roots, names map[string]string) []Store {
	if r.Projects == "" {
		return nil
	}
	ids := map[string]bool{}
	for id := range names {
		ids[id] = true
	}
	ents, _ := os.ReadDir(r.Projects)
	for _, e := range ents {
		if st, err := os.Stat(filepath.Join(r.Projects, e.Name(), "memory")); err == nil && st.IsDir() {
			ids[e.Name()] = true
		}
	}
	var out []Store
	for id := range ids {
		label := names[id]
		if label == "" {
			label = id
		}
		dir := filepath.Join(r.Projects, id, "memory")
		out = append(out, scan(Store{ID: dir, Agent: "project", Scope: "project", Project: id, Label: label, Dir: dir}))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Label < out[j].Label })
	return out
}

// scan 读一个记忆目录：每个 .md（除了 MEMORY.md）一条，按改动时间新的在前。Codex 的可能有子目录，一起扫。
func scan(s Store) Store {
	s.Entries = []Entry{}
	_ = filepath.WalkDir(s.Dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.EqualFold(filepath.Ext(p), ".md") {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		if mt := info.ModTime().UnixMilli(); mt > s.ModTime {
			s.ModTime = mt
		}
		rel, _ := filepath.Rel(s.Dir, p)
		if rel == Index {
			s.Index = true
			return nil
		}
		e := Entry{File: rel, Path: p, Size: info.Size(), ModTime: info.ModTime().UnixMilli()}
		if b, err := readHead(p, 4096); err == nil {
			e.Name, e.Description, e.Type = frontmatter(b)
		}
		if e.Name == "" {
			e.Name = strings.TrimSuffix(filepath.Base(rel), filepath.Ext(rel))
		}
		s.Entries = append(s.Entries, e)
		return nil
	})
	sort.Slice(s.Entries, func(i, j int) bool { return s.Entries[i].ModTime > s.Entries[j].ModTime })
	return s
}

func readHead(p string, n int) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	b := make([]byte, n)
	k, _ := f.Read(b)
	return string(b[:k]), nil
}

// frontmatter 读开头 --- 之间的 name / description / type（Claude 的新格式把 type 放在 metadata 下面，缩进的也认）。
func frontmatter(s string) (name, desc, typ string) {
	if !strings.HasPrefix(s, "---") {
		return
	}
	lines := strings.Split(s, "\n")
	for _, l := range lines[1:] {
		t := strings.TrimSpace(l)
		if t == "---" {
			break
		}
		k, v, ok := strings.Cut(t, ":")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch strings.TrimSpace(k) {
		case "name":
			name = v
		case "description":
			desc = v
		case "type":
			typ = v
		}
	}
	return
}

// ---- 读 / 写 / 删 ----

var ErrNotAllowed = errors.New(i18n.S("只能读写记忆目录里的 .md 文件", "Only .md files in the memory directory can be read or written"))

// Allowed：p 是不是某家记忆目录里的 .md。符号链接解开再判断（链到别处的不算）；文件还不存在（新建）时看它所在的目录。
func Allowed(r Roots, p string) (string, error) {
	if !filepath.IsAbs(p) || !strings.EqualFold(filepath.Ext(p), ".md") {
		return "", ErrNotAllowed
	}
	p = filepath.Clean(p)
	real := resolve(p)
	// 原样的路径对原样的根、解开的路径对解开的根，两个都得在里面（macOS 的 /var、/tmp 本身就是链接，混着比会对不上）
	if !inRoots(r, p, false) || !inRoots(r, real, true) {
		return "", ErrNotAllowed
	}
	return p, nil
}

// resolve：解开符号链接。文件 / 目录还不存在（新建一条记忆）时，解开最深一层存在的祖先，再接上后面那段。
func resolve(p string) string {
	rest := ""
	for d := p; ; d = filepath.Dir(d) {
		if rd, err := filepath.EvalSymlinks(d); err == nil {
			return filepath.Join(rd, rest)
		}
		if filepath.Dir(d) == d {
			return p
		}
		rest = filepath.Join(filepath.Base(d), rest)
	}
}

var resolveFn = resolve

func inRoots(r Roots, p string, resolve bool) bool {
	norm := func(root string) string {
		if resolve {
			// The deepest existing ancestor, like the path: a root that doesn't exist yet (no project has a
			// memory) must still compare equal through /var → /private/var
			return resolveFn(root)
		}
		return filepath.Clean(root)
	}
	rel := func(root string) (string, bool) {
		if root == "" {
			return "", false
		}
		x, err := filepath.Rel(norm(root), p)
		return x, err == nil && x != "." && !strings.HasPrefix(x, "..")
	}
	if x, ok := rel(r.Global); ok && !strings.Contains(x, string(filepath.Separator)) {
		return true
	}
	if x, ok := rel(r.Repos); ok && !strings.Contains(x, string(filepath.Separator)) {
		return true
	}
	// A Gerdr project's directory also holds its panels and layout: only <id>/memory/ counts
	if x, ok := rel(r.Projects); ok {
		parts := strings.Split(filepath.ToSlash(x), "/")
		return len(parts) == 3 && parts[1] == "memory"
	}
	return false
}

// LayerOf is the layer a path is a file of (global / project / repo), "" when it is none of the memory's files.
func LayerOf(r Roots, p string) string {
	p, err := Allowed(r, p)
	if err != nil {
		return ""
	}
	for _, x := range []struct{ root, layer string }{{r.Global, "global"}, {r.Repos, "repo"}} {
		if x.root != "" && filepath.Dir(p) == filepath.Clean(x.root) {
			return x.layer
		}
	}
	return "project"
}

func Read(r Roots, p string) (string, error) {
	p, err := Allowed(r, p)
	if err != nil {
		return "", err
	}
	b, err := os.ReadFile(p)
	return string(b), err
}

func Write(r Roots, p, content string) error {
	p, err := Allowed(r, p)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	// 先写临时文件再改名：agent 可能正好在读
	tmp := fmt.Sprintf("%s.tmp-%d", p, time.Now().UnixNano())
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// Delete 删掉一条记忆，并把同目录 MEMORY.md 里指向它的那几行一起删掉（不然索引里留着一条找不到文件的）。
func Delete(r Roots, p string) error {
	p, err := Allowed(r, p)
	if err != nil {
		return err
	}
	if filepath.Base(p) == Index {
		return errors.New(i18n.S("索引不能删，改它的内容就行", "The index can't be deleted; edit its content instead"))
	}
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	idx := filepath.Join(filepath.Dir(p), Index)
	b, err := os.ReadFile(idx)
	if err != nil {
		return nil
	}
	name := filepath.Base(p)
	var keep []string
	changed := false
	for _, l := range strings.Split(string(b), "\n") {
		if strings.Contains(l, "("+name+")") || strings.Contains(l, "(./"+name+")") {
			changed = true
			continue
		}
		keep = append(keep, l)
	}
	if !changed {
		return nil
	}
	return Write(r, idx, strings.Join(keep, "\n"))
}
