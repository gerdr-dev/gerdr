# Memory: three layers, one rule

The person's memory is kept by Gerdr, shared by every agent (Claude Code, Codex, Gerdr Agent) and every conversation,
in three layers chosen by **where a fact holds**, never by who wrote it, which panel started the conversation or which
agent runs it (`internal/memlayer`):

| Layer | Kept in | Given to | In the prompt |
|---|---|---|---|
| Global | `<GERDR_DIR>/memory/` | every conversation | the index |
| Project | `<GERDR_DIR>/projects/<id>/memory/` | the project's conversations, any repository, any panel | the index |
| Repository | `<GERDR_DIR>/repo-memory/<name>-<hash>.md` (`internal/repomem`) | every conversation working in that repository (or a worktree of it), any project | whole |

- Global and project: one fact per `.md` with frontmatter (name, description), `MEMORY.md` the index, one line per
  file; the index goes in, entries are read on demand (Claude Code's auto-memory format). **No types**: Claude Code's
  user / feedback / project / reference showed as 偏好 / 纠正 / 项目 / 资料 and meant nothing to the person ("都是记忆就行了").
  A type in an older entry is left alone and not shown.
- Repository: one-sentence rules as `- ` lines, put in whole: they must be followed, and an agent that has to remember
  to look won't, every time.
- One way to add, for agents and people: `gerdr memory add --scope global|project|repo [--project <id>] [--repo
  <path>] "<fact>"`. Panels: `ctx.projectMemory`, `ctx.repoMemory`.
- Settings → Memory shows the three layers (全部 / 全局 / 项目 / 仓库). Its ask-the-AI prompt is just 「记住：…」, naming
  the layer that is open (「在项目「my」的记忆里记住：…」); changing an entry is also just 记住, since agents update an
  entry on the same subject instead of adding one.
- The prompt has one "# Memory" section (`agentwire.MemoryPrompt` / `memoryText`): how to save, then global, project,
  repository, and older notes (below).

## Memory vs a panel's process (流程)

Two things, kept apart on purpose (the person, 2026-12-14):

- **Memory** is what the person asked an agent to remember. "记住…" always goes to memory, even when it is about how a
  panel works; the agent picks the layer by where it holds.
- **A panel's process** is its skills (the Superagent's 流程 page): the panel's defaults, installed with it and
  updated with it.

Installed things and the person's own are kept apart, and layered rather than replaced (the person, 2026-12-14): an
agent reads the panel's skill and the person's memory together, and where they disagree, memory wins (the Memory
section and the Superagent's memory.md say so). So a lasting "from now on…" goes to memory, and neither skills nor
prompts suggest editing a panel's skills (base AGENTS.md, the Superagent's secretary.md).

Editing a skill stays possible, the person's choice: saving a file on the 流程 page keeps a whole copy in the panel's
`user/skills/`, which replaces the panel's file of that path (`work.SkillsRoot`). Such a copy freezes the panel's text
at the day it was made, so later updates don't reach that file for that person (lb's human.md / mr.md stayed in the
old Chinese after the panel moved to English); that is the price of the choice, and why nothing recommends it. Agents
don't write there unless asked.

## Questions the person asked, answered

- **"现在有几层、几个地方？"** Before 2026-12-14: seven — project, panel, bot, repository, the Superagent's mid-term notes,
  each agent's own memory per directory, each Agent Plugin's per project. Now three layers plus the Superagent's
  mid-term notes, which aren't a layer (below).
- **"让 agent 记一个项目记忆，它会记到哪？"** It used to be a guess: four things in the prompt were called "project" (the
  Gerdr project's memory, the agent's own per-directory memory, the panel's, a plugin's). Now there is one Memory
  section with three named layers and one command, and the project's heading names its id.
- **"目录记忆到底是 gerdr 的还是面板的？"** It was keyed by the conversation's working directory: for a worker, the
  repository; for the secretary, the panel's folder — a second, narrower copy of the repository or panel memory, seen
  only by one kind of agent. Agents' own memories are now off inside Gerdr.
- **"bot 记忆取消了，相关逻辑也删掉"** Done: the bot layer, `gerdr bot memory`, the intake's `ownMemory`. A bot's
  conversations count as its panel's (`hub.panelOf` reads the bot tag).
