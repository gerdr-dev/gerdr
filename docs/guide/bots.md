# Bots: a fixed entry for one kind of work

<sub>[中文](bots.zh-CN.md)</sub>

A bot is a fixed entry for one kind of work. You hand it a thing; it does it the way you described, with the tools
you gave it, and keeps the result in one place. When the secretary gets a message, it also checks whether a bot
takes that kind of thing and, if so, hands it straight over.

## Why bots

With an agent that can talk about anything, why have bots at all? Because of three problems.

**1. You don't know who to give it to.** Say you come across a video that's really well made and want AI to take it
apart. Give it to the secretary, and it makes a task and sends a worker, though the work needs none of the
"in progress → to review" flow. Open a conversation yourself, and you have to pick a folder and think of a name.
When you can't think of one you call it `misc`, and you never find it again.

**2. You explain it again every time.** A conversation opened for the occasion needs the whole explanation each time
(how to analyse it, what to write, where to put it), and it doesn't bring the tools that kind of work needs:
downloading the video, grabbing frames, getting the subtitles.

**3. Results scatter.** The analyses end up across stray conversations and never add up. What's worth having is
looking back in half a year and finding every good work you took apart, in one place.

Bots solve these three:

- **Easy to find, nothing to name.** It's always there; you only drop things into it.
- **Its way of working and its tools are set.** How it works is in its prompt. Its tools come from the agent role it
  runs on, and a role brings its own skills, MCP servers and model.
- **Its results have a home.** Each thing gets its own conversation, and what it makes goes in the bot's folder or in
  the lists of the panel it lives in (the content panel's 收藏夹, say).

## Bots, the secretary and workers

| | What it does | Use it when |
|---|---|---|
| **The secretary** | Receives everything (chats, mail, what you tell it) and decides who gets it | you don't know who should get it |
| **A bot** | Does one kind of thing, the same way every time, and keeps the results in a set place | you know what kind of thing it is |
| **A worker** | Started by the secretary for one specific job; done once it's accepted | code to write, something to deliver or follow up |

One rule is all you need: **if a bot takes it, give it to the bot; otherwise give it to the secretary.**

The secretary is itself a bot, one whose job is routing. So its instructions list every bot and what each takes, and a
message that matches goes straight to that bot, with no task made. The other way round, a bot given something that
isn't its own hands it back to the secretary, never on to a third bot. That way you can always tell where something
went, instead of it passing between bots until nobody can say where it ended up.

## Why bots live in panels

A bot lives in the panel its work belongs to. "收藏并分析" (save and analyse) lives in the content panel: what it takes
apart goes into the collection, next to your articles and numbers. Put it in the Superagent panel, where the secretary
is, and you'd analyse in one panel and look at the results in another.

So the Superagent only receives and routes; the work, and where its results go, belongs to each panel. When you're in
the content panel, you can paste a link into the collection directly, without going through the secretary.

## Two kinds

- **Made in the UI** (Settings → Bots → New bot): give it a name, what it takes, how it works, which panel it lives in
  and which role it runs on, with no code. Each thing handed to it opens a conversation in its folder
  (`~/Gerdr/<project>/Bot/<name>/`). Good for "translate this into English and keep it" or "turn this into meeting
  notes".
- **A panel's own**: the panel takes the work in code and can put the result in its own data and pages. "收藏并分析",
  for example, adds an entry to the collection and starts an analysis conversation. These can only be switched on and
  off; to change how one works, change the skill the panel gives it.

## An example

You message your chat bot: "save and analyse this: https://…"

1. The secretary gets it, matches the content panel's "收藏并分析" and hands it over. The message's history reads
   "handed to 内容 · 收藏并分析".
2. The content panel adds `f3` to the collection and opens an analysis conversation. It downloads the video, grabs key
   frames and gets the subtitles, then writes `拆解.md`: why it works and which techniques you can use in your own
   content.
3. When it's done, a dot appears on the panel's button. The entry is in the collection, and you can keep talking to it.
4. Later, the AI that writes your content can look through these analyses for reference.

## Making and changing one

- **New**: Settings → Bots → New bot, or
  `gerdr bot new --panel <panel> --name … --description … --prompt … [--agent <role>]`.
- **Its own tools**: make a role first (Settings → Agent → Roles) with the skills and MCP servers it should have, then
  pick that role for the bot.
- **Try it**: every bot has "Try it" in Settings, or `gerdr bot send <panel>:<id> "…"`.
- **Switch it off**: the toggle in Settings, or `gerdr bot off <panel>:<id>`. The secretary stops handing it things.
- Or just tell an agent "make a bot that turns meeting recordings into notes"; it uses the commands above.

Under the hood a bot is a panel's intake (`intakes/<id>.json`); the design is in
[docs/dev/INTAKES.md](../dev/INTAKES.md).
