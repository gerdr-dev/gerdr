# Agent Plugins

An Agent Plugin supplies skills and MCP servers to selected conversations. It can carry personal preferences
between agents and working directories in the same Gerdr project. An Add-on extends Gerdr itself. A panel
intake (bot) receives work. Neither is required to use an Agent Plugin.

## Try it

In Settings → Agent Plugins create a package or install a trusted local folder. Packages are available to all
projects on that computer. Open the package to edit its skills, MCP configuration or the current project's
personal memory. A plugin can run commands, so review a package before installing it.

On the new session page, choose one or more plugins below the working directory. Pin a favorite in the picker
for one-tap access on that device. At most two shortcuts show. Changing the agent or directory keeps the
selection. Changing computers clears it and lists plugins installed on that computer. Starting a session records
the selection. Resuming a prior session uses that session's plugins.

The same operations from the CLI:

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
