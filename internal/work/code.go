package work

import (
	"errors"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Code is a panel of every project, like the ones the person adds: a key ("<project>/.", CodeName), a directory, a
// mounted UI, a place on the rail, a screen.tsx for what the person adds to its screen. The person (2026-12-16): "我想让
// code 真的成为一个面板" — before, Code was a mode of its own and every screen feature (the regions, ⌥ editing, a panel
// on its screen) needed a second way for it.
//
// Its page is Gerdr's own Code (core CodeView, whose list and panes are Code's: layout.json, not a layout of the
// panel's), from builtin/code over the blank panel's files, kept current by install like any bundled file until the
// person edits it. Its directory is made on demand like a project's own Work, in the panels directory under a name no
// panel can have (validProject refuses '.'), so listing panels never finds it. It can't be removed or renamed
// (errCodeFixed): everything in Gerdr can count on it being there.

// codeDir is Code's directory in a project's panels directory.
const codeDir = ".code"

func errCodeFixed() error {
	return errors.New(i18n.S("Code 不能删除或改名，可以移动位置、换图标", "Code can't be removed or renamed; it can be moved or given another icon"))
}
