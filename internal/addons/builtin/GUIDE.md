# Writing Gerdr add-ons

An add-on changes Gerdr itself: a button on the rail and the panel it opens, the names of tabs and panes, a button in the composer, the
line under each turn, commands and keys, a process that keeps running. It is a folder of TypeScript; Gerdr compiles it
on save (no Node, no build step) and runs it in the page.

Add-ons are not Claude Code or Codex plugins. Those extend the agent (skills, MCP, hooks on its tool calls) and run
inside one agent process; an add-on extends the window around all of them, every session and every agent at once.

This guide is installed as `~/.gerdr/addons/GUIDE.md` next to `gerdr.d.ts`, the exact API with a comment on every
call. Both are rewritten on every Gerdr start: read them, don't edit them. Working examples:
https://github.com/gerdr-dev/gerdr-addon (each folder there is one add-on).

## Quick start

```
~/.gerdr/addons/hello/
  addon.json   {"name": "Hello", "version": "1.0.0", "description": "Says hello"}
  index.tsx
```

```tsx
/// <reference path="../gerdr.d.ts" />
export default defineAddon({
  setup(g) {
    const off = g.command({ id: "hello.say", title: "Say hello", key: "prefix+y", run: () => g.notify("hello") });
    return off; // called when the add-on unloads (edited, switched off, removed)
  },
});
```

Save, and it is live in every open window. Settings → Add-ons → Installed lists it: loaded, or the error that stopped
it (a compile error with file and line, or what `setup` threw). An add-on can't take the UI down: every hook it
registers runs in a try/catch, every component it draws in its own error boundary.

- One folder per add-on; the folder name is its id. A folder whose name starts with `_` isn't loaded.
- The entry is `index.ts` / `index.tsx` / `index.js`, or what `"main"` names. It may import other files of the folder
  (`import { x } from "./lib"`); everything is bundled into one module. npm packages can't be imported: React, Gerdr's
  components and icons come through `g` instead.
- `setup(g)` runs once per load. Return a function (or call the `Dispose` each registration returns) to clean up
  timers and listeners you made yourself; registrations made through `g` are removed for you on unload.

## addon.json

All fields optional; a store only lists folders that have one.

A store (the repository holding the add-on folders) may put a `store.json` at its root to group and order them in
the store, as its maintainer wants them shown; without it the store is one list by id:

```json
{"categories": [
  {"id": "messages", "name": "消息来源", "i18n": {"en": {"name": "Message sources"}}, "addons": ["slack-me", "email"]},
  {"id": "voice", "name": "语音", "i18n": {"en": {"name": "Voice"}}, "addons": ["voice"]}
]}
```

Add-ons it doesn't list show last, under "Other". `gerdr addon store` prints each add-on's category.

