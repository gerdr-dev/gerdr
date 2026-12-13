// Package memlayer is the person's memory as Gerdr keeps it: three layers, chosen by where a fact holds, never by
// who wrote it or which agent runs (docs/dev/MEMORY.md):
//
//   - global: <GERDR_DIR>/memory, about the person, given to every conversation;
//   - project: <GERDR_DIR>/projects/<id>/memory, given to the project's conversations;
//   - repository: internal/repomem, given to every conversation working in that repository.
//
// Global and project share Claude Code's auto-memory format (one fact per .md with frontmatter name / description /
// type, MEMORY.md the index, one line per file; the index goes into the prompt, entries are read on demand). A
// repository's notes are one-sentence rules, kept as "- " lines and put in whole (repomem).
//
// The agents' own memories (Claude Code's auto memory, Codex's memories, Gerdr Agent's) are switched off inside
// Gerdr: what one agent learned has to reach the others (2026-12-14, the person chose three layers over the seven
// places memory used to be kept).
package memlayer

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Index is a layer's index file.
const Index = "MEMORY.md"

// GlobalDir is the global layer of a Gerdr data directory.
func GlobalDir(root string) string { return filepath.Join(root, "memory") }

// Types an entry may have (Claude Code's).
var Types = []string{"user", "feedback", "project", "reference"}

var slugRE = regexp.MustCompile(`[^\p{L}\p{N}]+`)

// slug is a file name for a fact: its first words, readable in a file list.
func slug(fact string) string {
	s := strings.Trim(slugRE.ReplaceAllString(strings.ToLower(fact), "-"), "-")
	r := []rune(s)
	if len(r) > 40 {
		s = strings.TrimRight(string(r[:40]), "-")
	}
	if s == "" {
		s = "note"
	}
	return s
}

// oneLine squeezes a fact into an index line's hook.
func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

// Add writes one fact as an entry of the layer in dir and adds its index line. typ "" is "feedback". A fact whose
// text is already some entry's description isn't added again (added false, path of that entry).
func Add(dir, fact, typ string) (path string, added bool, err error) {
	fact = strings.TrimSpace(fact)
	if fact == "" {
		return "", false, errors.New("nothing to add")
	}
	if typ == "" {
		typ = "feedback"
	}
	ok := false
	for _, t := range Types {
		ok = ok || t == typ
	}
	if !ok {
		return "", false, fmt.Errorf("type %q: one of %s", typ, strings.Join(Types, ", "))
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", false, err
	}
	desc := oneLine(fact)
	if p := find(dir, desc); p != "" {
		return p, false, nil
	}
	name := slug(fact)
	path = filepath.Join(dir, name+".md")
	for i := 2; exists(path); i++ {
		path = filepath.Join(dir, fmt.Sprintf("%s-%d.md", name, i))
	}
	body := fmt.Sprintf("---\nname: %s\ndescription: %s\ntype: %s\n---\n\n%s（%s）\n", strings.TrimSuffix(filepath.Base(path), ".md"), desc, typ, fact, time.Now().Format("2006-01-02"))
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		return "", false, err
	}
	title := []rune(desc)
	if len(title) > 30 {
		title = append(title[:30], '…')
	}
	line := fmt.Sprintf("- [%s](%s) — %s\n", string(title), filepath.Base(path), desc)
	idx := filepath.Join(dir, Index)
	old, _ := os.ReadFile(idx)
	if len(old) > 0 && !strings.HasSuffix(string(old), "\n") {
		old = append(old, '\n')
	}
	return path, true, os.WriteFile(idx, append(old, line...), 0o644)
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// find is the entry in dir whose description is desc, "" for none.
func find(dir, desc string) string {
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if e.IsDir() || e.Name() == Index || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		for _, l := range strings.Split(string(b), "\n") {
			if d, ok := strings.CutPrefix(l, "description:"); ok && oneLine(d) == desc {
				return filepath.Join(dir, e.Name())
			}
		}
	}
	return ""
}

