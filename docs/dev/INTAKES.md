# Intakes: handing work to the panel that owns it

`internal/work/intake.go`, `cmd/gerdr/intakecmd.go`, `ctx.intakes`.

## Why

The person has one receiver for everything: the Superagent's secretary, with the triggers for their chats and mail.
Some work belongs to another panel, though: a good video seen in passing should be analysed and kept in the content
panel's 收藏夹, next to the person's articles and numbers, not become a task in the Superagent or a conversation in a
`misc` folder. The person (2026-12-10) first asked for "bots" (fixed entry points with their own skills and MCP, no
naming, easy to find), then saw that such a bot lives with its results, in its own panel, while the secretary stays
the one receiver. What was missing was only a way for the receiver to know which panel takes what.

So an intake is a panel's declaration "I take this kind of work", with a description a router judges by and the
function that takes it. A "bot" is an intake plus the conversations its function starts; the secretary is the
receiver that routes, and itself an intake (`default/superagent:secretary`) other panels hand back to.

## Shape

`intakes/<id>.json` in a panel directory, `user/intakes/<id>.json` over it (the person's copy, `"off": true` to
switch one off), parsed like triggers (`overlayJSON`):

```json
{ "name": "收藏并分析", "description": "…", "fn": "favorites.intake" }
```

Key `<panel key>:<id>` (`default/content:collect`); the last `:` splits it, panel keys have none. The function gets
`{ text, files?, from?: { panel, session?, task?, label? }, intake }` and returns what it did, by convention
`{ summary, session?, folder? }`. Or `prompt` instead of `fn`: a bot (below).

