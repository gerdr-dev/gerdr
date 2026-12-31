---
name: gerdr-secrets
description: "Using a secret (API key, token, password, signing secret) without seeing it, inside Gerdr: ask the user for one or several on a card with password fields in the chat (`gerdr secret ask`), then use them by name in a command (`gerdr secret run`: environment, stdin or argument), in Gerdr's own settings (a model provider's API key, an MCP server's token, an add-on's secret) or on a web page (`gerdr browser fill`). Read before asking the user to paste a key, to put one somewhere by hand, or to run a login command for you, and when a CLI, script, API call or setting needs a credential you don't have. Requires GERDR_ENV=1."
---

# Gerdr: secrets by name

You never see a value, and never need the user to carry one around: Gerdr holds it, you write its name. Only inside Gerdr
(`test "${GERDR_ENV:-}" = 1`).

## Getting one

- **Shown on a web page you can open** (a console's API keys page): take it yourself with `gerdr browser copy-secret`
  (gerdr-browser skill).
- **Only the user has it**: ask, for all you need at once.

  ```bash
  gerdr secret ask "openai=OpenAI API key" "org=Organization key, if you have one?" --for cmd:gerdr --note "platform.openai.com → API keys"
  ```

  The chat shows a card with a password field for each: `name=what the user reads`, a `?` at the end when it may stay empty.
  Run the command alone (no pipe, no `&&`), say in a sentence why you need them, and end your turn: a message tells you
  which were filled in. In a Superagent task use `ask_human` with `secrets` instead, so the task shows as waiting for them.

`--for` says where they may go: hosts (for `gerdr browser fill`) and `cmd:<program>`, the program `secret run` starts. The
user sees it on the card and it is enforced, so name what you'll really use, and only that. A pipe, a redirection or an
ordinary variable for the command needs `cmd:sh`.

**It has to go to one more place**: don't have them fill it in again, ask them to agree (then end your turn, as with `ask`):

```bash
gerdr secret allow openai --for cmd:sh --note "to run tools/try.sh, which calls the API once"
```

## Using one

```bash
gerdr secret run --env GH_TOKEN=gh -- gh api user              # VAR=name, repeatable; needs --for cmd:gh
gerdr secret run --env 'AUTH=Bearer {{secret:gh}}' -- ./call.sh  # inside other text
gerdr secret run --stdin gh -- gh auth login --with-token
gerdr secret run -- gerdr config set llm.providers.openai.apiKey '{{secret:openai}}'     # Gerdr's settings: cmd:gerdr
gerdr secret run -- gerdr mcp add sentry --url https://… --header 'Authorization=Bearer {{secret:sentry}}'
gerdr secret run -- gerdr addon config <id> 'token={{secret:x}}'
gerdr browser fill e40 '{{secret:slack}}'                      # on a web page
gerdr secret list                                             # names and where they may go; `rm <name>` forgets one
```

- Prefer `--env` or `--stdin`: an argument shows in the computer's process list while the command runs (not for `gerdr`'s
  own commands, as above). Quote `{{…}}`.
- What the command prints has the values replaced with `[secret:name]`; its exit code is passed on. For a pipe or redirection
  use a script, or `sh -c` with `--for cmd:sh`.
- Don't print one, encode it, or write it to a file: that is reading it. A program that can only read a file: ask the
  user to put it there. Some CLIs save what you log in with in their own config; don't open those files.
- They are this conversation's, kept 12 hours and not across a Gerdr restart: gone means ask or copy again.
- A key lets you do more, not decide more: changing production or anything the user should agree to still needs them.
