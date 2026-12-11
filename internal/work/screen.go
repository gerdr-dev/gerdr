package work

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// What the person arranges on a screen with ⌥ held is written into the panel's screen.tsx (ScreenFile) by Gerdr
// itself when it is plain: a piece taken out, moved, added from the tray, a block turned into an entry or back. The UI
// works the change out on the file's text (ui/src/lib/screenEdit.ts) and writes it back here; only a step it can't
// place in the code goes to the panel's agent. The person, 2026-12-11: those steps don't need an AI ("互相转换是不是
// 用不着 ai 能力，我们可以直接改代码完成？"), and an agent turn per drag was seconds of waiting for a line moved.

// ErrScreenChanged: the screen.tsx isn't what the writer read, someone (the panel's agent, the person in an editor)
// changed it in between. Written anyway, their change would be lost without anyone knowing.
var ErrScreenChanged = errors.New("screen.tsx changed since it was read")

var screenMu sync.Mutex

// Screen returns panel key's screen.tsx, and whether it exists ("" and false when it doesn't yet).
func (r *Runner) Screen(key string) (string, bool, error) {
	dir, err := r.screenDir(key)
	if err != nil {
		return "", false, err
	}
	b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(ScreenFile)))
	if errors.Is(err, os.ErrNotExist) {
		return "", false, nil
	}
	return string(b), err == nil, err
}

// SetScreen writes text as panel key's screen.tsx if the file still holds prev (a file that doesn't exist holds "").
// Otherwise nothing is written: ErrScreenChanged, with what the file holds now.
func (r *Runner) SetScreen(key, text, prev string) (string, error) {
	dir, err := r.screenDir(key)
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, filepath.FromSlash(ScreenFile))
	screenMu.Lock()
	defer screenMu.Unlock()
	cur, err := os.ReadFile(p)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	if string(cur) != prev {
		return string(cur), ErrScreenChanged
	}
	if err := writeFileAtomic(p, []byte(text)); err != nil {
		return "", err
	}
	// A screen.tsx Gerdr writes first is the person's all the same: out of the panel's repository
	excludeScreen(dir)
	return text, nil
}

// screenDir: the panel's directory, which must exist (a key naming no panel mustn't make one).
func (r *Runner) screenDir(key string) (string, error) {
	dir, err := r.Dir(r.Canon(key))
	if err != nil {
		return "", err
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", errors.New("no such panel: " + key)
	}
	return dir, nil
}
