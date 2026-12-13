# Memory: which conversations get what

Gerdr keeps the person's memory in a few places, each scoped by what decides whether it applies. The person settled
the shape on 2026-12-12, after bots got memory of their own and the Superagent's "rules for everything" turned out to
belong to neither the project nor the secretary.

| Memory | Kept in | Given to | In the prompt |
|---|---|---|---|
| Project | `<GERDR_DIR>/projects/<id>/memory/` | every conversation of the project, Code's included | the index |
| Panel | the panel's `user/panel-memory/` | the conversations a panel starts and the helpers they start | the index |
| Repository | `<GERDR_DIR>/repo-memory/` (internal/repomem) | every conversation working in that repository, any project | whole |

The first two nest by whose conversation it is: project → panel. Bots had a layer of their own below the panel's
(2026-12-12); none was ever written, and the person dropped it on 2026-12-14 to make memory simpler: a bot's
conversations get its project's and its panel's, and how it does its kind of work is its prompt or skills.
They share one format, Claude Code's auto memory: one fact per `.md` with frontmatter (name, description, type),
`MEMORY.md` the index, one line per file; the index goes in, entries are read on demand. The repository's is another
axis: it applies by where the work happens, not by who started it, so it crosses projects and panels.

What the agents' own memories (Claude Code's per directory, Codex's, Gerdr Agent's) hold is theirs; Settings → Memory
lists them beside these.

## Why a panel layer

Two panels in one project (two Superagent boards, `superagent` and `fusion`) each have their own way of working:
their own process, how they deliver. In the project's memory one board's ways would leak into the other's agents
(the person: "记忆串了…调不到 a 面板，调不到 b 面板的方法"). Kept as the secretary's alone they would
miss the workers, who follow them too. So the panel has its own, named for its scope.

A panel's conversation is the one with its `panel` tag, or a helper whose report-to chain leads to one (hub.panelOf,
up to four hops, as server.panelOf for triggers). The hub puts it in `_meta` (`agentwire.PanelKey`).

## Where things are

- Prompt: `agentwire.SessionPrompt` — project, panel, repository, artifacts, system file, in that order.
- Resolvers: `ext.Manager.SetPanelMemory` (main: `work.Runner.PanelMemory`); `ProjectMemoryDir`.
- Settings → Memory and the project dialog's Memory tab: `memstore` (`Roots.Panels`, filled by the server from the
  panels; `Allowed` keeps writes inside those folders), `/api/memory?panel=`.
- CLI: `gerdr panel memory`, `gerdr memory` (repository).
- Panels write these folders as files; they never inject memory themselves (the lesson of internal/repomem).
- Not `user/memory/`: a panel may keep its own files there (the Superagent's mid-term memory, `_mid.md`), which aren't
  entries.

Mid-term memory (who is waiting on what right now) is not a layer: it changes by the hour and is looked up when
needed, so it stays the Superagent's (`memory.mid`).
