---
name: gerdr-setup
description: "Configure Gerdr from the CLI. Import a skill link as a plugin (`gerdr plugin import-skill URL`). Install, create or enable Agent Plugins (Agent 插件, `gerdr plugin`) for chat skills and MCP. Manage Add-ons (扩展, `gerdr addon`) for Gerdr UI, commands and services, including stores and settings. Also theme, default agent / mode / model, shortcuts, providers (`gerdr config`), standalone skills and MCP by layer (`gerdr skill / mcp`, `--project`, `--bot`), why an MCP fails (`gerdr mcp status`), agents and process restarts (`gerdr agent`), legacy bots (`gerdr bot`), projects (`gerdr project list / new / icon / pause / resume`), memory in three layers — global, project, repository (`gerdr memory add --scope`), panels (`gerdr panel` catalog, install from add-ons or git, create, compose, assistants, browsers, update, icon, order, badge, remove), layout, what is open beside you and moved project folders (`gerdr workspace / tab / pane`), phone access (`gerdr remote`). For UI code use gerdr-ui. Requires GERDR_ENV=1."
---

# Gerdr settings, agents, plugins, add-ons, panels and layout

Only inside Gerdr (the GUI you run in). Check first; if not, say so and stop:

```bash
test "${GERDR_ENV:-}" = 1
```

Commands print JSON; an error is one `{"error": "..."}` line on stderr and exit code 1. `--help` on any command has the
installed version's exact flags.

## Agent Plugins and Add-ons

Choose by what the user wants to change. If they share a package, check its manifest before installing.

- **Agent Plugin (Agent 插件)** — give selected conversations reusable skills and MCP servers, e.g. Three.js
  scene development across folders. Gerdr keeps personal memory per plugin and project. Look for an Agent
  Plugins v1 `plugin.json` at the package root. Use `gerdr plugin list` and `gerdr plugin install DIR`. For a single skill link use `gerdr plugin import-skill URL`.
- **Add-on (扩展)** — change Gerdr itself, e.g. show a quota meter, register a shortcut or run a background
  service. Look for `addon.json` or a Gerdr add-on store entry. Use `gerdr addon store` and `gerdr addon install ID`.

## Arranging the layout (workspaces / tabs / panes)

When the user asks you to tidy up Gerdr (sort tabs into workspaces, put two conversations side by side, rename things), use
`gerdr workspace|tab|pane …`. They're shaped like herdr's commands of the same names and output JSON. Only do what was asked:
the layout is the user's desk.

```bash
gerdr workspace list                     # workspace_id, label, number (sidebar order), tab_count
gerdr tab list [--workspace <ws>]        # tab_id, label, pane_count, split: row(a, b) = a left of b, col(a, b) = a above b
gerdr pane list [--workspace <ws>]       # pane_id, kind (agent / panel / browser / terminal / subagent / file / empty), session {id, title, status, cwd}; self: true is you
gerdr pane current                       # your own pane
gerdr pane layout [<pane>] [--tab <tab>] # the same pane details plus rect (fractions of this tab)
gerdr pane read [<pane>] [--lines 100]   # a terminal pane's recent output as plain text; no pane = the terminal in your tab
gerdr pane send [<pane>] <text>          # type into a terminal pane + Enter (asks for approval: it runs things)
```

When the user refers to a page beside you, use `gerdr pane layout`. Locate yourself by `self: true` and the other pane by
its rect. For `kind: panel`, use `panel.path` (current page), not `panel.home` (entry point). The title is optional.
List functions with `gerdr panel functions --project <panel.key>`. Inspect one with
`gerdr panel functions <file.export> --project <panel.key>` for its description, source signature and tool input schema
when available. Pass only the input JSON to `gerdr panel run`. Gerdr supplies the second argument, `ctx`.

A workspace is named by its id, number or label; a tab by its id or label; a pane by its id or by the conversation it shows
(session id, prefix, or title). When a label matches several things you get an error: use the id.

