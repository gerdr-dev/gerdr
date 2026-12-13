# Memory: three layers, one rule

The person's memory is kept by Gerdr, shared by every agent (Claude Code, Codex, Gerdr Agent) and every conversation,
in three layers chosen by **where a fact holds**, never by who wrote it or which agent runs (`internal/memlayer`):

| Layer | Kept in | Given to | In the prompt |
|---|---|---|---|
| Global | `<GERDR_DIR>/memory/` | every conversation | the index |
| Project | `<GERDR_DIR>/projects/<id>/memory/` | the project's conversations, any repository | the index |
| Repository | `<GERDR_DIR>/repo-memory/<name>-<hash>.md` (`internal/repomem`) | every conversation working in that repository (or a worktree of it), any project | whole |

Global and project use Claude Code's auto-memory format without its types (the person: a memory is a memory): one fact
per `.md` with frontmatter (name, description),
`MEMORY.md` the index, one line per file; the index goes in, entries are read on demand. A repository's notes are
one-sentence rules as `- ` lines and go in whole: they must be followed, and an agent that has to remember to look
won't, every time.

One way to add, for agents and people alike: `gerdr memory add --scope global|project|repo [--project <id>]
[--repo <path>] "<fact>"` (repo by default, as before). Settings → Memory shows the three layers.

## Why (2026-12-14)

Memory had grown to seven places: project, panel, bot, repository, the Superagent's mid-term notes, each agent's own
memory per directory, and each Agent Plugin's per project. Asked "remember this for the project", an agent could land
in any of four places called "project"; Claude Code's auto memory held hundreds of entries no other agent could see;
the bot layer was never written to; two boards of one project held identical panel memories. The person chose one
rule — the layer is where the fact holds — and these went:

- **Bot memory** (`user/bots/<id>/memory`): never used. A bot's conversations count as its panel's (`hub.panelOf`
  reads the bot tag), and how a bot works is its prompt and skills.
- **Panel memory** (`user/panel-memory`): see "Upgrading" below. How a panel works is its skills; facts go in the
  project's layer.
- **Agent Plugin memory** (`plugin-data/<id>/MEMORY.md`): none existed; a plugin's way of working is its skills.
- **The agents' own memories** are off inside Gerdr: Claude Code by `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, Codex by
  `-c memories.generate_memories=false -c memories.use_memories=false` (`agentwire.ClaudeNoMemoryEnv` /
  `CodexNoMemoryArgs`), Gerdr Agent by having none: it is told which files are the person's memory
  (`native.Options.MemoryFile` = `memstore.LayerOf`) so writing them needs no approval.

The Superagent's mid-term memory (who is waiting on what right now) is not a layer: it changes by the hour and is
looked up when needed (`memory.mid`).

## Upgrading without losing anything

Other people run Gerdr and the Superagent board, and update them at different times, so nothing may depend on both
being new:

- Gerdr Agent's global memory (`native/memory/global`, the same format) is moved into the global layer at start-up,
  once, then renamed `*.migrated` (`memlayer.Import`).
- The agents' own per-directory memories are left where they are; the Memory section lists their indexes for the
  repository a session works in as "older notes (read-only)" (`agentwire.legacyText`), so what they learned still
  reaches the agent until someone moves the entries that hold into the layers. A folder renamed `*.migrated` drops
  out.
- Repository and project memories did not change.

## Where things are

- Prompt: `agentwire.SessionPrompt` → `MemoryPrompt` / `memoryText` (one "# Memory" section: how to save, global,
  project, repository, older notes), then plugins, artifacts, the system file.
- CLI: `gerdr memory` (`cmd/gerdr/memorycmd.go`). Panels: `ctx.repoMemory` for repositories.
- Settings → Memory and the project dialog's Memory tab: `memstore` (`ListAll`, `Allowed` keeps writes inside the
  three layers), `/api/memory`.
- Panels write these files or call the CLI; they never inject memory themselves (the lesson of internal/repomem).
