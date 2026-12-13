package agentwire

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/repomem"
)

// projectIndexMax caps the memory index put into the prompt, like Claude Code's own MEMORY.md (it loads the first
// ~200 lines): the index is one line per entry, and a runaway one shouldn't eat the context of every session.
const projectIndexMax = 25 << 10

// ProjectPrompt is the text appended to a session's system prompt about its Gerdr project's memory
// (<GERDR_DIR>/projects/<id>/memory, ext.ProjectMemoryDir): where it is, what belongs in it, and its index as it
// is now. "" without a project (or em nil: the stand-alone adapters). The index goes in whole and the entries are
// read on demand, the way Claude Code's auto memory and native's memory work. Read when the agent starts (claude:
// the process, codex: the thread, native: every model call), so an entry another session adds shows up in the
// next one; an index change doesn't restart a running session (it would cost a cold prompt cache for little).
func ProjectPrompt(em *ext.Manager) func(sessionID, cwd string, meta map[string]any) string {
	return func(_, _ string, meta map[string]any) string {
		if em == nil {
			return ""
		}
		p, _ := acpx.GetMeta(meta, ProjectKey)
		project, _ := p.(string)
		dir, err := em.ProjectMemoryDir(project)
		if err != nil {
			return ""
		}
		return projectMemoryText(project, dir)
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
	project := ProjectPrompt(em)
	return func(id, cwd string, meta map[string]any) string {
		parts := []string{}
		if p := strings.TrimSpace(project(id, cwd, meta)); p != "" {
			parts = append(parts, p)
		}
		if p, _ := acpx.GetMeta(meta, PanelKey); p != nil {
			if key, _ := p.(string); key != "" {
				if dir, name, ok := em.PanelMemory(key); ok {
					parts = append(parts, panelMemoryText(key, name, dir))
				}
			}
		}
		if b, _ := acpx.GetMeta(meta, BotKey); b != nil {
			if key, _ := b.(string); key != "" {
				if dir, name, ok := em.BotMemory(key); ok {
					parts = append(parts, botMemoryText(key, name, dir))
				}
			}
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
				dir, _ := em.PluginData(scope, p.Name)
				parts = append(parts, fmt.Sprintf("# Agent Plugin %s\n%s\nSkills: %s. Use relevant skills for this work. Personal preferences for this plugin in this Gerdr project live in %s. Read before editing. Keep only reusable preferences specific to this plugin, never secrets, task details or copies of other plugins' memories.\n%s", p.Name, p.Description, strings.Join(p.Skills, ", "), filepath.Join(dir, "MEMORY.md"), memoryIndex(dir)))
			}
		}
		if em != nil && cwd != "" {
			parts = append(parts, repoMemoryText(em.Root(), cwd))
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

// panelMemoryText is a panel's own memory (work.Runner.PanelMemory), for every conversation the panel started and
// the helpers they started: how this panel's work is done, which another panel in the same project may do otherwise
// (the person, 2026-12-12: two boards in one project each have their own way of working, so this can't be the
// project's memory). The middle of the three layers by whose conversations: project → panel → bot.
func panelMemoryText(key, name, dir string) string {
	return fmt.Sprintf(`# Panel memory (panel %q)

This conversation works for the panel %q (%s), directly or as a helper of one of its conversations. The panel has its own memory, shared by all the conversations it starts and their helpers, kept in %s:
- Same format as the project memory: one fact per .md file with frontmatter (name, description, type), MEMORY.md the index, one line per file: "- [Title](file.md) — hook". Update the index whenever you add, rename or delete a file. Its current content is below; read an entry's file when its line looks relevant, and follow what it says like the person's rules.
- Save here what holds for the work done through this panel, whatever the repository: how the person wants it done here. What holds for the whole project goes in the project memory; what holds for one bot of the panel, in that bot's; what holds for one repository, in the repository memory (gerdr memory add). Another panel of the same project may work differently, so don't put this panel's ways in the project memory.
- Before saving, check for an entry that already covers it and update that one instead. Delete entries that turn out to be wrong. The person also edits these files in Gerdr, so read a file again before changing it.

Current MEMORY.md:
%s`, name, name, key, dir, memoryIndex(dir))
}

// botMemoryText is a bot's own memory (work.Runner.BotMemory), for every conversation of the bot whatever agent runs
// it: what the bot learned about doing its one kind of work, which the project's memory shouldn't hold.
func botMemoryText(key, name, dir string) string {
	return fmt.Sprintf(`# Bot memory (bot %q)

This conversation is one of the bot %q (%s), a fixed entry for one kind of work. The bot has its own memory, shared by all its conversations, kept in %s:
- Same format as the project memory: one fact per .md file with frontmatter (name, description, type), MEMORY.md the index, one line per file: "- [Title](file.md) — hook". Update the index whenever you add, rename or delete a file. Its current content is below; read an entry's file when its line looks relevant.
- Save here what holds for this bot's work in later conversations: how the person wants it done, their corrections, what worked. What holds for the whole project goes in the project memory instead.
- Before saving, check for an entry that already covers it and update that one instead. Delete entries that turn out to be wrong. The person also edits these files in Gerdr, so read a file again before changing it.

Current MEMORY.md:
%s`, name, name, key, dir, memoryIndex(dir))
}

func projectMemoryText(project, dir string) string {
	index := memoryIndex(dir)
	return fmt.Sprintf(`# Project memory (Gerdr project %q)

This conversation belongs to the Gerdr project %q, which can span several repositories. The project has a memory shared by all its conversations, whatever agent runs them, kept in %s:
- One fact per .md file, with frontmatter (name: short-kebab-slug, description: one line used to judge relevance, type: user | feedback | project | reference) and the fact as the body; for feedback / project, add **Why:** and **How to apply:** lines.
- MEMORY.md is the index, one line per file: "- [Title](file.md) — hook". Update it whenever you add, rename or delete a file. Its current content is below; read an entry's file when its line looks relevant.
- Save here what holds across the project's repositories and conversations: how the team works, where things are, decisions and why, the person's preferences for this project. Facts about a single repository belong in that repository (its CLAUDE.md / AGENTS.md) or your own memory; don't duplicate them here. Don't save what the code or git history already records.
- Before saving, check for an entry that already covers it and update that one instead. Delete entries that turn out to be wrong. The person also edits these files in Gerdr, so read a file again before changing it.

Current MEMORY.md:
%s`, project, project, dir, index)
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
	return fmt.Sprintf(`# Repository memory

The person's notes about the repository this conversation works in (%s): what earlier conversations learned from them that isn't in the repository, such as whether it ships through an MR or straight to the branch, who merges, who approves a release, a pitfall they told you about. Follow them like their rules. Kept by Gerdr in %s, shared by every agent and Gerdr project working in this repository:
%s

- Add a note only for what the person said or confirmed about this repository, never your own guess: `+"`gerdr memory add \"<the fact in one sentence>\"`"+` (`+"`--repo <path>`"+` for another repository). To correct or remove one, edit the file (read it again first: the person edits it in Gerdr too). What holds for all repositories goes in the project memory instead; what the code or git history records goes nowhere.
- Before working in another repository, or handing work there to another session, read that repository's notes (and pass on what matters). Other repositories with notes:
%s`, repo, own.Path, text, idx)
}
