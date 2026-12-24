# Using Gerdr

<sub>[简体中文](usage.zh-CN.md)</sub>

```bash
gerdr             # start the server and print a login link with a token
gerdr --open      # same, and open the browser
gerdr url         # print the login link again
gerdr acp claude  # run the built-in adapter as a stdio ACP agent (for Zed and other ACP clients)
```

The desktop app and the CLI can run together: if a Gerdr is already running, the app connects to it and you see the
same sessions. On macOS, Settings → General → *Run in background* installs a LaunchAgent so sessions keep running
after you quit the app ([details](../dev/SERVICE.md)).

New session: write what you want done and send it; that starts the session. The agent, its model, the folder and what it
may do are picked around the box. The pin beside a folder keeps it at the top of the folder list, on your phone and your
computers alike. Earlier sessions in that folder are listed below; click one to continue it. (The page of older versions,
where you first pick an agent and a folder, is in Settings → Labs.)

In the input box: `enter` sends, `shift+enter` is a newline (switchable to `⌘+enter` in Settings), `/` opens slash
commands, `esc` interrupts, pasted or dropped images are sent along. Sending while the agent runs is an interjection
(`ctrl+enter` = interject now). A line like `` `! ls` `` from the agent gets a *Run* button.

Hover one of your own messages and click ↺, then click again (or press enter) to confirm: the conversation goes back
to before it, and the message (text and images) returns to the input box — send as is, or edit first. Files are not
restored.

