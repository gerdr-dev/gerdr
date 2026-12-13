package native

import (
	"path/filepath"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Long-term memory is the host's, not this agent's: Gerdr keeps the person's memory in three layers (global, the
// project's, the repository's; internal/memlayer) shared with every other agent, and puts them and how to add to them
// into the prompt (Options.AppendPrompt). This agent only knows which files those are (Options.MemoryFile): writing
// or deleting one needs no approval — with a click for every fact nobody would let it remember — and its tool call
// is titled as remembering. It had memory folders of its own until 2026-12-14, when the person chose one memory for
// all agents over each keeping its own.

const memoryIndex = "MEMORY.md"

// memoryDirs: which files are the person's memory (Options.MemoryFile); zero = none.
type memoryDirs struct {
	of func(path string) (scope string, ok bool)
}

// inMemory: p is a .md file of the person's memory.
func (m memoryDirs) inMemory(p string) bool {
	if m.of == nil || !strings.EqualFold(filepath.Ext(p), ".md") {
		return false
	}
	_, ok := m.of(filepath.Clean(p))
	return ok
}

// memoryTitle: the title of a tool call writing a memory file (instead of a long path).
func memoryTitle(m memoryDirs, p string) string {
	scope := ""
	if m.of != nil {
		scope, _ = m.of(filepath.Clean(p))
	}
	switch scope {
	case "global":
		scope = i18n.S("全局", "global")
	case "repo":
		scope = i18n.S("仓库", "repository")
	default:
		scope = i18n.S("项目", "project")
	}
	if filepath.Base(p) == memoryIndex {
		return i18n.S("更新"+scope+"记忆索引", "Update "+scope+" memory index")
	}
	name := strings.TrimSuffix(filepath.Base(p), filepath.Ext(p))
	return i18n.S("记住（"+scope+"）：", "Remember ("+scope+"): ") + name
}