// Import moves the entries of an older memory folder of the same format (Gerdr Agent's own global memory) into dst
// once: entries dst lacks are copied with their index lines, then src is renamed to <src>.migrated so it is never
// read again and nothing is lost. An entry whose file name dst already has with other content is copied under a new
// name. No src: nothing to do.
func Import(src, dst string) error {
	ents, err := os.ReadDir(src)
	if err != nil {
		return nil
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	idx, _ := os.ReadFile(filepath.Join(src, Index))
	lines := strings.Split(string(idx), "\n")
	var add []string
	for _, e := range ents {
		if e.IsDir() || e.Name() == Index || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(src, e.Name()))
		if err != nil {
			return err
		}
		name := e.Name()
		if old, err := os.ReadFile(filepath.Join(dst, name)); err == nil {
			if string(old) == string(b) {
				continue
			}
			base := strings.TrimSuffix(name, ".md")
			for i := 2; exists(filepath.Join(dst, name)); i++ {
				name = fmt.Sprintf("%s-%d.md", base, i)
			}
		}
		if err := os.WriteFile(filepath.Join(dst, name), b, 0o644); err != nil {
			return err
		}
		line := ""
		for _, l := range lines {
			if strings.Contains(l, "("+e.Name()+")") {
				line = strings.Replace(l, "("+e.Name()+")", "("+name+")", 1)
				break
			}
		}
		if line == "" {
			_, desc := nameDesc(string(b))
			line = fmt.Sprintf("- [%s](%s) — %s", strings.TrimSuffix(name, ".md"), name, desc)
		}
		add = append(add, line)
	}
	if len(add) > 0 {
		p := filepath.Join(dst, Index)
		old, _ := os.ReadFile(p)
		if len(old) > 0 && !strings.HasSuffix(string(old), "\n") {
			old = append(old, '\n')
		}
		if err := os.WriteFile(p, append(old, strings.Join(add, "\n")+"\n"...), 0o644); err != nil {
			return err
		}
	}
	return os.Rename(src, src+".migrated")
}

// nameDesc: an entry's frontmatter name and description.
func nameDesc(s string) (name, desc string) {
	for _, l := range strings.Split(s, "\n") {
		if v, ok := strings.CutPrefix(l, "name:"); ok && name == "" {
			name = strings.TrimSpace(v)
		}
		if v, ok := strings.CutPrefix(l, "description:"); ok && desc == "" {
			desc = strings.TrimSpace(v)
		}
	}
	return
}

// Fact is one index line of a layer: the entry's file, the line's hook (its one-line fact) and the line as it is.
type Fact struct {
	File string `json:"file"`
	Text string `json:"text"`
	Line string `json:"line"`
}

var indexLine = regexp.MustCompile(`^- \[(.+?)\]\(([^)]+)\)(?:\s+—\s+(.*))?$`)

// List is a layer's index lines that name an entry.
func List(dir string) []Fact {
	b, _ := os.ReadFile(filepath.Join(dir, Index))
	var out []Fact
	for _, l := range strings.Split(string(b), "\n") {
		l = strings.TrimSpace(l)
		if m := indexLine.FindStringSubmatch(l); m != nil {
			text := m[3]
			if text == "" {
				text = m[1]
			}
			out = append(out, Fact{File: m[2], Text: text, Line: l})
		}
	}
	return out
}

// Remove deletes an entry (a file name in dir) and its index lines. No such entry: nothing to do.
func Remove(dir, file string) error {
	if file == "" || file == Index || strings.ContainsAny(file, `/\`) || !strings.HasSuffix(file, ".md") {
		return fmt.Errorf("not an entry: %q", file)
	}
	if err := os.Remove(filepath.Join(dir, file)); err != nil && !os.IsNotExist(err) {
		return err
	}
	p := filepath.Join(dir, Index)
	b, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	var keep []string
	for _, l := range strings.Split(string(b), "\n") {
		if m := indexLine.FindStringSubmatch(strings.TrimSpace(l)); m != nil && m[2] == file {
			continue
		}
		keep = append(keep, l)
	}
	return os.WriteFile(p, []byte(strings.Join(keep, "\n")), 0o644)
}
