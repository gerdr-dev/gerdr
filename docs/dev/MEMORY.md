# Memory: which conversations get what

Gerdr keeps the person's memory in a few places, each scoped by what decides whether it applies. The person settled
the shape on 2026-12-12, after bots got memory of their own and the Superagent's "rules for everything" turned out to
belong to neither the project nor the secretary.

| Memory | Kept in | Given to | In the prompt |
|---|---|---|---|
| Project | `<GERDR_DIR>/projects/<id>/memory/` | every conversation of the project, Code's included | the index |
| Panel | the panel's `user/panel-memory/` | the conversations a panel starts and the helpers they start | the index |
| Bot | the bot's panel's `user/bots/<id>/memory/` | the bot's conversations (tag `bot`) | the index |
| Repository | `<GERDR_DIR>/repo-memory/` (internal/repomem) | every conversation working in that repository, any project | whole |

The first three nest by whose conversation it is: project → panel → bot, like skills and MCP (global → project → bot).
They share one format, Claude Code's auto memory: one fact per `.md` with frontmatter (name, description, type),
`MEMORY.md` the index, one line per file; the index goes in, entries are read on demand. The repository's is another
axis: it applies by where the work happens, not by who started it, so it crosses projects and panels.

What the agents' own memories (Claude Code's per directory, Codex's, Gerdr Agent's) hold is theirs; Settings → Memory
lists them beside these.

## Why a panel layer

Two panels in one project (two Superagent boards, `superagent` and `fusion`) each have their own way of working:
their own process, how they deliver. In the project's memory one board's ways would leak into the other's agents
(the person: "记忆串了…调不到 a 面板，调不到 b 面板的方法"). In a bot's memory (the secretary's) they would look like the
secretary's alone while every worker follows them. So the panel has its own, named for its scope.

A panel's conversation is the one with its `panel` tag, or a helper whose report-to chain leads to one (hub.panelOf,
up to four hops, as server.panelOf for triggers). The hub puts it in `_meta` (`agentwire.PanelKey`).

## Where things are

- Prompt: `agentwire.SessionPrompt` — project, panel, bot, repository, artifacts, system file, in that order.
- Resolvers: `ext.Manager.SetLayerMemory` (main: `work.Runner.PanelMemory` / `BotMemory`); `ProjectMemoryDir`.
- Settings → Memory and the bot / project dialogs' Memory tab: `memstore` (`Roots.Panels` / `Bots`, filled by the server
  from the panels and intakes; `Allowed` keeps writes inside those folders), `/api/memory?panel=&bot=`.
- CLI: `gerdr panel memory`, `gerdr bot memory`, `gerdr memory` (repository).
- A bot whose panel keeps its memory itself has `"ownMemory": true` in its intake and gets no bot memory.
- Panels write these folders as files; they never inject memory themselves (the lesson of internal/repomem).
- Not `user/memory/`: a panel may keep its own files there (the Superagent's mid-term memory, `_mid.md`), which aren't
  entries.

Mid-term memory (who is waiting on what right now) is not a layer: it changes by the hour and is looked up when
needed, so it stays the Superagent's (`memory.mid`).
