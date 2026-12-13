package addons

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Plan changes only to files the publisher shipped. In particular we never
// replace a project directory, move its user data, or traverse its workspaces.
type panelFile struct {
	data []byte
	mode fs.FileMode
}
type change struct {
	dir, rel      string
	before, after *panelFile
}

func readTree(dir string) (map[string]*panelFile, error) {
	files := map[string]*panelFile{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("unsupported file %s", path)
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		files[rel] = &panelFile{data, info.Mode().Perm()}
		return nil
	})
	return files, err
}

func (m *Manager) panelChanges(id, tmp string, mf *Manifest) ([]change, error) {
	var changes []change
	for dir, b := range m.bindings(id) {
		if !slices.ContainsFunc(mf.Panels, func(p PanelSpec) bool { return b.ID == p.ID }) {
			return nil, fmt.Errorf(i18n.S("新版不再提供面板 %s，请先移除它", "The update drops panel %s. Remove it first"), dir)
		}
		oldSrc, newSrc := template(filepath.Join(m.dir, id), b.ID), template(tmp, b.ID)
		if hashDir(oldSrc) != b.Template {
			return nil, fmt.Errorf("%w: %s", ErrConflict, dir)
		}
		old, err := readTree(oldSrc)
		if err != nil {
			return nil, err
		}
		next, err := readTree(newSrc)
		if err != nil {
			return nil, err
		}
		prev, _ := json.Marshal(b)
		b.Template = hashDir(newSrc)
		marker, _ := json.Marshal(b)
		old[bindingFile] = &panelFile{prev, 0644}
		next[bindingFile] = &panelFile{marker, 0644}
		for rel := range old {
			if _, ok := next[rel]; !ok {
				next[rel] = nil
			}
		}
		for rel, n := range next {
			o := old[rel]
			if o != nil && n != nil && o.mode == n.mode && bytes.Equal(o.data, n.data) {
				continue
			}
			changes = append(changes, change{dir, rel, o, n})
		}
	}
	return changes, nil
}

func (c change) write(from, to *panelFile) error {
	root, err := os.OpenRoot(c.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	st, err := root.Lstat(c.rel)
	if from == nil {
		if !os.IsNotExist(err) {
			return fmt.Errorf("%w: %s", ErrConflict, c.rel)
		}
	} else {
		if err != nil || !st.Mode().IsRegular() {
			return fmt.Errorf("%w: %s", ErrConflict, c.rel)
		}
		cur, err := root.ReadFile(c.rel)
		if err != nil {
			return err
		}
		if !bytes.Equal(cur, from.data) {
			return fmt.Errorf("%w: %s", ErrConflict, c.rel)
		}
	}
	if to == nil {
		return root.Remove(c.rel)
	}
	if err := root.MkdirAll(filepath.Dir(c.rel), 0755); err != nil {
		return err
	}
	tmp := c.rel + ".gerdr-update"
	f, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, to.mode)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = f.Write(to.data)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return root.Rename(tmp, c.rel)
}

func applyChanges(changes []change, commit func() error) error {
	applied := 0
	var err error
	for _, c := range changes {
		if err = c.write(c.before, c.after); err != nil {
			break
		}
		applied++
	}
	if err == nil {
		err = commit()
	}
	if err != nil {
		for i := applied - 1; i >= 0; i-- {
			c := changes[i]
			err = errors.Join(err, c.write(c.after, c.before))
		}
	}
	return err
}
