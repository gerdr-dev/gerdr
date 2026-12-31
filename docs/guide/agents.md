# More agents and accounts

<sub>[简体中文](agents.zh-CN.md)</sub>

Settings → Agent → Roles → *Add a Claude*: give it a name (say "Claude 2") and an environment. For a second subscription
use its own `CLAUDE_CONFIG_DIR=~/.claude-2` (then `CLAUDE_CONFIG_DIR=~/.claude-2 claude` in a terminal and `/login`
once); for an API key set `ANTHROPIC_API_KEY=…`. You can also swap the executable or append arguments. It shows up
next to the original when starting a session, with its own process and transcript directory. Codex works the same
way (`CODEX_HOME` / `OPENAI_API_KEY`). Antigravity shows up by itself once `agy` is installed (like Claude Code and Codex; removing it only hides it). Other external ACP agents (Antigravity `agy acp` if you want a second one, Gemini CLI `gemini --acp`, `opencode acp`, `npx -y pi-acp` for
[pi](https://github.com/badlogic/pi-mono), DeepSeek Harness `npx -y dsh-acp` with `DEEPSEEK_API_KEY`; the same list is under the command field) are added on the same page, with their own environment variables if needed. Changes apply immediately. Stored under `agents` in `config.json`:
`{"id": "claude-2", "name": "Claude 2", "base": "claude", "env": {"CLAUDE_CONFIG_DIR": "~/.claude-2"}, "bin": "", "args": []}`.

## Gerdr Agent (GPT, DeepSeek… straight from the API)

Gerdr ships its own agent that skips Claude Code / Codex and calls OpenAI-compatible APIs (Responses for GPT, Chat
Completions for DeepSeek and others), Anthropic's Messages API (`"api": "anthropic"` on the provider, with a base URL
like `https://api.anthropic.com`) or Google's native Gemini API (`"api": "gemini"`, base URL
`https://generativelanguage.googleapis.com/v1beta`, a Google AI Studio key). Configure models in `config.json` and *Gerdr Agent* appears when starting a
session:

```json
"llm": {
  "providers": [{
    "id": "my", "name": "My gateway", "baseUrl": "https://example.com/v1", "apiKey": "sk-…",
    "models": [{"id": "gpt-6.1-sol"}, {"id": "deepseek-v4-pro"}]
  }],
  "defaultModel": "my/gpt-6.1-sol"
}
```

A key written into `apiKey` (by Settings, `gerdr config set`, or by hand) is moved to `~/.gerdr/secrets.json` (0600)
and `config.json` keeps `"<hidden>"`, so an agent that reads your settings doesn't pull the key into its transcript.
Or use `"apiKeyEnv": "VAR_NAME"` to take it from Gerdr's environment; that variable is not passed on to agents or
terminals. A model id is usually enough; protocol, reasoning
levels and context window are guessed from it (the levels and the default one are taken from the provider's model list
instead when it gives them, as `"reasoning": {"efforts": […], "default": "…"}` per model — subhub does), and you can override with `api` (chat / responses), `efforts`,
`window`, `compactAt` (tokens at which the context is auto-compacted; default 90% of `window`), `images`,
`maxOutput`, and on Claude `thinking` (`updates`: the model's short progress notes, the default on Opus/Sonnet 5.5 and Fable 5+; `adaptive`: a summary of its reasoning). The bottom of Settings → Agent → Roles can do this too (fetch the model list, test a model, and the brain button on a model shows its thinking levels, where they come from, and sets your own).

**Images**: models such as `gemini-2.5-flash-image` / `gemini-3-pro-image-preview` (Nano Banana), `gpt-image-1` or `qwen-image-3.5`
are image models: they don't show up as a session's model; they make images. Add one in the *Image models* section of
Settings → Agent → Roles (under the engines: pick a provider you have, or make a new one there), and star the default, or set
`"imageModel": "provider/model"` in `llm`; left on automatic it takes the first, Gemini first. Gerdr Agent then has a `generate_image` tool, and every agent (Claude Code and Codex too) can run
`gerdr image gen "prompt" [-i image-to-edit.png] [-o out.png] [--aspect 16:9]`; `gerdr image models` lists them.
`--background transparent` gives a PNG with a transparent background (Nano Banana 3, gpt-image, qwen-image-3.5); Nano Banana 3 also
splits an image into layers: list them back to front in the prompt, and each comes back as its own file.
For Qwen-Image choose the Qwen protocol there: the address is filled in for the Beijing region of the Qwen AI Platform
(platform.qianwenai.com), and the key has to be from the same region.
The request goes out from Gerdr with your key, so agents never see it. A model whose id doesn't give it away can be
marked `"kind": "image"`.

Transcripts go to `~/.gerdr/native/`. Interjecting, rewind, approvals, subagents (backgroundable), background
commands, web fetch, `/compact`, `/clear`, skills and MCP (Claude Code's servers plus Gerdr's; no OAuth servers) all
work. **Long-term memory**: corrections, your preferences and project conventions are remembered across sessions in
Gerdr's memory, shared with Claude Code and Codex: global (`~/.gerdr/memory/`), per Gerdr project and per
repository. `/memory` lists them, `/memory forget xxx` deletes one; Settings → Memory shows and edits them.
