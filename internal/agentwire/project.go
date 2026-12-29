package agentwire

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/memlayer"
	"github.com/gerdr-dev/gerdr/internal/repomem"
)

// projectIndexMax caps the memory index put into the prompt, like Claude Code's own MEMORY.md (it loads the first
// ~200 lines): the index is one line per entry, and a runaway one shouldn't eat the context of every session.
const projectIndexMax = 25 << 10

// MemoryPrompt is the person's memory for a session (internal/memlayer, docs/dev/MEMORY.md): the global layer's
// index, its Gerdr project's index and the notes of the repository it works in, with how to add to each. "" with em
// nil (the stand-alone adapters). Indexes go in and entries are read on demand, the way Claude Code's auto memory
// works; a repository's notes go in whole (they are rules to follow). Read when the agent starts (claude: the
// process, codex: the thread, native: every model call), so an entry another session adds shows up in the next one.
func MemoryPrompt(em *ext.Manager) func(sessionID, cwd string, meta map[string]any) string {
	return func(_, cwd string, meta map[string]any) string {
		if em == nil {
			return edition.Prompt()
		}
		p, _ := acpx.GetMeta(meta, ProjectKey)
		project, _ := p.(string)
		pdir, err := em.ProjectMemoryDir(project)
		if err != nil {
			pdir = ""
		}
		text := memoryText(em.Root(), project, pdir, cwd)
		if p := edition.Prompt(); p != "" { // first: the text after it says Gerdr
			text = strings.TrimSpace(p + "\n\n" + text)
		}
		return text
	}
}

// SystemFileKey is the _meta key of a session's system file (hub Record.SystemFile).
const SystemFileKey = "systemFile"

// systemFileMax caps what a system file puts into every prompt.
const systemFileMax = 200 << 10

// artifactsText tells the agent where things go that the person needs but the repository shouldn't hold
// (docs/dev/ARTIFACTS.md). The "only when" and "commit as usual" halves matter as much as the path: most coding work
// has no artifacts, and a doc that belongs with the code must not end up here instead of in the commit. It is also
// where a task's inputs are gathered (PRD, designs, demos): the person asked to find them next to the MR, not
// scattered across the conversation.
func artifactsText(dir string) string {
	return fmt.Sprintf(`# Task folder

This task's folder (the person sees it as 任务文件夹 / "task folder"; the command is `+"`gerdr artifacts`"+`). What this conversation produces that should NOT be committed but the person needs to see or keep (generated images or videos, screenshots, reports, drafts, exported data, copy to publish) goes in %s, in a subfolder per piece of work (e.g. "homepage images/"). Create it only when there is such output; most coding work has none. Code, and docs that belong with the code, go in the repository and are committed as usual, never here. The person browses this folder in Gerdr and may edit its Markdown there, so read a file again before changing it. Scratch files go in its 草稿/ (drafts/) subfolder.
Record what the person will look for later but that isn't a file here: a PR / MR you opened (`+"`gerdr artifacts link <url> --label PR`"+`), something you created outside the repository (`+"`gerdr artifacts path <path> --label …`"+`), a short result such as a test account (`+"`gerdr artifacts text \"…\" --label …`"+`); record the main file among many with `+"`gerdr artifacts file <file>`"+`.
The folder also gathers what the work is based on, so the person finds it all in one place: the requirements (PRD), designs, demos, specs and related docs, whether they came in the task, from the person, or turned up along the way. Record each one you meet, from start to finish, not just at the beginning: a link as `+"`gerdr artifacts link <url> --label PRD`"+` (or 设计稿, demo, 接口文档…), a pasted image or a local file copied into a subfolder (e.g. "设计图/"). Keep it tidy, so the person sees only what holds now: a newer version replaces the old record (`+"`--supersedes <id>`"+`), outdated or wrong records are deleted (`+"`gerdr artifacts rm <id>`"+`), a label is fixed with `+"`gerdr artifacts edit`"+`; files are sorted and stale ones removed with ordinary commands.`, dir)
}

