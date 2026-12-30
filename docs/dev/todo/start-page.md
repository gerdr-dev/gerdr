# The old new-conversation page: take it out

Newcomers found Gerdr hard to start with (2026-12-23): the new-conversation page was a form (agent cards, a folder field, a
"Start" button) that said nothing about what can be done there, and a panel's was the same form. The start page took its
place the same day, for everyone: the chat's own box with a line over it saying what this place is for; what is typed there
is the first message. The form can still be brought back, and the person wanted that way back: per device in Settings →
Labs, or for all of a person's devices with `gerdr config set oldStartPage true`. Until it goes, whatever the two pages
share is in the code twice.

## What the start page is

- `ui/src/components/StartPage.tsx`: the page. `StartParts.tsx`: its heading, setup steps and pickers (agent, computer,
  folder, model and effort, permissions). The box is `core/DraftComposer.tsx`, the one a panel's page uses.
- `ui/src/lib/startPages.ts`: a panel's words, from `start` in its ui.json (internal/work/builtin/base/AGENTS.md), and
  its setup steps, from the function it names there. A step is a message sent to the AI, never a link to settings (the
  person: nobody clicks those, and it is the AI's work), and one Skip is for all of them; `startOver` in config.json has
  the ones that are done with.
- With no agent on the computer there is no one to send a step to: `InstallAgents` stands there instead, with each maker's
  own installer (`install` in the agent list, from sysenv's `NotFoundError`), run in a terminal beside the page. The page
  looks for agents again every few seconds until there is one.
- `ui/src/lib/startOptions.ts`: the model, effort and mode picked before there is a conversation, and bringing a
  conversation a panel started to them. What the pickers show unpicked is what the agent starts in by itself: the hub
  keeps that apart from what conversations were set to (`keepOwn`, internal/hub/commands.go).

- `ui/src/lib/begun.ts`, `store/begun.ts`: starting one is two to four round trips (the folder, the start, its model, the
  message), about a second on a phone, and the page used to stand there until the end. The pane shows the conversation from
  the moment send is pressed, under a made-up id; what is said or asked under that id waits for the real one, which then
  takes its place in the same chat. Nothing could be started: the page is back with the words in its box. Tests:
  `bun test tools/starttest`. A panel's page that starts a conversation in its own pane goes the same way (core
  `startInPane`, the Superagent's to-do; its `start` sends the first message itself, so the bubble drawn here goes with
  the first message logged: `showSaid`). ⌘D (`starting` in the store) and handing an earlier conversation to another agent
  (`startingPanes`) still show that they are starting: they could show the conversation the same way.
- `ui/src/lib/folderPins.ts`: the folders kept on top of the folder list (`pinnedFolders` in config.json), one list for
  every device and for both pages. The old page had pins on phones only, each phone with its own, and the start page
  came without any: the person missed them the next day. What else only the old page has (compared on 2026-12-24) is in how
  it picks a folder: on a computer the folders are buttons on the page itself, on a phone its list has a search, the
  latest used first, and dragging into another order.

## Taking the old one out

1. Panes.tsx: always `StartPage`. store/layoutSync.ts: `written` without `startPageOn`.
2. NewSession.tsx: delete the page (`NewSession`), keep what StartPage and the pickers import from it (`DirPicker`,
   `ensureDir`, the starting panes…), then `skipPanels` is `DirPicker`'s only way and its `compact` goes. PhoneWorkspacePicker.tsx
   is used by that page alone.
3. AgentPlugins.tsx: the picker's look without `chip` goes.
4. The switch: `oldStartPage` in store/config.ts and store/prefs.ts, the row in SettingsDialog.tsx, its texts in
   messages.ts, the key in cmd/gerdr/configcmd.go, and the sentence about it in docs/guide/usage.md (and its Chinese copy).

The site (gerdr.dev) may still show the old page. Its Chinese homepage's clips don't (looked through on 2026-12-24); the
other clips and the pictures in the docs haven't been looked at.

## Known gaps

- On another computer (`host`) the model and permissions can't be picked: its agents' choices aren't known here. The
  conversation starts in that computer's defaults, and they are picked in it.
- A hosting panel's own defaults for what it starts (the Superagent's worker settings) aren't known here. The page shows
  Gerdr's and tells the panel the mode it shows, so that one wins over the panel's; model and effort are brought to what
  the page shows once the conversation is there (`applyOptions`).
- An agent that never ran on this computer has no model menu: only it knows its models, and tells them once started.
  From the first conversation on it is there (`learnOptions` tells the open pages).
- The install commands were tried on macOS only. On Windows they go through PowerShell, and `FindClaude` / `FindCodex` look
  in the folders the installers use, as a PATH they change doesn't reach a running Gerdr.
- A step that was sent doesn't come back when the AI didn't finish it. The panel's function would say it still isn't set
  up, but asking again right after someone was told "done" or stopped it reads as nagging; `gerdr config set startOver
  '{}'` brings them all back.