```bash
gerdr workspace create --label lb [--cwd DIR] [--position 1]   # starts with an empty tab, which goes away once you move something in
gerdr pane move <pane> --workspace lb [--tab-label api]        # make it a tab of that workspace
gerdr pane move <pane> --new-workspace --label lb              # make it the first tab of a new workspace
gerdr pane move <pane> --target-pane <pane> --split right      # split it beside another pane (right / down / left / up, --ratio 0.5)
gerdr pane move <pane> --tab <tab> --split down                # beside the whole tab
gerdr pane move <pane> --new-tab                               # pull it out of a split into a tab of its own
gerdr pane swap <pane> --target-pane <pane>
gerdr pane float <pane> [--fit pc|pad|mobile]                  # float a Browser pane over the rest of its tab (picture-in-picture): its page
                                                               # laid out at a fixed desktop / tablet / phone size, shown as its stream; --fit again to change
gerdr pane dock <pane>                                         # put a floating pane back in its place
gerdr pane minimize <pane>                                     # fold a Browser pane to a chip in its tab's corner (floats it first)
gerdr pane restore <pane>                                      # open a minimized one again where it was (docked / floating)
gerdr pane fit <pane> auto|pc|pad|mobile                       # a Browser pane's page size on every device (auto: the pane's own;
                                                               # pc / pad / mobile: laid out at that size, shown scaled to the pane)
gerdr tab move <tab> --workspace lb [--position 1]             # a whole tab, splits and all
gerdr tab move <tab> --tab <other-tab> --split right           # merge it into another tab
gerdr workspace move <ws> --position 1
gerdr workspace rename <ws> <label>;  gerdr tab rename <tab> <label>
gerdr workspace cwd <ws> <folder>                              # folder new tabs start in (project moved)
gerdr workspace close <ws>;  gerdr tab close <tab>             # only empty ones
```

- Moving never stops anything: the conversation or terminal just shows up somewhere else. A pane alone in its tab takes the tab
  (and its label) along. A tab you moved everything out of disappears; a workspace you emptied stays (with one empty tab) until
  you `workspace close` it.
- `close` refuses anything that still shows a conversation or a terminal. Ending a conversation is `gerdr session close`, and
  only when the user asked.