// SessionPrompt is everything gerdr appends to a session's system prompt: the project's memory, then the text of the
// session's system file if it has one (a panel's instructions for the agent it runs: kept out of the chat, and
// changed by rewriting the file — the next process / thread / call reads the new text).
func SessionPrompt(em *ext.Manager) func(sessionID, cwd string, meta map[string]any) string {
	memory := MemoryPrompt(em)
	return func(id, cwd string, meta map[string]any) string {
		parts := []string{}
		if p := strings.TrimSpace(memory(id, cwd, meta)); p != "" {
			parts = append(parts, p)
		}
		if ids, _ := acpx.GetMeta(meta, ext.PluginTag); em != nil && ids != nil {
			value, _ := ids.(string)
			key, _ := acpx.GetMeta(meta, ProjectKey)
			scope, _ := key.(string)
			if scope == "" {
				scope = "default"
			}
			plugins, err := em.SelectedPlugins(scope, value)
			if err != nil {
				parts = append(parts, "Agent Plugins unavailable: "+err.Error())
			}
			for _, p := range plugins {
				parts = append(parts, fmt.Sprintf("# Agent Plugin %s\n%s\nSkills: %s. Use relevant skills for this work.", p.Name, p.Description, strings.Join(p.Skills, ", ")))
			}
		}
		if d := acpx.ArtifactsDir(meta); d != "" {
			parts = append(parts, artifactsText(d))
		}
		if t := systemFileText(meta); t != "" {
			parts = append(parts, t)
		}
		return strings.Join(parts, "\n\n")
	}
}

