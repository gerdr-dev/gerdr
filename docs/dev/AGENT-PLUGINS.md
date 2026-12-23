# Agent Plugins

An Agent Plugin supplies skills and MCP servers to selected conversations. It can carry personal preferences
between agents and working directories in the same Gerdr project. An Add-on extends Gerdr itself. A panel
intake (bot) receives work. Neither is required to use an Agent Plugin.

## Try it

In Settings → Agent Plugins create a package or install a trusted local folder. Packages are available to all
projects on that computer. Open the package to edit its skills, MCP configuration or the current project's
personal memory. A plugin can run commands, so review a package before installing it.

Opening a new tab or blank split from a local conversation copies its saved plugin switches, including
any changes pending for the next turn. Reset in the picker restores the new session's defaults.
With no source conversation, the picker starts from those defaults.

On the new session page, choose one or more plugins in the picker beside the folder. Pin a favorite in the picker
for one-tap access on that device. At most two shortcuts show. Changing the agent or directory keeps the
selection. Changing computers clears it and lists plugins installed on that computer. Starting a session records
the selection. Resuming a prior session uses that session's plugins.

## Import a single skill link

In Settings → Agent Plugins → Import Skill, paste a trusted link and optionally choose a plugin ID.
The same import works from the CLI.

```sh
gerdr plugin import-skill https://github.com/OWNER/REPO/tree/main/skills/music
gerdr plugin import-skill https://example.org/music/SKILL.md --name music-test
```

The importer builds a local snapshot with one skill. It reads the skill name and description from
SKILL.md, copies no files into the global skill pool and runs no scripts. Review companion files before
enabling the plugin. To try it in one chat, use the chat's Agent Plugins menu. No defaults change.
An existing package or an ID already enabled by saved defaults blocks import. Pick a different ID.

- Public GitHub folder, blob and raw SKILL.md links include regular files under the selected skill folder,
  including templates and scripts. A repository link expects SKILL.md at its root. Use a commit SHA for
  refs containing slashes. A skills.sh/owner/repo/skill link looks up that folder on the default branch.
- A direct public HTTPS URL ending in SKILL.md on another host imports only that file. Use port 443
  and the final URL without a redirect.
- Limits are 1 MiB for SKILL.md, 16 MiB and 512 files per skill, 32 MiB for the GitHub ZIP.
  Links, special files and nested skills in the selected folder are rejected.

## Change plugins in a conversation

Use the pane menu (… → Agent Plugins). Desktop panes also have a clickable plugin badge.
Saving preserves the conversation and its defaults. While a turn is running, the picker shows which
plugins will change and the desktop badge adds an asterisk. Both indicators disappear as soon as the
turn ends or is stopped, even if the adapter will refresh on the next message.

```sh
gerdr session list --all
gerdr session tag SESSION agentPlugins=video-production,game-dev
gerdr session tag SESSION agentPlugins=
```

The tag replaces the entire selection. The hub validates packages before saving. Only the idle adapter
session is refreshed, at the next attachment (normally the next turn). Active turns, pending approvals,
and running tasks postpone the change. The session summary includes activePlugins only while the two
lists differ, including the empty string when no plugins are loaded. Removing a plugin cannot erase
information already in conversation history.

## Defaults for new conversations

In Settings → Agent Plugins the switch on a package sets the global default. For a project, open
Projects & panels → the project's skills dialog → Plugins. In the same panel list, use the panel's plugin
button (on phones, More → Agent Plugins). A more specific choice wins for that plugin. Inherit removes an
override. The new-session picker shows which settings applied and can override them just for that chat.
Pinning affects visibility only. Existing conversations, including ones with no plugins, keep their original selection.

For example, to start with code review everywhere, add video in one project, and opt out of code review in
one panel, inspect the current lists before replacing them:

```sh
gerdr config get agentPluginDefaults
gerdr config set agentPluginDefaults.global '["code-review"]'
gerdr config set agentPluginDefaults.project:default '["video-production"]'
gerdr config set agentPluginDefaults.panel:default/superagent '["-code-review","game-dev"]'
gerdr session new --plugin=-video-production --plugin game-dev
```

The project's own panel has key `panel:default`. Helpers inherit their panel's defaults through the report
chain. A parent's temporary choices stay with that conversation. Missing default packages are ignored.
The hub resolves overrides once before creating the session and persists only the enabled names.

## Package commands

```sh
gerdr plugin new video-production --description 'Video production'
gerdr plugin skill video-production storyboard --write < ./storyboard/SKILL.md
gerdr plugin mcp video-production --write < ./mcp.json
gerdr plugin memory video-production --project default --write < ./preferences.md
gerdr plugin install ./game-dev
gerdr plugin list
gerdr session new --plugin video-production --plugin game-dev --agent codex --cwd "$PWD"
```

Omit --write to read a file. --write replaces the whole file. Read before editing. The CLI memory command
defaults to project default, so specify the project explicitly for other projects. Removing a package with
`gerdr plugin remove NAME` moves it to removed-agent-plugins. Reinstallation under the same name reuses
its personal memory.

## Local package support

Gerdr reads the portable core of [Agent Plugins v1](https://agent-plugins.org/specification).
The package is copied into `<GERDR_DIR>/agent-plugins/<name>/`. Use a dedicated directory without links.
The manifest is plugin.json at the root, for example:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "video-production",
  "description": "Video production"
}
```

Skills use skills/NAME/SKILL.md with matching name and description in the frontmatter. Optional mcp.json:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "frames": { "type": "stdio", "command": "node", "args": ["${PLUGIN_ROOT}/frames.js"] }
  }
}
```

Bundle frames.js in this example. The stdio launcher uses the plugin root by default and passes arguments
without a shell. PLUGIN_DATA resolves to project-local storage. Server names get an ap_ prefix and plugin
name to avoid accidental replacement. Streamable HTTP uses existing agent transports. Legacy SSE depends
on the agent (Codex skips SSE). Gerdr reports invalid server entries and loads the remaining entries.
Client-specific hooks, marketplaces, dependency installation and automatic package updates are outside this
implementation. Keep credentials out of portable files.

## Session contract

The session tag agentPlugins is a comma-separated list of manifest names (256 bytes total). For a hosted
Code page, forward CodeStartFn.agentPlugins to ctx.sessions.start in tags before background preparation.
Superagent does this in blank.run and tasks.start. Agent switches and forks copy this tag. Ordinary new
conversations and helpers have their own choices. Two plugins defining the same skill cannot be started together.

The hub supplies plugin skill roots and metadata. Agentwire resolves per-session MCP and appends the selected
plugins' memory to the session prompt. Each memory is a single Markdown file in
`projects/<project>/plugin-data/<name>/MEMORY.md`, outside the installed package. Use this file for reusable
preferences only. Memory is read when the agent builds its prompt, so changes need not affect a running turn.