To try another direction without losing the conversation, fork it: the session menu (⋯ in the pane header) → *Fork…*,
(or type `/fork`), then pick the agent — the same one or another. A new conversation named "Fork: <title>" (renamed "Fork: <its own topic>" once you've talked
in it) opens beside it with the conversation so far; the original stays as it was. With the same engine (Claude Code
to Claude Code, a Claude role to Claude Code…) the agent's own session is copied, so it carries on with exactly the
same context (and the prompt cache still hits), unless you tick *hand over as text* in the Fork dialog; to another
engine the conversation is always handed over as text with your first message there. A conversation still running
can be forked too: the fork takes it up to the turn in progress, which carries on in the original. To take up one of
several directions talked over in one conversation, fork from the reply where it landed: *Fork from here* (the fork icon
at the end of a finished reply's time line) opens the same dialog, and the fork ends at that reply, leaving out what was
said after (Codex can't cut its own session mid-way, so there the conversation up to that reply goes as text). Agents can
do the same with `gerdr session fork` (`--before <messageId>`, the user message after that reply, from `gerdr session read`).

Conversations from the Claude Desktop App's Code tab can be carried on here: Settings → Import → *Import from Claude
Desktop*, tick the ones you want, and each comes in with its whole history. One that ran in a project folder goes into
that folder's workspace; the ones in the Desktop App's own scratch folders go together into a "Claude Desktop"
workspace. Don't keep talking in the Desktop App as well, or the conversation forks. The Desktop App's chat
conversations (the claude.ai kind) are kept on Anthropic's servers, not on your computer, so they can't be imported.
Agents: `gerdr session import claude-desktop`.

To have an agent work in its own git worktree (so two agents on one repository don't step on each other), say so:
"work in a worktree", in the message, or once for good in the repository's AGENTS.md / CLAUDE.md or the agent's memory.
Claude Code uses its own EnterWorktree; Gerdr Agent and Codex get an `enter_worktree` tool from Gerdr, which makes the
worktree in `<repo>/.gerdr/worktrees/<name>` on a new branch from the remote's default branch (Codex: in conversations
started from this version on). Either way the session moves there: the pane header shows its branch, a terminal opened
beside it starts there, and it resumes there. Files git doesn't track (`.env`, `node_modules`) aren't in a worktree;
the agent is told to bring over what it needs.

To keep a project from spending tokens while you're away, right-click it on the rail → **Pause** (`gerdr project pause
<project>`): nothing wakes its agents by itself until you resume it — its panels' schedules and triggers (a board's
secretary handed incoming messages, wait_for timing out, conversations compacted), reports to a coordinator, `gerdr
event watch` and `gerdr wait`. They are held, not dropped, and go when you resume (a restart in between drops what was
held). What you send still goes, and a turn already running carries on. Its square shows a small pause mark.

## keys

Like herdr / tmux: press the prefix `ctrl+b`, release, then:

| key | action | key | action |
|---|---|---|---|
| `v` | split left/right | `-` | split top/bottom |
| `h j k l` / arrows | move between panes | `shift+h/j/k/l` | swap with neighbor |
| `x` | close pane | `z` | zoom / restore |
| `c` | new tab | `n` / `p` | next / previous tab |
| `1`…`9` | go to tab N | `;` | last tab |
| `shift+x` | close tab | `shift+t` | rename tab |
| `shift+n` | new workspace | `w` | switch workspace |
| `g` | session list | `o` | jump to a session waiting on you |
| `u` / `d` | previous / next session needing you | `:` | command palette (also `⌘K`) |
| `t` | terminal | `b` | sidebar |
| `i` | browser on the right | `?` | all shortcuts |

Keys are matched by physical position, so they work with a CJK input method on. Rebind everything in
Settings → Shortcuts. The macOS app adds menu shortcuts: `⌘T` new tab, `⌘1…9` go to the Nth agent under "Active" in the sidebar (hold `⌘` to see the numbers; tabs are `prefix+1…9`), `⌘E` back one step and, pressed again, forward again (the same as `⌘[` then `⌘]`), `⌘D` / `⌘⇧D` duplicate
the focused pane to the right / below (a new session with the same agent, directory and mode, or a terminal in the
same directory).

## the Browser pane

A browser can sit beside the chat: the pane's "⋯" menu → "Browser on the right", or `prefix+i`, then type an address
at the top. Pages an agent opens with `gerdr browser open` come up minimized, a chip in the corner with a blue dot
whenever the page is new or went elsewhere; click it to watch; when it needs you (to sign in or solve a captcha) it docks the page beside the chat, where you click and type
(input methods and paste included). When it closes the page, the pane goes too.

Each project has its own browser (the profile lives in `~/.gerdr/projects/<project>/browser`): a site signed in to
in one project stays signed in there, and other projects don't see it. It is a Chrome Gerdr runs in the background (the
Chrome / Edge / Brave / Chromium installed on the computer), streamed to the pane tile by tile, so it works on a phone
and over remote access too. For an agent to use your everyday, already signed-in Chrome, see the browser extension
below.

## your own Chrome (the browser extension)

The project browser starts signed out. When an agent needs your own accounts (a company back office, sites you use
every day) and you'd rather not sign in again there, install the **Gerdr browser extension** in your everyday Chrome:
Settings → Browser → "Install from the Chrome Web Store"
([store page](https://chromewebstore.google.com/detail/hkooiloghnflaffpkfapfodomgkdpnff)). With Chrome open and
Gerdr running it connects by itself; Settings → Browser shows each connected Chrome and the sites it allowed.

Agents use it when you ask (`gerdr browser open --chrome`). It stays limited:

- the first time an agent needs a site, the extension asks you to allow that one site; the extension's toolbar icon
  lists the allowed sites and removes them;
- it only works in tabs it opened itself, in a window of its own with a blue frame on the page while an agent works; a
  page that leaves the allowed sites stops being controlled;
- it never reads or changes cookies or site storage, and it only talks to Gerdr on the same computer.

Several Chrome profiles? Name each one from the extension's toolbar icon ("Work", "Personal") and tell the agent which
one to use. Privacy: https://gerdr.dev/privacy.

## memory use

- Codex: one shared `codex app-server` process for all sessions (tens of MB).
- Claude Code: one `claude` process per session (hundreds of MB, that's how the CLI works). Sessions idle for 15
  minutes have their process stopped and are `--resume`d on the next message; nothing is lost.
- Gerdr itself: one Go process, no Node.