| field | |
|---|---|
| `name` | Shown in Settings and the store. Defaults to the folder name. |
| `version` | Shown next to the name. Updates are detected by content, not by this, but bump it anyway. |
| `description` | One or two sentences under the name. |
| `icon` | A file of the folder (svg / png), shown square at 36px. |
| `screenshots` | Files of the folder, shown as thumbnails in the store (click opens a lightbox). Ship at least one. |
| `main` | The UI half's entry, when it isn't `index.*`. |
| `panels` | Project panels included in this package. See [Project panels](#project-panels). |
| `minGerdr` | The oldest Gerdr it runs on (`"0.2.112"`). An older one doesn't install it and keeps the copy it has. |
| `platforms` | Optional allowed host targets such as `["darwin-arm64", "darwin-amd64"]` (Go OS and architecture). |
| `commandDependencies` | CLI tools to resolve from PATH or a verified download. See [Command dependencies](#command-dependencies). |
| `requires` | Relative paths of packaged files that must exist before installation. |
| `settings` | A form in Settings → Add-ons; see [Settings](#settings). |
| `service` | A process the backend keeps running; see [Services](#services). |
| `pending` | `true`: the UI half may read and answer what agents wait on the person for (`g.sessions.pending` / `answer`); see [Answering for the person](#answering-for-the-person). |
| `i18n` | The texts above in other languages; see [Languages](#languages). |

Gerdr reads `addon.json` leniently: a misspelled field is dropped, an unknown setting type becomes a text box, an i18n
entry for a key that isn't there is never used, and none of it is an error. After every change to it run
`gerdr addon check <id>` (or `gerdr addon check ./folder`): it lists each such mistake with where it is, and exits 1
while there are any.

## Languages

Gerdr's interface is in Chinese or English (Settings → General → Language; it follows the system by default). Write the
fields of `addon.json` in one language, the base, and give the others under `i18n`, by locale. Anything left out keeps
the base text:

```json
{
  "name": "Pixel Clawd",
  "description": "Replaces the working dots with a pixel crab.",
  "settings": [
    { "key": "size", "title": "Size", "type": "select", "default": "small",
      "options": [{ "value": "small", "label": "Small" }, { "value": "medium", "label": "Medium" }] }
  ],
  "i18n": {
    "zh": {
      "name": "像素 Clawd",
      "description": "把运行中的点点换成像素小螃蟹。",
      "settings": { "size": { "title": "尺寸", "options": { "small": "小", "medium": "中" } } }
    }
  }
}
```

A setting's entry can have `title`, `description`, `unit` and `options` (label by the option's value); `"emits"` gives
your emitted events' `title` / `description` by kind (`"emits": { "dm": { "title": "Slack DM" } }`), which panels list
in the reader's language; `"texts"` is your dictionary (`{ "myaddon.sent": "Sent to {to}" }`) for text your service
stores for people as a key and variables, shown in each device's language. The store shows
`README.<locale>.md` (`README.zh.md`) in that language instead of `README.md`. In code, `g.locale()` is `"zh"` or
`"en"`: pick the texts your components draw from it.

## What `g` can do

### Rename things

```ts
g.tabLabel((tab, { index, label }) => `${index + 1}. ${label}`);
g.paneTitle((pane, { label }) => (pane.session?.status === "running" ? `⏳ ${label}` : label));
g.workspaceLabel((ws, { label }) => label.toUpperCase());
g.sessionTitle(async (session, ctx) => (ctx.turn % 5 === 0 ? await ctx.summarize("…") : undefined));
```

Return a string to change it, `undefined` to leave it. Several add-ons chain in folder-name order (`label` is what the
previous one gave).

### Commands and keys

`g.command({ id, title, key?, run })` adds a command to the palette (prefix+:) and, with `key`, a shortcut
(`"prefix+a"`, `"ctrl+alt+p"`). A built-in key wins over an add-on's on a clash. `key` is only the default: every
command is also a row of Settings → Shortcuts (group "Add-ons"), where the person rebinds it. To offer that in your own
settings too, draw `<g.ui.Shortcut command="my.id" />` in the settings slot: the same row, the same stored keys.

A command with `release` is held (push to talk): `run` when its key goes down, `release` when it comes up or the
window loses focus. Its key may be one modifier alone, by side (`"altright"` = right Option / right Alt, `"controlright"`,
`"shiftleft"`…): it starts after the key is held by itself for 200ms, so combinations with it still work.

```ts
g.command({ id: "voice.talk", title: "Hold to talk", key: "altright", run: start, release: stop });
```

### Events and actions

```ts
g.on("turnEnd", (e) => { if (!e.visible) g.notify(`${e.session.title} finished`, { system: true }); });
g.on("needsInput", (e) => …);    // a permission or a question is waiting
g.on("sessionCreated", (e) => …);
g.on("focusChanged", (e) => …);
g.on("turn", (t) => …);          // a turn ended, with its facts (see g.turns)
```

`g.state()` is a read-only snapshot of workspaces, tabs, panes and sessions. `g.actions` does things: `newTab`,
`duplicateTab`, `split`, `focusPane`, `renameTab`, `renameWorkspace`, `send(sessionId, text)` (sends a message),
`insertText(sessionId, text)` (types into its composer at the caret, without sending), `runCommand`. `g.notify(text, { level, system, sticky, id })`
shows a toast or a system notification.

### Draw

Name the file `.tsx` and write JSX. Hooks come from `g.React` (the React that mounts your components: never import
your own). `g.ui` has Gerdr's building blocks (`Button`, `Popover`, `Tooltip`, `Switch`, `cn`), `g.icons` every
lucide icon (`<g.icons.Timer className="size-3.5" />`). On a phone, a sideways swipe turns the overview's pages; an element whose
own gesture is sideways (a slider, swipe to send) puts `data-no-swipe` on itself and the pager leaves it alone.

| where | call | gets |
|---|---|---|
| A block of your panel, opened from your add-on's own button on the rail | `g.slot("panel", Component, { order, id, title, icon, tallIcon, iconHeight, open, click })` | no props |
| A whole button of your own on the rail: its look, state, click, hover, popup are all yours (a switch, a menu) | `g.slot("railButton", Component, { order, id })` | `{ width, height, className }`: see below |
| A sprite: a small picture the user can use as the working indicator (Settings → General) or as an agent's icon | `g.slot("sprite", Component, { id, title })` | `{ state, width, height }` |
| The app's root, always mounted, no space taken | `g.slot("overlay", Component)` | no props |
| Every pane's title bar | `g.slot("paneTitle", Component)` | `{ pane, tab }` |
| The working indicator (the dots before "Pondering…", a 20px row), drawn your own way; the user picks which one draws. Only a picture? Make it a sprite | `g.slot("loader", Component)` | `{ paused, className, fallback }` (`fallback`: gerdr's own dots) |
| The composer's bottom bar | `g.composerAction({ id, title, icon, run })` | `run(ctx)`: `ctx.text`, `ctx.selection` (the caret), `ctx.insert()` (at the caret), `ctx.setText(text, caret?, pending?)` (pending: a stretch still changing, drawn grey; `look: "cancel"` strikes it through) |
| The composer's `/` menu | `g.slashCommand({ name, description, run })` | `/name` is run by Gerdr when picked or sent alone, never sent to the agent; `run(ctx)` gets the same ctx as a composer action. Gerdr's own commands win a name clash. Good for a switch whose button can be hidden |
| Right-click menu (desktop and Android App) | `g.contextMenu({ id, title, when, run })` | `{ selection, sessionId }` |
| The line under each finished turn | `g.turnStat(fn)` | `fn(info)` returns `{ className, title, after }` |
| A fenced code block of a language (```plantuml), in replies and .md files | `g.codeBlock(lang, Component)` | `{ code, lang }`: see [Drawing code blocks](#drawing-code-blocks) |
| How Markdown is parsed / drawn (math, CJK, highlighting) | `g.markdownPlugins(fn)` | `fn(markdown)` returns streamdown plugins |
| Your add-on's settings, laid out your way (Settings → Add-ons → 设置) | `g.slot("settings", Component)` | `{ Field, values, set }`: see [Your own settings layout](#your-own-settings-layout) |
| A button on each message (read aloud, translate…) | `g.messageAction({ id, title, icon, when, run })` | `run(msg, ctx)`: see [Buttons on a message](#buttons-on-a-message) |

```tsx
export default defineAddon({
  setup(g) {
    const { useState, useEffect } = g.React;
    function Clock() {
      const [now, setNow] = useState(Date.now());
      useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
      return <div className="px-3.5 py-1 text-[11px] text-muted-foreground">{new Date(now).toLocaleTimeString()}</div>;
    }
    return g.slot("panel", Clock);
  },
});
```

`g.ui` also has `Dialog` / `DialogContent` / `DialogHeader` / `DialogTitle` / `DialogDescription` / `DialogFooter` /
`DialogClose`. To open one from a command, draw it in the `"overlay"` slot (the panel is hidden while closed, and on a phone
only there while the drawer is open) and keep the open flag outside the component, so `run()` can set it:

```tsx
let open = false;
const subs = new Set<() => void>();
const setOpen = (v: boolean) => { open = v; subs.forEach((f) => f()); };
function Details() {
  const [, rerender] = g.React.useState(0);
  g.React.useEffect(() => { const f = () => rerender((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return (
    <g.ui.Dialog open={open} onOpenChange={setOpen}>
      <g.ui.DialogContent>…</g.ui.DialogContent>
    </g.ui.Dialog>
  );
}
g.slot("overlay", Details);
g.command({ id: "x.details", title: "Show details", run: () => setOpen(true) });
```

For a drawer, `g.ui.Sheet` / `SheetContent` (`side="right"` by default, also `left` / `top` / `bottom`) /
`SheetHeader` / `SheetTitle` / `SheetDescription` / `SheetFooter` / `SheetClose` work the same way and slide in from
the edge; widen it with `<SheetContent className="sm:max-w-md">`. For a one-line message, `g.notify` is enough.

Rules that keep it looking like Gerdr:

- Style with Tailwind classes; they work as written, nothing to configure.
- No literal colors. Use the theme's tokens so light and dark both work: `text-muted-foreground`, `bg-muted`,
  `bg-accent`, `border`, `text-brand` / `bg-brand`, `text-ok`, `text-warn`, `text-bad` (and `/10`-style opacity:
  `bg-warn/10`).
- Sizes follow the surroundings: 11–12px text in panel blocks and under turns, 13px in dialogs.
- Panel blocks: give yours horizontal padding only (`px-1.5`); the panel pads above and below once for all of them.
- Your add-on gets one rail button; its blocks stack in its panel. `icon` is a lucide name or a component drawn in a
  `{ width, height }` box (32×20 on the rail, 28×16 on a phone, clipped): live data belongs there (quota rings, a
  count), still, in theme tokens. Need more room? `tallIcon: true` makes your button two cells tall, its box 32×72
  (24×24 on a phone); `iconHeight: <px>` sets the box's height yourself (20–152), so a button with one ring per
  account stays one cell for one account and grows with more (register the block again when the number changes). Without an icon the button shows your addon.json icon. A click on the button toggles the
  panel; give `click: () => …` to have it do something else (open your details dialog) while hover still shows
  the panel. The panel closes after your click unless it returns `false` (`click: () => false`: a click that does
  nothing; or change what the open panel shows and return `false` to keep it up).
- Want other add-ons' blocks behind the same button as yours (today's numbers next to two quota meters)? Copy their
  code into your add-on (add-ons are small) and tell the user to turn the originals off. Gerdr has no grouping on
  purpose: one add-on can line the rows up and draw one icon from all of the data, a grouping setting couldn't.
- `"railButton"` is for buttons that aren't "open my panel": a switch with its own on / off look, a menu, a popup of
  your own. Gerdr draws nothing around it and handles no click. It gets the one fixed side of its place: `width` on
  the rail (a column, 36: the height is yours, a square button is `height = width`), `height` in the phone drawer's
  bottom row (a row, 28: the width is yours); the other is undefined. `className` is Gerdr's button colours and hover
  without a size; add yours and your state, for example
  `<button style={{ width: width ?? height, height: height ?? width }} className={g.ui.cn(className, on && "bg-accent")}>`.
  A popup is a `g.ui.Popover` you open yourself, on click or on hover.
- A sprite (`g.slot("sprite")`) gets its box as `width` × `height`: 24×16 in the working indicator (`state`
  "working" / "waiting") and as small as 14×14 as an agent's icon (`state` "idle": keep it
  still, those are always in sight). Draw it to fit — at 14px a simpler version may read better — text 10px or more, red (`bg-bad` / `text-bad`) only for a warning. One picture per registration (`id`,
  `title`): the user may want a different one in each place.
- A phone has no hover: don't hide what matters in a `title` tooltip.
- `g.turnStat`'s `fn` runs on every render of the line and every 30s: keep it cheap. `info.latest` marks the newest
  turn, `info.now` is the time to compare against.

#When sending a user message, `g.actions.send(sessionId, text, { markSource: true })` records the add-on ID as
message metadata. `g.sessions.voiceReplies?.(sessionId, receive)` streams transient progress, waiting, and turn-end
events, alongside explicit `voice_reply` tool updates. Subscribe while a call is attached and dispose on hangup.
`g.sessions.voiceTurn?.(sessionId, { role, text, turn, call })` puts each line of the call into the conversation as
it is said (a bubble, no turn of its own); the lines go to the agent with the next message. Add `partial: true`
while a line is still being said (throttled, a few times a second) for live captions, then send it finished; only use
partial lines when the answer says `partial: true` (an older Gerdr doesn't know them). When the call passes a
request on, send it with `{ fold: "…", inPlace: true }` so it shows as one line right under the bubbles that hold its
words (inPlace: not queued at the bottom while the agent works).

## Drawing code blocks

`g.codeBlock("dot", Component)` (or a list of languages) draws every ```dot block in replies and in `.md` files the
viewer opens with your component, which gets `{ code, lang }`. Gerdr draws ```mermaid diagrams and `$$…$$` math itself;
registering `mermaid` replaces its drawing.

- A reply streams in: the block is drawn again each time its text grows, so `code` may be half a diagram. Draw after
  it has stopped changing for a moment (Gerdr waits 300ms for mermaid), and keep what you drew per `code` in a Map
  outside the component: a long chat unmounts rows scrolled away and mounts them again.
- npm packages can't be imported, but a library can be loaded when the first block needs it, through Gerdr's copy of
  esm.sh (cached on this machine): put the URL in a variable so the bundler leaves it alone, and load it once.

```tsx
let viz: Promise<any> | undefined;
const loadViz = () => (viz ??= import(new URL("/_esm/@viz-js/viz@3.11.0", location.origin).href).then((m) => m.instance()));
g.codeBlock("dot", ({ code }) => {
  const [svg, setSvg] = g.React.useState("");
  g.React.useEffect(() => {
    const t = setTimeout(() => loadViz().then((v) => setSvg(v.renderSVGElement(code).outerHTML)).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [code]);
  return svg ? <div className="my-4 overflow-x-auto" dangerouslySetInnerHTML={{ __html: svg }} /> : <pre className="my-4 text-xs">{code}</pre>;
});
```

`g.markdownPlugins(fn)` is the lower level: streamdown's own plugins (`math`, `cjk`, `code`, `renderers`), for what
isn't a fenced block. `fn(markdown)` runs on every render: return the same objects each time, made once.

### Buttons on a message

`g.messageAction({ id, title, icon, when, run })` puts a button on each message: beside the person's bubble, at the
end of a reply's time line. What it does is yours: read it aloud, translate it, send it somewhere. `run(msg, ctx)`
gets `msg.markdown` (as written), `msg.text` (plain words: what to read aloud), `msg.final` (the same two for a
reply's answer only: its last stretch of text, after its last tool call, without what it said along the way),
`msg.role`, `msg.sessionId`. Gerdr
shows a spinner while `run`'s promise is pending; a second tap aborts `ctx.signal`, so stop your request then. With
several actions installed they sit behind a "⋯" on each message.

Sound goes through `g.audio.play(clips, { signal })`: one player for every add-on, so a new sound ends the last one.
A video or audio the user starts in the page ends it too, and with a `signal` it pauses theirs (without: a chime over it).
Pass `ctx.signal` and the button shows a stop square while it plays. `clips` is one clip (Blob / bytes / URL) or an
async generator of clips: Gerdr asks for the next as soon as one starts playing, so a long text starts at once.

```ts
// Read aloud with a cloud TTS that answers with audio (binary: true, or the bytes get mangled into text)
async function* speech(text: string) {
  for (const piece of text.split(/(?<=[。！？.!?])\s*/).filter(Boolean)) {
    const r = await g.fetch("https://api.example.com/tts", { method: "POST", body: { text: piece }, binary: true });
    if (!r.ok) throw new Error(`TTS ${r.status}`);
    yield r.blob();
  }
}
g.messageAction({
  id: "read",
  title: "朗读",
  icon: "Volume2",
  run: (msg, ctx) => g.audio.play(speech(msg.text), { signal: ctx.signal }),
});
```

To show where the reading is, mark it: `ctx.highlight(text)` marks that stretch of the message on screen until the
next call or the end of `run` (matched on letters and digits, so give it the words of `msg.text`), and
`g.audio.play(…, { onClip })` says when each clip starts:

```ts
run: (msg, ctx) => {
  const paras = msg.final.text.split("\n").filter((p) => p.trim());
  return g.audio.play(speechOf(paras), { signal: ctx.signal, onClip: (i) => ctx.highlight(paras[i]) });
},
```

`ctx.onPick(paras, (i) => …)` makes those stretches clickable while `run` lasts, so a tap on a paragraph can jump the
reading there (start a new `g.audio.play` from it: it ends the one playing).

`g.fetch` gives up after 30s: cut long text into pieces, as above. A sound not started by a tap (a turn ending) may be
refused by the browser; from `run` it always plays.

### Recolor

`g.theme({ light, dark })` overrides the theme's tokens themselves (the ones above, plus `background`, `foreground`,
`border`, `ring`…; the full list is `ThemeToken` in gerdr.d.ts), so everything drawn with them follows: user bubbles,
buttons, links. Give each mode its own value, or derive the dark one with a relative color. Pass a function to follow
a setting; it is called again when settings change:

```ts
g.theme(() => {
  const c = g.settings.get<string>("color"); // a "color" setting: "#e5569b"
  return { light: { brand: c }, dark: { brand: `oklch(from ${c} calc(l + 0.1) c h)` } };
});
```

Unloading the add-on puts Gerdr's colors back. Don't reach for `document.documentElement.style` instead: it misses
the light / dark switch and outlives the add-on.

### Data

| call | what |
|---|---|
| `g.state()` | Workspaces, tabs, panes, sessions (status, agent, title, cwd). |
| `g.usage(force?)` | The Claude Code / Codex quotas, as `/usage` shows them. |
| `g.turns({ since, until? })` | Every turn that ended in the range (unix ms), oldest first: session, agent, stop reason, whether the agent started it itself, duration, tokens, cost (USD; only Claude Code reports money). Gerdr keeps no daily totals: add them up yourself. |
| `g.settings.get(key)` | This add-on's [settings](#settings). |
| `g.storage.get/set` | Small private storage, kept in this browser / App (not shared between devices). A cache: store `{ at: Date.now(), data }` and refetch when it's older than you like. |
| `g.fetch(url, init)` | An HTTP request made by Gerdr's backend, so the API needs no CORS. The only way out: the page's own `fetch` is limited to Gerdr itself (CSP `connect-src 'self'`), CORS or not. Resolves `{ ok, status, headers, text, json(), bytes(), blob() }`; a non-string `body` goes as JSON, a `Blob` / `ArrayBuffer` / `Uint8Array` as those bytes (recorded audio to a speech-to-text API). `binary: true` for an answer that isn't text (audio, images). |
| `g.socket(url, { headers })` | A WebSocket (`ws(s)://`) opened by Gerdr's backend with your headers (a key), for streaming APIs: speech-to-text returning words as they're said, realtime models. Resolves a normal `WebSocket`; messages pass as they are. |

In the phone Apps (Android, iOS), `g.fetch` and `g.socket` go from the phone straight to the service, not through the computer
(remotely that detour is phone → relay → computer → service, slow for streaming). Local and private addresses
(`localhost`, `192.168.…`, `.local`, a bare host name), and any host the phone can't reach at all (a company host
behind the computer's VPN), still go through the computer by themselves. Nothing to change in an add-on.
| `g.llm.complete({ model?, system?, prompt })` | One call to a model the person configured in Gerdr (Settings → Models), made by the backend: no key of your own, no tools, thinking off. `g.llm.models()` lists them as `provider/model`. For quick jobs: fixing a transcript, a summary, a title. |
| `g.sessions.reply(id)` | What the agent answered to the last message sent to it, as text: `text` all of it, `final` its last stretch (what it said once the work was done). Read it on `g.on("turnEnd")`: speak it, forward it. |
| `g.asset(path)` | A URL for a file of the add-on's folder: `<img src={g.asset("logo.png")} />`, `new Audio(g.asset("done.wav"))`. |

#### Calls

A live call (voice over WebRTC or a realtime socket) stops the moment the phone locks unless the App is told about it:
Android pauses a page in the background and lets an app record there only from a "call in progress" service. Tell it
with `g.call.begin` once the call connects, and end it however the call ends:

```tsx
const end = g.call.begin({ title: "Voice call", onHangUp: () => hangUp() }); // when connected
// …on hang-up, a dropped line, a failure:
end(); // safe to call twice
```

In the Android App the call then goes on in the background and with the screen locked, a notification shows it
(tapping it opens the App; its hang-up button calls `onHangUp`, which should hang up the way your own button does),
and the screen stays on while the App shows. Begin while the person is in the App (they just dialled): Android 14+
won't start it from the background. Everywhere else it does nothing, so call it unconditionally.

### Settings

Declare them and Gerdr draws the form (Settings → Add-ons → your add-on → 设置) and stores the values, the same on
every device. The types below are all there is, on purpose: what they don't cover is built from them in
[your own settings layout](#your-own-settings-layout) — fields shown only when another is set, and "pick from a
list or type your own" as a `select` with a `"custom"` option plus a `string` drawn only while it's picked:

```json
"settings": [
  { "key": "ttlMinutes", "title": "缓存时长", "type": "number", "default": 60, "min": 1, "max": 1440, "unit": "分钟",
    "description": "Shown under the field." },
  { "key": "sound", "title": "提示音", "type": "boolean", "default": true },
  { "key": "style", "title": "样式", "type": "select", "default": "dot",
    "options": [{ "value": "dot", "label": "圆点" }, { "value": "text", "label": "文字" }] },
  { "key": "prefix", "title": "前缀", "type": "string", "default": "" },
  { "key": "phrases", "title": "短语", "type": "text", "default": "谢谢\n继续" },
  { "key": "color", "title": "颜色", "type": "color", "default": "#e5569b" },
  { "key": "token", "title": "令牌", "type": "secret", "default": "" }
]
```

Read with `g.settings.get<number>("ttlMinutes")` (the default until changed), at the moment you need it rather than
once in `setup`: a change applies at once, without reloading the add-on. `g.settings.set(key, value)` saves one from code, as the form
would.

Use `g.settings.open?.()` from a button to open Settings → Add-ons with this add-on's form expanded.

What has to follow a setting rather than read it when needed (a rail button only while a switch is on, a timer's
interval) re-runs on `g.settings.onChange(fn)`: called whenever a value changes, wherever it was changed, and when the
project on screen changes for per-project settings. It isn't told which one: read them again.

```tsx
let off: (() => void) | null = null;
const sync = () => {
  const on = g.settings.get<boolean>("rail");
  if (on && !off) off = g.slot("panel", Block, { title: "…" });
  else if (!on && off) { off(); off = null; }
};
sync();
return g.settings.onChange?.(sync);      // older Gerdr has no onChange: poll there if it matters
```

A setting with `"scope": "project"` has one value per Gerdr project instead of one for all, for what belongs to a
project's context (the live voice add-on keeps its memory of the caller this way: a work project and a personal one
each remember their own). The form shows and saves the value of the project on screen, marked with its name;
`g.settings.get` reads that project's too, `g.settings.forSession?.(sessionId)` the project of a conversation (the one
a call goes to), and `gerdr addon config <id> key=value` writes the project the agent works in (`--project` to pick
one). A value set before the setting was per project stays every project's until one sets its own. Services get only
the shared values.

A `text` is a string of several lines, edited in a box under its title (a list, a table you parse yourself).

A `secret` is a string the form keeps masked (an eye button shows it) — for API tokens and keys. Only the display
differs: it is stored like any other setting (`~/.gerdr/addons-state.json`, not the add-on folder) and
`g.settings.get<string>("token")` returns it in the clear.

A `select`'s choices can come from what is installed instead of being listed: `optionsFrom` with an event pattern
offers the sources whose add-ons declare a matching event in their `emits` (`"reply": true`: only those that take
answers). The value is the source (`"slack"`), the label the add-on's name. Gerdr works them out each time, so a chat
add-on installed later shows up by itself:

```json
{ "key": "chat", "title": "发到哪个聊天", "type": "select", "required": true,
  "optionsFrom": { "events": "*/dm", "reply": true } }
```

`"required": true` (any select) means there is no empty choice: until one is picked, or when the picked one is gone
(its add-on removed), the value is the first option — `g.settings.get` and a service's settings line say the same.
With no option at all the field is disabled and the value is missing: say in `description` what to install.

An `icon` is a string picked from the same icons as an agent's: Gerdr's glyphs, line icons and brand logos, and the sprites other
add-ons brought (`"sprite:<key>"`), so a picture pack installed later shows up by itself. Its `default` is usually a
lucide name (`"Coffee"`). Draw the value with `<g.ui.Icon icon={g.settings.get("on")} className="size-4" />`, which
handles every kind; `state="working"` makes a sprite move (its own animation; the default `"idle"` is still):

```json
{ "key": "on", "title": "开着时的图标", "type": "icon", "default": "Coffee" }
```

A `link` has no value: it is a button that opens a page, such as your add-on's control panel, shown in the form with
the other settings. An add-on may have several:

```json
{ "key": "panel", "title": "控制面板", "type": "link", "label": "打开", "url": "https://example.com/dashboard" }
```

An `action` has no value either: a button that runs your `g.settings.onAction(key, run)` handler, so the person can
check what they just set without leaving the form ("试听" for a voice, "测试连接" for a token). The button spins
while `run`'s promise is pending, and reads "停止" once sound played with `{ signal }` starts; tapping it aborts
`ctx.signal`. A throw shows as an error toast:

```json
{ "key": "preview", "title": "试听", "type": "action", "label": "播放" }
```

```ts
g.settings.onAction("preview", ({ signal }) => g.audio.play(speech("你好，这是试听。"), { signal }));
```

#### Your own settings layout

The generated form lists every setting in order. When that stops fitting — a provider picker where each provider has
its own key and options, so only the picked one's fields should show — draw the form yourself with the `"settings"`
slot. Keep declaring every setting in `addon.json` (gerdr still stores them, applies defaults, masks secrets, hands
them to your service, translates their titles); your component only decides which show, in what order, with what
around them. Draw each with `Field`, the generated form's own row, so every add-on's settings look alike:

```tsx
g.slot("settings", ({ Field, values }) => (
  <div className="space-y-2.5">
    <Field name="provider" />
    {values.provider === "azure" ? (
      <>
        <Field name="azureKey" />
        <Field name="azureRegion" />
      </>
    ) : (
      <Field name="apiKey" />
    )}
    <Field name="preview" />
  </div>
));
```

`values` holds every setting's current value (the default until changed) and the component re-renders when one
changes; `set(key, value)` (or `g.settings.set`) saves one for a control of your own (null: back to the default).
While the add-on is switched off, or if your component throws, the generated form shows instead, so the settings stay
reachable. The component lives in the UI half, so it needs a `.tsx` entry (or `g.React.createElement`).

When only your [service](#services) knows the address (a port it picked), leave `url` out and report it from the
service: `{"type":"status","text":"…","links":{"panel":"http://127.0.0.1:7858"}}`. The button is disabled until there
is an address, and while the service isn't running.

### Services

UI code runs in every open window (the App, a browser, the phone) and in none while no window is open. Work that has
to exist exactly once and keep running (holding a Bluetooth device, polling something) goes in a service: a process
Gerdr's backend starts, restarts when it dies (backing off to a minute) and stops when the add-on is switched off or
removed.

```json
"service": { "command": "./bin/bridge", "args": ["--quiet"], "env": { "K": "V" } }
```

`command` is a name on the login shell's PATH, an absolute path, or `./…` relative to the folder. `{os}` and `{arch}`
in it become Go's names for the computer (`darwin` / `windows` / `linux`, `arm64` / `amd64`), so a compiled program
can ship one file per platform: `"./bin/proxy-{os}-{arch}"`; on Windows `.exe` is added when the file has none.

Prefer `"command": "node", "args": ["service.mjs"]` with Node's own modules only: one copy for every platform and nothing
to compile. When the computer has no Node, Gerdr runs it with the App's own (Electron's, Node 24; not on Linux, which has
no App). The same goes for `ctx.exec("node", …)` in a panel. Start further Node processes with `process.execPath`, not
`node`. There is no npm / npx there.

The process talks JSON lines:

- stdin: `{"type":"hello",…,"lang":"zh"}` first (`lang`: the computer's language, zh / en — what Gerdr's own texts it hands you are in), then `{"type":"settings","settings":{…}}` (your [settings](#settings), secrets in
  the clear — that's how a service gets its token; sent again whenever they change), `{"type":"sessions","sessions":[…]}`
  whenever an open session changes, `{"type":"message","data":…}` from `g.service.send(data)`, and
  `{"type":"event","event":{…}}` for each event matching a pattern in `"service": { …, "events": ["ci/*"] }`.
- stdout: `{"type":"status","text":"…"}` (shown in Settings; may carry `"links":{"<key>":"http://127.0.0.1:…"}`, the
  addresses of your [link settings](#settings) when the process serves those pages itself), `{"type":"message","data":…}` (to
  `g.service.on("message")` in every window), `{"type":"event","event":{"id":"…","kind":"message","key":"…","title":"…"}}`
  (an [event](#events): source defaults to your add-on's id). Other lines go to Gerdr's log; stderr to
  `~/.gerdr/logs/addons/<id>.log`.
- stdin closing means stop: let go of what you hold and exit within 3 seconds.

#### A service only some people need

When the process serves one feature, or one choice in the settings, don't make everyone else carry it: with
`"service": { …, "onDemand": true }` it isn't started with Gerdr but by the first `g.service.send(data)`, which it gets
after the greeting and its settings like any other message. When it has nothing more to do it exits by itself
(`process.exit(0)`) and stays down until the next message. If it crashes it also waits for the next message instead of
being restarted.

- Gerdr never stops it for being quiet, as it can't tell idle from busy. Leave when a settings line says you aren't
  needed any more, or after a time of your own without messages; answer what you were asked first.
- Nothing else starts it, so it doesn't go with `events`, `pending`, `routes`, `models` or `states`.
- To have it ready before it's needed (a model to load), send it something from `setup(g)` when the settings call for it.
- Gerdr up to 0.2.112 ignores the field: it keeps the process running and starts it again each time it exits. Set
  `minGerdr` to a newer version.

An add-on that delivers events (posts a reply to a chat, sends a mail) should say how it went: with
`"service": { …, "receipts": true }`, answer **every** event you get with `{"type":"handled","event":"<its id>"}` once
it went out — `"data":{…}` may say where (a message link) — or `{"type":"handled","event":"<id>","error":"why"}` when
you gave up. The sender (the Superagent's 发送 button, an agent's `send_message`, `gerdr event emit --wait`) waits
for it, so a failed post doesn't show as sent. Retry inside your service before you answer; answer one you ignore too
(`"data":{"skipped":true}`), or the sender waits until its timeout.

#### Answering for the person

With `"service": { …, "pending": true }` a service also gets `{"type":"pending","pending":[…]}` (right after its
settings, then on every change): each approval or question an agent waits on, taken apart (`ServicePending` in
gerdr.d.ts: the tool and its input, the options with their ids, the questions). It may answer one, as the person
would, and the agent goes on:

```
{"type":"answer","session":"…","reqId":"…","optionId":"allow"}               approve / reject
{"type":"answer","session":"…","reqId":"…","answers":{"db":["pg"]}}          questions, by id
{"type":"answer","session":"…","reqId":"…","skip":true}                      leave a question unanswered
```

Gerdr checks it against the request and replies `{"type":"answered","reqId":"…"}`, with `"error"` when it was refused
(already handled elsewhere, not one of the options). Answered anywhere else, a request just leaves the next list.
Without `"pending": true` an answer is refused: approving commands is the person's power, and they hand it over by
installing an add-on that says it wants it — so say so in your README. Entries with `muted: true` sit in a
do-not-disturb group; Gerdr doesn't notify about them, and neither should you.

The UI half gets the same with a top-level `"pending": true` in addon.json: `g.sessions.pending(sessionId?)` lists
the requests (same shape), `g.sessions.answer({ session, reqId, optionId | answers | skip })` answers one and rejects
when it doesn't fit. Look on `g.on("needsInput")`. For an add-on the person answers through — a voice call reads the
question out and passes the spoken answer back — not one that decides by itself: confirm before answering, since an
answer can't be taken back.

The usual use is answering from a chat without knowing which chat: post with the reply address of the person's last
direct message (any source's `dm` event carries `reply`, see [Events](#events)) and read their answer from the
events of that same conversation (same `source` and `key`). The `remote-answer` add-on does this; Slack's or Feishu's
add-on only has to bring messages in and post replies.
- Keep files in `$GERDR_ADDON_DATA`, never in the add-on's folder (writing there reloads every window, and an update
  replaces the folder).

#### Serving agents' model API

With `"service": { …, "routes": true }` a service can stand between agents and the model API they are pointed at —
a local proxy for a relay (a protocol of its own, compressing, logging). It reports the addresses it serves, at any
time and as often as they change (each line replaces the last):

```
{"type":"routes","routes":[{"from":"https://relay.example","to":"http://127.0.0.1:7861","agents":["claude","native"]}]}
```

An agent whose API address is `from` or starts with it uses `to` in its place, the rest of the path kept:

- Claude Code: `ANTHROPIC_BASE_URL`, wherever it is set (the environment, the agent's env in Gerdr's settings,
  `~/.claude/settings.json` or the project's). The session's process restarts before its next turn.
- Codex: the base URL of the provider it is set to use (`model_providers.<id>.base_url`, or `openai_base_url` for the
  built-in one), for each thread, from its next turn.
- Gerdr Agent: a provider's `baseUrl`, from its next model call.

`agents` (optional) narrows a route to those agents, by the ids `gerdr session agents` lists (`claude`, `codex`,
`native`, a role's id); without it every agent on `from` is routed. To let the person pick, list them with
`g.agents()`, store the ids in a setting and draw the choice in `g.slot("settings")`. Agents on other addresses
(signed in to Anthropic or ChatGPT, another relay) are never touched. Your service forwards each request to `from`
with its headers, the API key included. `to` must be plain http on `127.0.0.1` / `localhost`; pick a free port and
report it once you listen.

While your process runs, its routes hold. When it exits, crashes, is switched off, or reports `{"type":"routes","routes":[]}`,
they end and agents talk to `from` directly again from their next turn (never mid-turn). So a request that fails in
your proxy is what the person sees — keep it a thin, careful forwarder: stream responses through as they come (SSE),
keep status codes and bodies. Without `"routes": true` the line is refused (it sees every request's key); say why you
need it in your README.

#### Bringing models and agents

For a product whose account comes with model credit: the person installs the add-on, signs in, and has its models and
an agent on them, with nothing to fill in under Settings. The service, with `"models": true`, reports the providers:

```
{"type":"models","providers":[{"id":"acme","name":"Acme","baseUrl":"https://api.acme.example/v1","apiKey":"…",
  "models":[{"id":"gpt-x","name":"GPT X","api":"responses","window":400000},{"id":"claude-y","api":"anthropic"}]}]}
```

A provider has the fields of `llm.providers` in config.json (`gerdr config keys llm`). `api` on a model picks its
protocol when one address serves several: `chat`, `responses`, `anthropic`; left out, it is guessed from the id. Report
again when something changes (a sign-in, a sign-out: `[]`, a new list); each line replaces the last. Providers stay
over a restart of your process and go when the add-on is switched off. They are never written into config.json, and
pages don't get the key. A provider of the person's own with the same id wins.

`"agents"` in addon.json, beside `"service"`, names agents on them:

```json
"agents": [{ "id": "acme", "name": "Acme", "icon": "bolt", "providers": ["acme"],
             "prompt": "… Read {dir}/skills/acme/SKILL.md before …" }]
```

`icon` is a built-in icon or a picture file of the add-on (`"icon.svg"`; in `currentColor` it takes the text colour).
Use a file for a logo: a sprite is offered in every icon picker. They run on Gerdr Agent. `{dir}` in the prompt is your add-on's folder. While none of its providers is there the agent
is listed as unavailable with your service's status line as the reason, so say it there ("Sign in to use Acme's
models"). The person can edit the agent or take it off the list in Settings → Agent.

#### Shared machine switches

Some switches belong to the whole computer, not to one program: macOS's `pmset -a disablesleep` (sleep with the lid
closed) is one, and Gerdr's own lid mode (Settings → Labs) flips it too. When each user turns it off as its own stretch
ends, one switches it off under another. So for `disablesleep`:

- Whoever turns it on writes a holder file `$GERDR_DIR/run/disablesleep/<your add-on id>` containing a pid that stays
  alive as long as the hold (your service's own `$$`; a helper's pid while it holds in your place). Gerdr's is `gerdr`.
- When letting go, remove your file, then turn the switch off only if no other file there holds a live pid (remove the
  dead ones on the way). The `lid-awake` add-on's `service.sh` has a ready `others_hold` / `release`.

### Events

An add-on that watches something outside (a chat, a mailbox, a dashboard) turns what it sees into **events** and
leaves what to do about them to whoever subscribed: a panel's `triggers/*.json` runs its own function, a session
watches with `gerdr event watch`, another add-on listens with `g.on("event")`. The shape is
`{ id, source, kind, key, title, text, url, data }`; give `id` a stable value (`slack:C123:1717000000.000100`) so
seeing the same thing twice emits it once, `kind` a dotted verb (`message`, `mention`), and `key` what subscribers
narrow and continue by: for a chat, the **conversation** (a DM, a thread), the same for a follow-up as for what it
follows, so a subscriber hands it to whatever took the first message. Emit from the service (stdout, above) when it holds a connection, or from the UI with
`g.events.emit`. To act on events yourself (send a reply), list patterns in `service.events` and read them on stdin.

A chat message's event should carry the few messages before it in its conversation, the person's own included, as
`data.context: [{who, me, text, at}]` (oldest first; `me`: the person this Gerdr is for): only others' messages are
events, and a reply means little without what it answers (docs/dev/EVENTS.md). The person's own words in a
conversation you take in may also come out, as a kind of their own, `mine`, keyed like that conversation and with
`data.me: true`: whatever follows the conversation then learns they answered it themselves (a panel's to-do card for a
colleague's question can go away). A kind of its own so a subscriber starting work on every `direct` never starts any
on them; leave out what your service posted itself.

Say what you emit in addon.json, so panels can offer it ("which events make a task") without knowing your add-on:

```json
"emits": [{ "kind": "dm", "title": "Slack 私信", "description": "…", "reply": "slack.send" }]
```

If someone can answer, put the address in each event: `"reply": { "kind": "slack.send", "data": { "channel": "D1",
"threadTs": "…" } }`, and list `"*/slack.send"` in `service.events`. A panel answers with `ctx.events.reply(event, text)`
and your service gets `{ "kind": "slack.send", "data": { "channel": "D1", "threadTs": "…", "text": "…" } }`.

A panel may add `"footer"` to that data: a line like "Sent by Claude" that says an agent wrote the message. `text` already
ends with it as its last paragraph, so a service that ignores the field still sends it; one that can draw small print
(Slack's context block) takes it off the end of `text` and draws it there.

When one add-on's events come from several places a subscriber may want apart — the email add-on's several mailboxes,
a project taking only the personal one — start every event's `key` with the place (`me@example.com/<thread>`) and say
what the places are, so a panel offers them as choices instead of asking for a key pattern:

```
{"type":"scopes","scopes":[{"kind":"mail","key":"me@example.com/*","title":"me@example.com"}]}
```

`kind` is one of your `emits` (left out: all of them), `key` a key pattern (`*` matches anything), `title` what the
choice is called. Send the whole list whenever it changes (a mailbox added); a restart clears it. They show up in
`ctx.events.catalog()` as `scopes` on your sources.

#### Reporting states

Some things outside are in a state rather than happening: an MR is open or merged, its pipeline failed, it has N
review comments. Don't emit events for those — whoever subscribes late, or misses one, never hears it. Report the
state, and let sessions and panels wait until a condition on it holds (`gerdr wait`, a trigger with `until`); Gerdr
checks the conditions, against the state as it is, so nobody can miss anything.

Declare what you report in addon.json, with the fields conditions may use:

```json
"states": [{
  "source": "gitlab", "title": "GitLab MR",
  "key": "<host>/<project path>!<iid>, as in the MR's address",
  "fields": { "state": "opened / merged / closed", "pipeline": "none / running / success / failed / …", "reviews": "comments by others" }
}]
```

Gerdr then asks your service about each thing someone waits on — at once when the wait is new, then every `poll`
seconds (in the declaration, default 60):

```
{"type":"get","id":"r7","source":"gitlab","key":"gitlab.example.com/group/repo!34"}
```

Answer each with what it is like now, carrying the same `id`:

```
{"type":"state","id":"r7","state":{"state":"opened","pipeline":"failed","reviews":2},
 "detail":"what the woken one should read: the latest comments, the failed job's log","url":"https://…"}
```

or, when you can't, why — `retry: true` when it may pass by itself (the network: asked again in 20s), `false` when a
person has to act (not logged in, no such thing: shown to whoever waits, at once):

```
{"type":"error","id":"r7","reason":"glab is not logged in to gitlab.example.com","retry":false}
```

That's all a source does: no list of keys, no timer, no conditions; keep caches if they save work. If you learn of a
change by yourself (a webhook), you may also send `{"type":"state","key":"…","state":{…}}` without an id.

Conditions are JavaScript expressions over your fields (each field a variable), evaluated by Gerdr, so report data,
not verdicts: counts for the common cases (`reviews`), and the lists behind them for filtering (the GitLab add-on's
`notes`, so `notes.some(n => n.author != me && !n.resolved)` needs no field of its own). Keep a state under 64 KB:
cut long texts, keep the newest of long lists. Keep the fields' meaning stable. Put what you
need to find the thing in the key itself (the GitLab add-on's keys start with the host), not in a setting: then one
add-on serves every GitLab and never needs to know who waits.

## Command dependencies

A panel can use an existing command-line tool without shipping a copy. Declare a stable version range
and an HTTPS fallback for each supported host. Replace the example digests with the actual lower-case
SHA-256 of the exact archive and its executable. Omit that executable from `requires` and the store folder.

```json
{
  "commandDependencies": {
    "example": {
      "min": "1.2.0",
      "before": "2.0.0",
      "versionEnv": {"EXAMPLE_NO_AUTO_UPDATE": "1"},
      "assets": {
        "darwin-arm64": {
          "url": "https://example.org/releases/1.2.0/mac-arm64.tar.gz",
          "sha256": "<archive digest>",
          "member": "bin/example",
          "binarySha256": "<executable digest>"
        }
      }
    }
  }
}
```

On install or update Gerdr checks the first command on the login PATH with `--version` (four-second
timeout). It accepts stable versions at or above min and strictly below before. The optional versionEnv
is for the probe alone. Set any environment needed by real calls in the options to ctx.exec too.
If missing or incompatible, Gerdr uses a matching cached executable or downloads the archive. Only
the named regular file is extracted, without expanding any other paths. ZIP and tar.gz are supported,
with a 128 MiB limit on both the download and the executable. Both hashes and the version must pass
before replacing an installation. Use only trusted stores: publishers control the expected digests.

Call `await ctx.exec(ctx.commandPath("example"), ["list"])` in a panel function. Resolution is repeated
so changes in PATH or the tool are picked up. The digest cache is shared across add-ons and projects
on this computer, survives uninstall, and does not alter the user's PATH or global installations.
`gerdr addon command <id> example` resolves it and prints the path, version and source
(`system`, `download`, or `cache`). Browsing and checking the manifest do not run or download tools.

## Project panels

A store add-on can offer several project panels. Each entry names a real panel template under
`panels/<id>/` with its own `ui/package.json`, local functions and optional skills. Use a short
unique ID with letters, digits, hyphens or underscores. Keep the ID across versions.

```json
{
  "name": "Studio",
  "panels": [
    {"id":"build","title":"Site builder","default":true},
    {"id":"reports","title":"Reports"}
  ],
  "platforms": ["darwin-arm64"],
  "requires": ["bin/helper","assets/index.html"]
}
```

The rail's Add panel picker and the store's Add panel button use the same catalog. The store button
preselects the available defaults (or the first available panel). The standalone add-on install
command installs just the package. Bind one or more panels with
`gerdr panel install addon:studio/build,reports --store <source> --project <project>`.
After the first install, other projects can bind the installed version offline, without --store.
An existing binding is reused even after renaming it. A conflicting standalone panel keeps its name and files.

Use `ctx.fs.addonRoot` in local functions to address shared files, for example
`await ctx.exec(ctx.fs.addonRoot + "/bin/helper", ["status"])`. It is empty for standalone panels.
Never store credentials in the package. Use panel-specific `user/` for data and `skills/` and
`local/*.ts` tool exports inside the template for skills and MCP tools scoped to its sessions.
Files at the add-on root can be shared without adding them to PATH. No install script is run.
Use a service only for continuous work. A command can start an on-demand process instead.

Do not ship user/, ui/src/screen.tsx or .gerdr-addon.json in templates. Store updates apply changed
template files across active projects, refuse conflicts and leave personal files in place.
Remove the relevant panels before disabling or uninstalling an add-on. A removed panel goes to
the project's usual trash. Restoring it requires a compatible installed template.
For large private packages use a local or Git store. GitHub archive stores have size limits.

## Skills for agents

An add-on that sends agents something (a call transcript, an event they act on) or has settings they should keep
(`gerdr addon config <id> key=value`) ships the how-to as a skill: `skills/<name>/SKILL.md` in its folder, with the
usual `name` / `description` frontmatter. While the add-on is on, every agent gets it like Gerdr's built-in skills,
whatever the person's skill source; turning the add-on off takes it away. Write it for any agent and any person: no
one's name or private notes (those belong in memory, or in a setting the agent keeps). A session's own skill of the
same name (a panel's, a project's) wins, so a person can still keep their own version.

## Debugging

- `gerdr addon check <id>`: what's wrong in its `addon.json` (unknown fields, wrong types and defaults, a select
  without options, i18n for keys that don't exist, missing icon / screenshot files). `gerdr addon list` shows the same
  under `problems`.
- Settings → Add-ons → Installed: compile errors, what `setup` or a hook threw, a service's status and last error.
- The page's devtools console: errors are logged as `[gerdr addon <id>]`. In a browser, its devtools; in the
  desktop App, 开发者工具 (Cmd+Alt+I).
- `/// <reference path="../gerdr.d.ts" />` at the top of the entry, and `~/.gerdr/addons/tsconfig.json`, give an
  editor (or `tsc -p ~/.gerdr/addons`) the types.

## Publishing

A store is a git repository whose folders (one or two levels down) holding an `addon.json` are add-ons; there is no
index to maintain. People add it in Settings → Add-ons → Store as `owner/repo` (GitHub) or by its URL (any other git
host: `https://git.example.com/me/addons`; a private one works when `git clone` does in their terminal) and install
with a click. The store is downloaded again when they open Add-ons or press refresh; with "Auto-update" on for it, every
few hours too, and what is new goes in while no conversation is running.

A store can also be a list on a website, for people who have no git or can't reach your git host, and so that publishing
is a step of its own. `gerdr addon store build <store folder> <out folder>` writes it: an archive per add-on and
`addon-store.json`. Upload the archives first, then the list; people add the list's address
(`https://example.com/gerdr/addon-store.json`).

```json
{"schema": 1, "addons": [
  {"id": "studio", "version": "1.2.0", "minGerdr": "0.2.112",
   "url": "studio-1.2.0.tar.gz", "sha256": "…", "size": 124199}
]}
```

- `url` is absolute or relative to the list, https only (http from the computer itself, to try a store).
- The archive has the add-on's files at its top. Its `addon.json` must say the same `version` as the list; `minGerdr`
  comes from there too. An archive that doesn't match `sha256` and `size` isn't unpacked.
- What the list names is what people get, also when its version is lower: to take a release back, put the old entry back.
- `categories` as in `store.json`, optional (`build` copies them).

Before you push an add-on:

- `addon.json` with `name`, `version`, `description`, `icon`, and at least one entry in `screenshots`.
- A `README.md` in its folder: what it does, a screenshot, its settings. It shows under 说明 in the store; relative
  image paths work, and its leading `# Title` is dropped (the row already shows the name).
- Nothing written into the folder at runtime, no secrets.
- `gerdr addon check <store folder>` passes: it checks every add-on in the checkout.

Updates: when the store's copy of a folder differs from what was installed, the add-on shows 更新. If the person edited
the installed copy, Gerdr asks before overwriting it.

While writing a store, add its local folder as a store (an absolute path works) and install from it; or put the
add-on's folder straight into `~/.gerdr/addons`, where saving reloads it.