`open` (optional, with `fn`): the panel's function the bot's + in its group calls, `{ intake }` → `{ session }`, an
empty conversation the person talks into. Without it the + only took a line for `fn`, and the person asked why talking
to a bot was so bare next to a chat (2026-12-11): a real conversation has the model, the mode and attachments. Its
agent then does what `fn` would (the content panel's gets a `favorite_add` tool to file what the person sends).

- Listing reads files only (`Runner.Intakes`, every project's panels), so `gerdr panel intakes` works without the
  server. A broken file hides that panel's intakes and is reported (stderr, `errs`), the others still listed.
- Passing on is a plain function run (`Runner.Run`, the `gerdr panel run` path): no queue, nothing kept running. From
  a panel `ctx.intakes.send` fills `from.panel` with the caller; from the CLI the session id, `--from-task`, `--from`
  and the panel that ran the command (`GERDR_PANEL`) go in `from`.

## Bots: an intake without code

The person wanted to make a bot in the UI. A function is code, so an intake may have `prompt` instead of `fn`
(exactly one, like triggers): `{ name, description, prompt, agent?, cwd? }` (`internal/work/bot.go`). Handing it
something opens a conversation (`Host.StartSession`) whose system text is the bot's prompt (the panel's
`user/bots/<id>.md`, rewritten when the bot is saved and re-read whenever the agent starts, so changing a bot
changes its conversations; `OpenBot` opens an empty one for a panel list's +), the text and where it came from as
the first message, on `agent` (a role: its own prompt, skills, MCP — how a bot gets tools of its own), in `cwd` or the bot's
own artifacts folder `~/Gerdr/<project>/Bot/<name>`, tagged `bot=<key>`. It is started as its panel's own conversation (`StartSession` with the panel key): it gets that panel's skills on top of its role's — a panel's skills are the shared way of working of everyone in it, the bot's prompt and role are its own — and shows in that panel's conversation list. It needs the server, so the CLI hands a
prompt bot over through `POST /api/bots/send`.

A bot's conversations behave as the Superagent secretary's chats, by one implementation in Gerdr for every bot (the
person, 2026-12-11: the secretary is a bot, so 「一样的代码，一样的结果」, one thing to maintain). The panel's list
shows each bot as a group (core `BotGroups`): every conversation of it not closed, one nothing was said in yet only
while it has a pane, running first then the most recently active, quiet for a week folded under 更早. + reuses an
empty one (`OpenBot`). Closing one — its ×, ⌘W, the menu's 关闭这条对话 — tags it `botClosed` and stops its agent
(`CloseBotChat`, `POST /api/bots/close`, `gerdr bot close`): out of the group, the conversation kept. 更换 agent in
its menus (`POST /api/bots/switch`, `gerdr bot switch`) carries it on in a new conversation with the same instructions
and tags (hub continueFrom, or fresh when nothing was said), the old one closed. The menu items are Gerdr's
(`setGerdrCodeMenu`), before the panel's; the close is in `hostedClose`.

A bot may have a main conversation (`"main": true`, or for a panel intake the name of a function `file.export` that
opens it and returns `{ session }`). The person asked why the secretary alone could be talked to by its row and had a
gear (2026-12-11); the answer was to make that a bot property, the secretary only one bot with it on. Clicking the
group's row opens it (`MainBotChat`, `POST /api/bots/main`, `gerdr bot main`): the conversation tagged
`botMain=1` with the bot's key, started (prompt bot) or asked of the function the first time. It is never listed under
the group, never reused by + and never closed. The row (core `BotGroup`, which a panel can draw itself with its own
badge and title, as Superagent does for the secretary) has a gear only when the bot says where it goes: `"settings":
"panel"` (its panel's settings: the panel drawing the row says how to open them with `onSettings`, else the panel's
page), `"bot"` (Settings → Bots with it in front), or nothing (no gear, the default). The person chose this
(2026-12-11) over the panel deciding it in its code: then every panel with a bot of its own would write the same
special case again. The secretary's is panel: its agent, model and the like are the panel's settings.

A bot is also the last layer of skills and MCP (global → project → bot; the person, 2026-12-11, after asking for "the
joke bot with a skill of its own" while roles, projects and the global settings each managed skills their own way).
Each layer does the same two things: has its own (skills: a folder given as a skill root; MCP servers: `ext.Layer.MCP`,
given whatever the source or the agent says, over a same-named one) and switches off by name what the layers above
give. A bot's is in its panel's `user/bots/<id>/` (`skills/`, `layer.json`; `work/botlayer.go`), so a panel's own
intake has one too and panel updates leave it alone. Sessions get it through their `bot` tag: the hub puts it in
`_meta` (`agentwire.BotKey`), `ext.Manager.ForSession` merges project and bot, `sessionSkills` adds the folder first.
Agents (the old "roles") no longer pick skills / MCP: they say who runs. Their old lists still apply; the UI only
offers to clear them. Settings → Bots → Skills & MCP (the project's dialog, `ProjectExtDialog`, kind botExt),
`/api/bots/layer`, `/api/bots/skills`, `gerdr skill / mcp … --bot`.

A panel can ship its bots' own skills and MCP servers (the person, 2026-12-12: a panel carrying a bot with skills of
its own): `bots/<id>/skills/` and `bots/<id>/mcp.json` in the panel, updated with it. The person's own (user/bots/<id>/)
come first and replace one of the same name; a shipped server is switched off by the bot's disabledMcp (a shipped
skill can't be, like a panel's skills: replace it). Memory isn't shipped: it is what each install's person teaches
the bot; what every install should start with is a skill. `work.Runner.ShippedBotDir`, `sessionSkills`, the `shipped`
lists of `/api/bots/skills` / `/api/bots/layer` and `gerdr skill / mcp list --bot`.

A bot also has its own memory (the person, 2026-12-12, "BOT 有自己的记忆吗？"; all the layers: docs/dev/MEMORY.md): its panel's `user/bots/<id>/memory`, the
project memory's format, its index put into every conversation tagged with the bot whatever agent runs it, after the
project's (`ext.Manager.BotMemory`, `agentwire.botMemoryText`). It holds how this kind of work should be done, which
the project's memory, shared by all its conversations, shouldn't. Edited in Settings → Memory (agent "bot") and the
bot dialog's Memory tab (`memstore.Roots.Bots`, filled by the server from the intakes); `gerdr bot memory <key>`. An
intake with `"ownMemory": true` gets none: its panel keeps that bot's memory itself. The Superagent's secretary does,
with the panel's long- and mid-term memory; the person chose to leave it there for now rather than give it two.
(Superseded the same day: the Superagent's rules for all its work became its panel memory, and the secretary a bot
memory like any other.)

Made in Settings → Bots (`server/botsapi.go`) or `gerdr bot new`; saved as the chosen panel's
`user/intakes/<id>.json`, so it is the person's (`own`) and survives panel updates. Only own bots are edited or
removed; a panel's shipped intake is only switched off (`user/intakes/<id>.json` with `"off": true`).

## Rules worth keeping

- Only the receiver routes. A panel given work that isn't its own hands it back to the receiver's intake, never
  sideways to a third panel: work circling between panels is invisible to the person.
- The description is the whole contract a router sees. Write it like a skill's description.
- Intakes are mechanism; what a panel does with the work (where it files it, which skill its conversation reads) is
  the panel's own code and prose.