func systemFileText(meta map[string]any) string {
	v, _ := acpx.GetMeta(meta, SystemFileKey)
	path, _ := v.(string)
	if path == "" {
		return ""
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	t := strings.TrimSpace(string(b))
	if len(t) > systemFileMax {
		t = t[:systemFileMax] + "\n… (truncated)"
	}
	return t
}

// memoryIndex is a memory folder's MEMORY.md as it goes into the prompt.
func memoryIndex(dir string) string {
	idx, _ := os.ReadFile(filepath.Join(dir, "MEMORY.md"))
	index := strings.TrimSpace(string(idx))
	if len(index) > projectIndexMax {
		index = index[:projectIndexMax] + "\n… (index truncated; read MEMORY.md for the rest, and shorten it)"
	}
	if index == "" {
		index = "(empty)"
	}
	return index
}

// memoryText is the "# Memory" section: the three layers (memlayer) as this session gets them. One section, one way
// to add (gerdr memory add --scope), so an agent never has to work out which of several things called "project
// memory" is meant (2026-12-14: an agent asked to "remember this for the project" could land in any of four places).
func memoryText(root, project, projectDir, cwd string) string {
	var b strings.Builder
	global := memlayer.GlobalDir(root)
	fmt.Fprintf(&b, `# Memory

Gerdr keeps the person's memory in three layers, shared by every agent (Claude Code, Codex, Gerdr Agent) and every conversation: the global one, the Gerdr project's and the repository's. Your agent's own memory (Claude Code's auto memory and the like) is off in Gerdr; don't write to it.
- Save right away, without asking, when the person corrects you or tells you how they want things done, confirms a non-obvious approach, or tells you a durable fact you would otherwise have to ask again. Never save what the repository records (code, git history, CLAUDE.md / AGENTS.md), secrets, or what only this conversation needs. What the person asks you to remember goes in memory, even about how a panel works; a panel's skills (its 流程 page) are the person's to edit, not yours.
- Put a fact in the narrowest layer it holds for: about the person and everywhere → global; across this project's repositories → project; one repository → repository. Add with `+"`gerdr memory add --scope global|project|repo [--project <id>] [--repo <path>] \"<the fact in one sentence>\"`"+`.
- Before adding, check the index below for an entry on the same subject; to correct or delete one, edit its file and its index line (read the file again first: the person edits these in Gerdr too). Memories were true when written: check that a file, function or flag one names still exists before relying on it.
- Global and project entries: one fact per .md with frontmatter (name, description), MEMORY.md the index, one line per file ("- [Title](file.md) — hook"); read an entry when its line looks relevant.

## Global (every conversation): %s
%s
`, global, memoryIndex(global))
	if projectDir != "" {
		name := project
		if name == "" {
			name = "default"
		}
		fmt.Fprintf(&b, "\n## Project %q (its conversations, any repository; add with --scope project --project %s): %s\n%s\n", name, name, projectDir, memoryIndex(projectDir))
	}
	if cwd != "" {
		b.WriteString("\n" + repoMemoryText(root, cwd))
		if l := legacyText(root, cwd); l != "" {
			b.WriteString("\n\n" + l)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

var legacySlug = regexp.MustCompile(`[^A-Za-z0-9]`)

// legacyDirs are the agents' own memory folders for the repository a session works in, from before the three layers:
// Claude Code's auto memory (~/.claude/projects/<the path, every other character a dash>/memory) and Gerdr Agent's
// (<GERDR_DIR>/native/memory/projects/<slug>). Switching them off mustn't lose what a person's agents learned, and
// nobody else has a tool to sort hundreds of entries, so their indexes stay in the prompt, read-only, until they are
// moved (a folder renamed *.migrated is gone from here).
func legacyDirs(root, cwd string) []string {
	home, _ := os.UserHomeDir()
	var out []string
	seen := map[string]bool{}
	for _, p := range []string{repomem.Root(cwd), filepath.Clean(cwd)} {
		cands := []string{filepath.Join(root, "native", "memory", "projects", strings.Trim(regexp.MustCompile(`-+`).ReplaceAllString(legacySlug.ReplaceAllString(p, "-"), "-"), "-"))}
		if home != "" {
			cands = append(cands, filepath.Join(home, ".claude", "projects", legacySlug.ReplaceAllString(p, "-"), "memory"))
		}
		for _, d := range cands {
			if !seen[d] {
				seen[d] = true
				if b, err := os.ReadFile(filepath.Join(d, "MEMORY.md")); err == nil && strings.TrimSpace(string(b)) != "" {
					out = append(out, d)
				}
			}
		}
	}
	return out
}

// legacyText is the "older notes" part of the Memory section ("" when there are none).
func legacyText(root, cwd string) string {
	dirs := legacyDirs(root, cwd)
	if len(dirs) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("## Older notes about this repository (read-only)\nFrom the agents' own memories, kept before Gerdr's layers and no longer written. Read an entry when its line looks relevant, and check it still holds. When the person confirms one or it clearly still holds, add it to the right layer above with gerdr memory add; never add to these folders.\n")
	for _, d := range dirs {
		fmt.Fprintf(&b, "\n%s:\n%s\n", d, memoryIndex(d))
	}
	return strings.TrimRight(b.String(), "\n")
}

// repoMemoryMax caps one repository's notes in the prompt; repoIndexMax how many other repositories are listed.
const (
	repoMemoryMax = 16 << 10
	repoIndexMax  = 40
)

// repoMemoryText is the person's notes about the repository the session works in (internal/repomem), in whole: they
// are rules to follow (ships without an MR, who approves a release), and an agent that has to remember to look won't,
// every time. The other repositories with notes are listed by file, read when the work goes there — a worker in one
// repository touching another, or opening a helper session there (which then gets that one's notes itself).
func repoMemoryText(root, cwd string) string {
	repo := repomem.Root(cwd)
	own := repomem.Read(root, repo)
	text := own.Text
	if len(text) > repoMemoryMax {
		text = text[:repoMemoryMax] + "\n… (truncated; read the file for the rest, and tidy it)"
	}
	if text == "" {
		text = "(none yet)"
	}
	var others []string
	for _, n := range repomem.List(root) {
		if n.Repo == repo {
			continue
		}
		if len(others) == repoIndexMax {
			others = append(others, "- … (more in "+repomem.Dir(root)+")")
			break
		}
		others = append(others, fmt.Sprintf("- %s: %s", n.Repo, n.Path))
	}
	idx := "(none)"
	if len(others) > 0 {
		idx = strings.Join(others, "\n")
	}
	return fmt.Sprintf(`## Repository %s (every conversation working in it, any project; add with --scope repo): %s
One rule per "- " line, in whole below; follow them like the person's rules. Only what the person said or confirmed, never your own guess.
%s

Before working in another repository, or handing work there to another session, read that repository's notes (and pass on what matters). Other repositories with notes:
%s`, repo, own.Path, text, idx)
}