- Nothing switches the user's view. Each window keeps looking at what it was looking at.
- Everything stays inside your own session (the space you're in); other sessions' workspaces aren't listed and can't be reached.
- Plan the whole rearrangement from one `workspace list` + `pane list`, then run the moves. Ids don't change when things move,
  so you don't need to list again between moves.

## Changing Gerdr's settings

When the user asks to change a Gerdr setting (theme, send key, default agent / mode / model, shortcuts, agents
in Settings → Agent, Gerdr Agent's model providers…), use `gerdr config`, not an editor on config.json:
it changes one field, checks the value, and open windows update within seconds.

```bash
gerdr config keys                         # every setting and what it does
gerdr config get defaultModes             # read one (no path = all)
gerdr config set theme dark               # value is JSON if it parses, else a string
gerdr config set agents.reviewer.prompt "Review only, don't edit"   # array elements by id or index
gerdr config unset defaultConfig.codex
gerdr config set advanced true            # a product built on Gerdr that shows only part of it: show the rest
```

On Windows without Git, commands fall back to PowerShell and often fail: `gerdr git install` downloads portable Git with
its bash (about 70 MB, no administrator, no system settings changed) and it is used from the next command on;
`gerdr git status` says whether there is one.

`theme`, `sendKey`, `notifications`, `keepTabs`, `virtualList`, `copyOnSelect` and `keepConnected` are per device: a device that
picked its own in Settings (marked 仅本设备) keeps it, `gerdr config set` only changes the others. If the user says
it didn't take, tell them to change it in Settings on that device.

Gerdr Agent compacts the context automatically at 90% of the model's window (the composer's context % counts
against the whole window). To compact earlier or later, set `compactAt` on that model, in tokens, not percent:
`gerdr config set llm.providers.<provider>.models.<model>.compactAt 500000` (on a 1M window that is 50%). `window`
on the same model fixes a wrong guess of the window size. Claude Code and Codex compact on their own; this doesn't
touch them.

A model's thinking levels (the effort picker) come from its own `efforts` / `defaultEffort` when set, else from
the provider's model list when it gives them, else a guess from the id. To set them:
`gerdr config set llm.providers.<provider>.models.<model>.efforts '["low","medium","high","xhigh"]'` and
`… .defaultEffort medium`; values go to the API as written. `gerdr config unset` on both goes back to automatic.

A Gerdr Agent model's display name (the composer's button, the model menu) is its `name`; unset, Gerdr makes a
short one from the id (`claude-fable-5-2` → `Fable 5.2`, `gemini-3-pro-preview` → `Gemini 3 Pro Preview`; ids it
doesn't recognise show as they are). To name one: `gerdr config set llm.providers.<provider>.models.<model>.name "Fable"`;
`unset` goes back to the automatic name.

The image model (for `gerdr image gen` and Gerdr Agent's `generate_image`) is `llm.imageModel`, picked from the
providers' image models (`gerdr image models`); setting one up is in the gerdr-image skill.

**A key you haven't got** (an API key, MCP token, add-on secret): never have the user paste it into the chat. The
gerdr-secrets skill asks for it on a card and gives it to these commands by name, unseen by you:
`gerdr secret run -- gerdr config set llm.providers.openai.apiKey '{{secret:openai}}'`.

API keys read back as `<hidden>`; the real ones are in secrets.json. Don't open that file or print the
environment variables named in `apiKeyEnv`: whatever you read ends up in this transcript. To set a key the
user gives you, `gerdr config set llm.providers.<id>.apiKey <key>`.

## Standalone skills and MCP servers

Use `gerdr skill` and `gerdr mcp` for individual entries. Each layer can override or disable inherited entries
by name, including Claude Code skills, Claude Code plugins' tools and claude.ai connectors. For a bundle the
user can switch on per conversation, see Agent Plugins below.

- **Global**: Gerdr's pool (`gerdr skill add` / `gerdr mcp add`, no flag), Claude Code's / Codex's own, and the source
  setting (`gerdr skill source`, `gerdr mcp source`) deciding which of those the engines get.
- **A project** (`--project <id>`): every session in it. Its id is in your system prompt (the "# Memory" section's
  Project heading). The user's way: the project's right-click menu → Skills & memory.
- **A bot** (`--bot <panel>:<id>`, the key from `gerdr bot list`): its conversations only (tag bot). CLI only. Kept in its panel's `user/bots/<id>/`, so a panel's own (the secretary) has
  one too. A panel may also ship skills / MCP for its own bot (`bots/<id>/` in the panel, updated with it): listed as
  `shipped`; the bot's own of the same name replaces one, `gerdr mcp disable <name> --bot …` switches a shipped server off.

```bash
gerdr skill add jokes --bot default/superagent:jokes --file ./SKILL.md   # or --dir ./jokes (with scripts); --replace
gerdr mcp add jokes --bot default/superagent:jokes -- npx -y jokes-mcp   # or --url …; only that bot connects
gerdr skill disable lark-im --project lb      # lb's sessions don't get it; enable puts it back
gerdr mcp disable okr --bot default/superagent:jokes
gerdr skill list --bot default/superagent:jokes   # its own, and what it switches off; rm <name> deletes one
```

A skill or server meant for one project or one bot goes there, not in the global pool or `~/.claude/skills`: nothing
to hide from everyone else. Running sessions pick a change up before their next turn.

### An MCP server doesn't work

Gerdr doesn't announce a server that fails to connect; its tools are just missing. When the user asks why one doesn't
work (or you need one that isn't there), run `gerdr mcp status [name]` first: it connects now and prints each server's
tools or the actual error. Add `--project <id>` for what your project's sessions get, its own servers included. Explain
from that error, not from a guess. Once it's fixed, Settings → Agent → MCP → Reconnect, or `/mcp reconnect` in a
Gerdr Agent conversation, connects it again; one that wants signing in (HTTP 401) is authorized on that same page.

## Setting up an agent

An agent (Settings → Agent) says who runs a conversation: an engine (claude / codex / native, or an external ACP
command), its account or environment (a second Claude login, an API key), Gerdr Agent's model providers, new-session
defaults, and a short prompt that corrects the engine's habits ("say what you're doing as you go").
Use an Agent Plugin for a reusable workflow with its own instructions and tools. A panel intake (legacy bot)
is for receiving work through a dedicated entry point, such as the secretary.

1. Read what exists: `gerdr config keys agents` (every field), `gerdr session agents`.
2. Create it with a spec (`gerdr agent create --help` has the shape), or change one field with
   `gerdr config set agents.<id>.<field> …`; `gerdr agent rm <id>` removes it.

Existing agent `skills` / `mcp` allowlists still apply. Put new skills and servers in a project or Agent Plugin.
Use `gerdr config unset agents.<id>.skills` to clear an old skill list when requested.

The built-in agents (`claude`, `codex`, `native`) are edited the same way: an entry in `agents` with that id changes
its name, icon (a key: a glyph / line icon, or a brand logo: claude, codex, antigravity, gemini, openai, cursor, copilot, opencode, cline, grok, deepseek, qwen, kimi), prompt, `showThinking` (`expanded` | `latest` | `collapsed`), launch settings (its
engine is always itself; `gerdr config set agents.codex.showThinking latest` seeds the entry if needed, or
`gerdr agent create` adds one). `gerdr agent rm claude` only takes it off the lists — sessions on it and agents on its
engine keep working — and `gerdr agent restore claude` puts it back. Antigravity (id `agy`, command `agy acp`) is listed by itself once `agy` is installed (unless another agent already
runs agy) and is edited / removed / restored the same way. To change the display order in Settings → Agent
and the new-session picker, set `agentOrder` to the ordered list of agent ids (`gerdr config set agentOrder '["reviewer","claude","codex"]'`;
unlisted ones follow in default order).

An enabled add-on can bring agents and model providers of its own, usually run on the account the person signed in to
in that add-on. They are not in config.json (so `gerdr config get agents / llm` doesn't show them): `gerdr session agents`
lists such an agent with `addon`, its models, and `error` when it can't start (mostly: not signed in, which only the
person does, in the add-on). Its providers' models are also offered by Gerdr Agent. An entry in `agents` with the same id
overrides it, `gerdr agent rm / restore <id>` takes it off the lists and puts it back, and disabling the add-on removes
both. Writing an add-on that does this: "Bringing models and agents" in `~/.gerdr/addons/GUIDE.md`.

An agent's CLI upgraded while Gerdr runs (a new model shows in the terminal but not in Gerdr's picker): Gerdr's
process for it still runs the old version. `gerdr agent restart <id>` closes it; the next message starts the new one and
its conversations reattach. It refuses while one of them is running (`--force` cuts them off). Codex also swaps by
itself once idle. A whole-Gerdr restart is in Settings → Versions.

MCP tokens (headers, env) are secrets like API keys: put in only what the user hands you; `list` / `show` print them as
`<hidden>`, and `create` fills a `<hidden>` back from the pool entry of the same name.

### A project's own skills and memory

A Gerdr project (the user's lb, default…) spans several repositories and has its own skills and memory, kept on this
computer and given only to that project's sessions, whatever agent runs them. Your own project's id and its memory
folder are in your system prompt (the "# Memory" section's Project heading). The user edits both in the project's
right-click menu → Skills & memory, or in Settings → Projects & panels (with one project, the rail shows no project
buttons: they appear from the second one on).

Projects are listed and created from the command line too (New project in the menu of the project's name over the list, in ⌘K or in Settings → Projects & panels; the name is also the id that
`--project` takes; a name used before gets its workspaces back; no window switches to it):

```bash
gerdr project list
gerdr project new lb [--cwd ~/dev/lb]
gerdr project icon lb rocket --color teal          # its square on the rail: a glyph / line icon key,
gerdr project icon lb --text LB --color "#2563eb"  # up to 3 characters on a tile of the colour,
gerdr project icon lb --image ~/logo.png           # or a picture (cut square, shrunk); no icon = its initials
gerdr project pause lb    # nothing wakes its agents by itself (panels' schedules / triggers, wait_for, compaction,
gerdr project resume lb   # reports, event watches, waits): held, sent on resume; what a person sends still goes
```

- **Skills / MCP**: its own and what it switches off, the project layer above (`--project <id>`).

- **Memory**: the project's layer of the person's memory, below.

### Memory: three layers

The person's memory is Gerdr's, shared by every agent and conversation, in three layers by where a fact holds
(your system prompt's "# Memory" section shows each with its folder): **global** (`<GERDR_DIR>/memory`, about the
person, every conversation), **project** (`<GERDR_DIR>/projects/<id>/memory`, the project's conversations) and
**repository** (`<GERDR_DIR>/repo-memory/<name>-<hash>.md`, every conversation working in that repository or a
worktree of it, whole). Global and project: one .md per fact plus the `MEMORY.md` index (Claude Code's auto-memory
format); a repository's: one "- " line per rule. The agents' own memories (Claude Code's auto memory, Codex's, Gerdr
Agent's) are off in Gerdr; their old per-repository notes show as read-only "older notes" until moved. Panels, bots and
plugins have no memory of their own: how they work is their skills.

```bash
gerdr memory add --scope global "<fact>"                 # about the person, everywhere
gerdr memory add --scope project --project lb "<fact>"   # one Gerdr project
gerdr memory                       # this directory's repository: its notes and file
gerdr memory add "发布要找张三批"     # one sentence the person said or confirmed (--repo <path> for another one)
gerdr memory list                  # the repositories with notes
```

### Per project instead of per agent

When the difference is between projects (one needs company skills / MCP servers, another doesn't), use the project
layer, not a new agent: an agent is offered in every project, so one per project means picking the right one each
time. Switched-off names are `projects.<id>.disabledSkills` / `.disabledMcp` in config.json and its own servers
`projects.<id>.mcp` (`gerdr skill/mcp disable … --project <id>` writes them); `gerdr config keys projects` has the rest.

## Agent Plugins (Settings → Agent Plugins)

Installing a plugin makes it available on this computer. Enable it separately. New sessions resolve defaults
from global to project to panel, then apply the conversation's choices.
Read `gerdr config get agentPluginDefaults` before editing. For example:
`gerdr config set agentPluginDefaults.panel:default/superagent '["video-production","-game-dev"]'`.
Each scope list replaces its previous list. Use `global`, `project:default`, or the full `panel:default/superagent`
key. Omit a name to inherit, prefix with a minus to disable. For just one conversation use
`gerdr session new --plugin=-game-dev --plugin video-production`. Never change defaults for a one-off request.
For an existing conversation, read its tags first with `gerdr session list --all`. To enable or disable a plugin,
preserve the others and replace the whole selection with `gerdr session tag <id> agentPlugins=one,two`.
`agentPlugins=` clears the selection. The pane's … → Agent Plugins edits this list. An active turn keeps its
plugins until it ends. The next message uses the saved selection. The menu count shows how many are selected.

For a trusted skill link use `gerdr plugin import-skill URL` (optional `--name ID`). It creates one disabled
plugin and leaves the global skill pool untouched. Public GitHub directory and SKILL.md links include the
skill's companion files. A skills.sh link resolves to its GitHub folder. Other direct public HTTPS SKILL.md
links import just that file. Review the imported files before enabling the plugin. If the user wants to try
it only in one chat, use that chat's plugin selection above and leave all defaults unchanged.

For a complete Agent Plugin repository URL, download and review the package first. Pass the local directory containing the v1
`plugin.json` to `gerdr plugin install`. It copies the directory and rejects symlinks. Check the installed
name with `gerdr plugin list`.
To create one use `gerdr plugin new video-production --description "Video production"`.
Read a file with `gerdr plugin skill video-production storyboard`, `gerdr plugin mcp video-production` or
`gerdr plugin memory video-production --project PROJECT` (use this Gerdr project's id, default is default).
Use --write with stdin to replace the file. A skill takes SKILL.md with matching name and description.
MCP takes an Agent Plugins v1 mcp.json with $schema and mcpServers. Memory is personal Markdown outside the
package. Do not put secrets or project-specific preferences in the shared package.
`gerdr session new --plugin video-production` (repeat --plugin for more) starts with those plugins.
`gerdr plugin remove NAME` archives the package and retains memory. See docs/dev/AGENT-PLUGINS.md.

## Legacy bots (CLI only)

A bot is a fixed entry for one kind of work ("analyse the videos I send", "translate this into English"): the
secretary hands it what matches its description, and it opens a conversation of its own for each thing, in its
folder (~/Gerdr/<project>/Bot/<name>), run by the agent chosen for it (`--agent`, who runs). Its own skills / MCP
servers and what it switches off are its layer (above: `gerdr skill/mcp … --bot <key>`). It has no memory of its own:
its conversations get its project's and its panel's. It lives in the panel its work belongs to.

```bash
gerdr bot new --panel default/content --name 英文翻译 \
  --description "要翻成英文的文字" --prompt "把交来的内容翻成地道英文，存成 译文.md" [--agent <agent id>] [--cwd <dir>] [--main] [--settings panel|bot]
gerdr bot list                         # bots and panels' own intakes (key <panel>:<id>, own, off)
gerdr bot edit default/content:<id> --prompt "…"   # only your own; a panel's own intake: gerdr bot off / on
gerdr bot send default/content:<id> "…"            # try it: prints { summary, session, folder }
gerdr bot open default/content:<id>                # an empty conversation with it (its + in the panel's list; reuses an empty one)
gerdr bot main default/content:<id>                # its main conversation (its row in the list; bots made with --main)
gerdr bot close <session>                          # close one of its conversations: out of the bot's list, kept
gerdr bot switch <session> codex                   # carry one on with another agent (the old one closed)
gerdr bot rm default/content:<id>
```

## Add-ons (Settings → Add-ons)

Add-ons change Gerdr itself: an add-on panel by the left rail (quota meter, today's stats), a line under each turn (cache clock),
commands and keys (duplicate tab), notifications. They come from stores (GitHub `owner/repo`, default
`gerdr-dev/gerdr-addon`). When the user asks for something like that, check the store before writing UI code.
Use `gerdr addon`, not file edits: it checks values, keeps install records, and open windows follow within a second.

```bash
gerdr addon store                       # what the stores offer, marked installed / update
gerdr addon info cache-clock            # details, settings, README
gerdr addon command ID NAME             # resolve a declared CLI, fetch if needed, show path/version/source
gerdr addon install cache-clock         # also updates an installed one
gerdr addon list                        # installed: on / off, store, update, service status, errors
gerdr addon update                      # refresh the stores, update everything with a newer copy
gerdr addon config cache-clock          # settings with type / default / range / options
gerdr addon config cache-clock warnMinutes=3   # --unset warnMinutes goes back to the default
gerdr addon enable|disable cache-clock
gerdr addon rm cache-clock              # deletes the folder; its data stays
gerdr addon store add owner/repo        # or a git URL, a web store (https://…/addon-store.json), an absolute folder
gerdr addon store rm|refresh [source]
gerdr addon store auto <source> on|off  # its add-ons update by themselves, while no conversation runs
```

- A `conflict` from install / update means the folder didn't come from a store or the user edited it. Ask before
  `--force`: it throws their changes away.
- Switch a store's `auto` on only when the user asks: its publisher can then run new code here without a click.
  `updateError` in `gerdr addon list` says why one didn't go in.
- Secret settings print as `<hidden>`; set one only with a value the user gives you.
- A setting printed with `"scope": "project"` has one value per Gerdr project: `addon config` reads and writes the
  project you work in (printed as `project`); `--project <id>` for another.
- Done when `gerdr addon list` shows it with the expected `enabled`, no `error` and no `problems`. A non-empty `error`
  is an addon.json that doesn't parse or code that doesn't build; a service add-on's stderr is in its `log`.
- Writing or changing an add-on: read `~/.gerdr/addons/GUIDE.md` first, and run `gerdr addon check <id>` (or
  `./folder`) after every change to its addon.json. Gerdr loads a misspelled field or setting type without a word (the
  setting just doesn't show, or shows wrong); check names each mistake and exits 1 until there are none.

## Panels

A project has panels: each a whole app of its own (pages, local functions, skills, schedules, data, its agent), a
button each on the strip at the left. Code is one of them, in every project: key `<project>/.` (name `.`), its page
Gerdr's own list of conversations and splits. It can be moved, renamed for this person and given an icon, not removed. `gerdr panel` manages them, the same as Settings → Projects & panels; the
project is the current directory's (or `--project`). A panel is named by its name, the project's own by the project id.
The Superagent panel comes with Gerdr: the first start installs it into the default project in the background (a spinning
button on the rail). One the user removed isn't brought back; to have it (again), or in another project:
`gerdr panel install gerdr-dev/gerdr-panel-superagent --name superagent [--project <id>]`.
The Content panel (内容) is the other one we recommend, not installed by itself: a tree of pages for notes, drafts and
saved links, each page with its own folder and chat if wanted (its interface is in Chinese). When the user wants it:
`gerdr panel install gerdr-dev/gerdr-panel-content --name content [--project <id>]`.

```bash
gerdr panel list                                   # key, name, config (title, icon, color), where it came from
gerdr panel catalog --project default              # installed + store add-on panels and current bindings
gerdr panel install addon:studio/build,reports --store SOURCE --project default  # one trusted package, two panels
gerdr panel install addon:studio/build --project other  # reuse installed files offline
gerdr panel install owner/repo [--name board]      # clone a published panel (its code runs here: confirm with the user)
gerdr panel install ./board.zip [--name board]     # the same from a zip file or https://…/board.zip
gerdr panel new <name>                             # a blank one; how to build it: the gerdr-panel skill
gerdr panel new <name> --base superagent [--title 运营]   # one on another panel's (or code's) screen, adding to it (below)
gerdr panel check                                  # fetch the panels' repositories, list those with new commits (nothing applied)
gerdr panel update [<panel>]                       # git pull; the user's own changes stay on top
gerdr panel update <panel> --zip board-2.zip       # a newer zip, for a panel with no repository; details below
gerdr panel update --all                           # every panel with new commits, in every project
gerdr panel rename <panel> "任务看板"                # the name shown for it, for this person
gerdr panel rename <panel> tasks --dir             # its directory (and key: <project>/tasks) instead; see below
gerdr panel icon <panel> kanban [--color blue]     # glyph / line icon key, brand logo (gemini, cursor…), sprite:<key>, --text 任务, --image f.svg / f.png; none = the panel's own
gerdr panel move <panel> 1                         # its place on the rail (1 = top, Code counts), as dragging does; `.` = Code
gerdr panel badge <panel> 3 | dot | clear          # a red number / dot on its rail button ("something new"); --add N adds to it
gerdr panel rm <panel>                             # to the trash, data and all
gerdr panel restore                                # the project's own panel back (blank) after removing it
```

To inspect or change a panel's own data or settings (including in another project), prefer its local functions over
editing files under its `user/` directory directly: they validate, normalize, and guard against concurrent overwrites.
List what a panel exposes with `gerdr panel functions --project <project>/<panel>` (or `gerdr panel functions <file.export> --project <project>/<panel>` for its signature and schema), and call one with
`gerdr panel run --project <project>/<panel> <file.export> '[JSON]'`.

The official Superagent panel (installed from github.com/gerdr-dev/gerdr-panel-superagent) updates by itself the first
time a new Gerdr version starts, the same way as `gerdr panel update`, unless its latest needs a newer Gerdr (`minGerdr`
in its ui/ui.json). Other panels only show that an update is waiting; update them when the user asks.

Updates are never applied by themselves: Gerdr fetches every few hours and tells the user (a dot on Settings, 有更新
on the panel's row); `gerdr panel list` shows `source.behind` (new commits) and `source.web` (the repository's page).

From a zip (command line only, not in the UI): the panel's folder zipped without `user/`, or GitHub's Download ZIP. A link
that needs signing in (a Lark / Drive file): download it with your own tools, then install the file. On an update, what the user changed and `user/` stay. When the same file changed on both
sides nothing is applied and the files are listed: ask the user before `--force` (the zip's version wins, theirs goes to
the trash, `backup` in the output). A panel that follows a repository or an add-on refuses `--zip`.

A badge is only a mark: no inbox item, no notification, and it goes once the user opens the panel. For something that
needs the user, a panel's function uses `ctx.inbox`; its functions set the badge with `ctx.badge`.

The order (`move`) is this person's, kept in the project's `panels/.order.json`; `list` gives the panels in it.

rename / icon are the user's own choice: kept in the panel's `user/ui.json` over its `ui/ui.json`, never shared, and
an update leaves them alone. A panel's name for everyone who installs it (its author's) is `title` in `ui/ui.json`.

**A screen of several panels.** When the user wants a screen put together from what panels already have ("the
Superagent's tasks with the articles of 内容 under them and the secretary on the right", "a browser beside my list"),
add to that screen's own `ui/src/screen.tsx`: other panels' pages, assistants and browsers under the list
(`<UnderList>`) and in a column right of the main area (`<RightColumn>`; the only one on a panel drawing its own
pages, which has no list), as JSX from `@gerdr/core`. Such a panel's assistant is there while it has no screen.tsx
(unless `"chat": false`), so a screen.tsx you create for it keeps `<RightColumn><Assistant /></RightColumn>` unless the
user wants the assistant gone. Every panel has
one, Code too ("a browser beside Code": Code's, in its directory `dir` from `gerdr panel list`, `<panels dir>/.code`;
"内容's list under the Superagent's tasks": the Superagent's). A second screen over the same base, a button of its own
on the rail, is a panel with a base: `gerdr panel new ops --base superagent` (`--base .`: Code's). It is the user's, not the panel's code: kept out of the
panel's repository, never touched by an update.

```tsx
<UnderList>
  <Section id="log" panel="superagent" path="/part/log" />     {/* a block: another panel's page, header, resizable */}
  <Tiles><Tile panel="content" /><Tile panel="content" path="/library" /></Tiles>   {/* small entries */}
</UnderList>
<RightColumn><Assistant /><Browser id="web" follow /></RightColumn>
```

A block's page is one of its panel's parts (`gerdr panel list`: `config.parts`; none = its home page): each file in the
panel's `ui/src/pages/part/` and the user's own in its `user/ui/parts/` (a block the user asks for goes there: their
own, never in the panel's git; a `/** */` comment heading it: first line the description, `@title`, `@en Title — line`,
`@page`, `@order`); a part marked page (a whole page, e.g. 内容's 资料库 / 写法) goes in as a `<Tile>`, not a block.
`<Assistant />` follows the panel the main area is on (`panel="content"` pins one): the page its ui.json names in
`"assistant"` (the Superagent: `/part/secretary`), else its Work agent. `<Browser follow />` shows the page of what
the main area is on; `url="…"` starts its own. Write it, or hand it to that panel's agent (its folder is the panel's):
the components and how to use them are in its `ui/src/gerdr-core.d.ts` and AGENTS.md "Other panels' pages in yours".
Heights, folding, the page a block moved to and the right column's width are the user's, kept by Gerdr per block `id`,
never in the code. The user rearranges any panel's screen too: holding Ctrl+Alt (⌃⌥) for 2s, or ⌘K → 编辑布局
(Edit layout), shows a tray of everything that can be
added and lets blocks be dragged in, moved or taken out (×); letting go (or 完成), Gerdr writes the change into the panel's
`screen.tsx` itself (undoable: the toast, or the tray's 撤销上次改动), and a step it can't place in the code opens the
panel's AI window with it typed into the input box, for the panel's agent. Tell the user about the 2s ⌃⌥ hold or ⌘K → 编辑布局 when
they ask how to change the layout themselves.
The right column hides (more room for splits) by the button at the right end of its top row, and comes back by
the same at the right end of the top-right pane's title bar; ⌥⌘B does both.
Any panel's own page can draw another's the same way (`<PanelPart
panel=… path=… />`, `<Section>`, `<Stack>`).

On the rail it is one more panel: rename, icon, move, badge and rm work on it as on any other.

`rename --dir` renames the panel's directory, so its key changes: Gerdr moves its conversations, inbox, badges,
agent chat, rail place, schedules' state, logs and artifacts along. Agents already running for it keep working (the
old name stays as a symlink, the old key leads to the new one). Refused while one of its functions is running: retry.

## Remote access: `gerdr remote`

Opening this Gerdr from a phone or another computer (the same three ways are listed side by side in Settings → Remote access):
`gerdr remote status` shows whether a custom domain / relay is on.

1. **Local network (App QR)** — Settings → Remote access → **Local network (App QR)** → **Add a device** (or `gerdr remote pair` without remote access): scans directly with the Gerdr App on the same Wi-Fi or Tailscale, no sign-in, domain, or certificate needed. Once a custom domain or relay below is configured, the same QR uses it automatically.
2. **Gerdr Connect** — Settings → Remote access → **Gerdr Connect** → **Sign in with Google** (or `gerdr connect login`): connects phones and other computers across any network via P2P hole punching or encrypted relay, no domain or self-hosted server needed.
   A relay of the person's own, for when no direct path is found and the public relay is slow or down: `gerdr connect relay cloudflare <key-id>` (a Cloudflare TURN key: dashboard → Realtime → TURN Server) or `gerdr connect relay turn <host:port> <user>`; the phone measures both once connected, uses the faster and shows which in its connection label; `relay` shows what is set, `relay test`, `relay off` (public relay alone, what was entered is kept), `relay use cloudflare|turn` (back to it), `relay forget cloudflare|turn` (delete it). Run it on the computer being connected to; phones need no setting. The token / password is read from stdin: have the person put it in a file or use Settings → Remote access → Gerdr Connect → **Forwarding route** → Change, never paste it into the chat.
3. **Browser access (custom domain)** — Settings → Remote access → **Browser access (custom domain)** → **Set up**: lets you open Gerdr in **any browser** as well as the App (needs a domain and HTTPS certificate). Pick by what the user has:

- **Tailscale, no domain** (simplest): `gerdr remote direct --tailscale`. Uses this machine's tailnet name
  (`<machine>.<tailnet>.ts.net`) and gets its certificate from Tailscale; phones need Tailscale on the same tailnet.
  If it says HTTPS certificates are off, the user turns them on at login.tailscale.com/admin/dns (you can't).
- **A domain of their own**: `gerdr remote direct <host> --dns <provider> --env NAME=…` (Tailscale / frp / port
  forward) or `gerdr remote join <relay-url> <host> <invite>` (a dialhome relay). `gerdr remote direct --help` explains.

These aren't auto-approved, and a pairing code (`gerdr remote pair`) lets a new device in: leave issuing one to the user.
`gerdr remote pair --for 1d` (or 30m, 2h) lends the device only that long: it stops working then, whatever it binds.
`gerdr remote devices` lists the paired devices; `gerdr remote note <device-id> <note>` gives one the user's own name
("my Pixel", shown in Settings too; no note clears it).

When the Android App couldn't connect or hung, its own log says why: the user taps Settings → General → "Send log" in
the App (上报日志; once it is connected again, any way), and it lands here as `~/.gerdr/logs/phone/<time>-<device>.log`.
Times in it are the phone's; this computer's side of the same moment is `~/.gerdr/logs/gerdr.log` (`connect:` lines).

The Android App notifies the user when an agent waits for them, finishes or fails, with the App closed too; the iPhone
App can't yet. The switch is in the App itself (its Settings → Notifications) and needs the phone's permission, so leave
it to the user. "Session finished" in Settings → Notifications turns off the finished ones.

With a domain and a DNS provider, local ports come along: a server you start on `http://localhost:8765` opens on a
paired phone at `https://8765.<host>/` (Gerdr signs the phone in, then proxies; ports 1024–65535). Links like
`http://localhost:8765/x` in your replies switch to it by themselves, so just write the full local URL.
`gerdr remote status` shows whether it's on ("Local ports"); it needs DNS for `*.<host>` pointing where `<host>` does.