- **"没有面板独有的记忆了？"** Right. A fact goes to the layer it holds in; a panel's way of working is its 流程. What
  was in panels' memories moved to their projects' (they were facts like who is who on Slack, and two boards of one
  project held identical copies).
- **"只对我有效的记忆放哪？"** Global: it is about the person, so every conversation gets it (push only when told,
  don't switch directories to touch another repository, the worker decides trade-offs for its helpers).
- **"Superagent 里还能看到仓库记忆吗，是不是同一份？"** Yes, the same files (`ctx.repoMemory`). Its 记忆 page lists only
  the repositories that board works in (its settings' folders and its tasks' repositories): repository notes are
  shared by all projects, and listing every one made an lb board show the person's side projects.
- **"项目通用的记忆来自哪？"** It is the project's layer, the same files as Settings → Memory → that project.
- **"其他用户升级会丢记忆吗？"** No (next section).
- **"一个面板才有的功能（比如它的 MCP 工具）记进了仓库记忆，在 Code 里对话会错乱吗？"** Not broken, but half useful:
  repository and project memory reach every conversation there, Code's included, and one without that tool just can't
  follow that half. So a memory states the fact or preference without a panel's tool ("发布前要我确认", not "用
  ask_human 问我"); what only holds inside one panel belongs in that panel's 流程, which only its conversations read.

## What changed on 2026-12-14

- Added the global layer; one "# Memory" prompt section; `gerdr memory add --scope`; `ctx.projectMemory`.
- Removed: panel memory (`user/panel-memory`, `ctx.panelMemory`, `gerdr panel memory`), bot memory, Agent Plugin memory
  (`plugin-data/<id>/MEMORY.md`, none existed), entry types.
- The agents' own memories are off inside Gerdr: Claude Code by `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, Codex by
  `-c memories.generate_memories=false -c memories.use_memories=false` (`agentwire.ClaudeNoMemoryEnv` /
  `CodexNoMemoryArgs`), Gerdr Agent by having none: it is told which files are the person's memory
  (`native.Options.MemoryFile` = `memstore.LayerOf`) so writing them needs no approval.
- Settings → Memory: three layers instead of each agent's; a repository's notes edited whole; per-layer 记住 prompts.
- The Superagent board (its own repository): `remember` with repo "general" writes the project layer
  (`ctx.projectMemory`; the panel layer or its old `_general.md` on an older Gerdr); its 记忆 page lists only its
  repositories and calls the project's 「项目通用」.
- Mid-term memory (who is waiting on what right now) stays the Superagent's own and is not a layer: it changes by the
  hour and is looked up when needed (`memory.mid`), never put into prompts.

## Upgrading without losing anything

People update Gerdr and their panels at different times, so nothing may depend on both being new:

- At start-up Gerdr moves, once, Gerdr Agent's global memory (`native/memory/global`) into the global layer and each
  panel's `user/panel-memory` into its project's memory (`memlayer.Import`: same facts of two boards merged, an entry
  whose name is taken but content differs gets a new name), then renames the old folder `*.migrated`.
- The agents' own per-directory memories are left where they are; the Memory section lists their indexes for the
  repository a session works in as "older notes (read-only)" (`agentwire.legacyText`), so what they learned still
  reaches the agent until the entries that hold are moved into the layers. A folder renamed `*.migrated` drops out.
- A Superagent on an older Gerdr keeps working (it checks for `ctx.projectMemory`, then `ctx.panelMemory`).
- On the person's machine the old agents' memories (508 files) were sorted by hand on 2026-12-14: 146 kept into the
  layers, the rest (copies left by moved repositories, things the repository records, finished tasks) not, every old
  folder renamed `*.migrated`, nothing deleted.

## Where things are

- Prompt: `agentwire.SessionPrompt` → `MemoryPrompt` / `memoryText`, then plugins, artifacts, the system file.
- Layers: `internal/memlayer` (global / project entries, `Import`), `internal/repomem` (repositories).
- CLI: `gerdr memory` (`cmd/gerdr/memorycmd.go`). Panels: `ctx.projectMemory` / `ctx.repoMemory` (`work/host.go`).
- Settings → Memory and the project dialog's Memory tab: `memstore` (`ListAll`, `Allowed` keeps writes inside the
  three layers), `/api/memory`, `ui/src/components/MemorySettings.tsx`.
- Panels write these files or call the CLI / ctx; they never inject memory themselves (the lesson of internal/repomem).
