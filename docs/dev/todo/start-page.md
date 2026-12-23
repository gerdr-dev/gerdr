# The start page: make it everyone's, or drop it

Newcomers found Gerdr hard to start with (2026-12-23): the new-conversation page is a form (agent cards, a folder field, a
"Start" button) that says nothing about what can be done there, and a panel's is the same form. The new one is the chat's
own box with a line over it saying what this place is for; what is typed there is the first message. It is a Labs switch
while the person tries it, off for everyone else: `startPage`, per device in Settings → Labs, or for all of a person's
devices with `gerdr config set startPage true`.

## What it is

- `ui/src/components/StartPage.tsx`: the page. `StartParts.tsx`: its heading, setup steps and pickers (agent, computer,
  folder, model and effort, permissions). The box is `core/DraftComposer.tsx`, the one a panel's page uses.
- `ui/src/lib/startPages.ts`: a panel's words, from `start` in its ui.json (internal/work/builtin/base/AGENTS.md), and
  its setup steps, from the function it names there. A step is a message sent to the AI, never a link to settings (the
  person: nobody clicks those, and it is the AI's work), and one Skip is for all of them; `startOver` in config.json has
  the ones that are done with.
- `ui/src/lib/startOptions.ts`: the model, effort and mode picked before there is a conversation, and bringing a
  conversation a panel started to them. What the pickers show unpicked is what the agent starts in by itself: the hub
  keeps that apart from what conversations were set to (`keepOwn`, internal/hub/commands.go).

## Making it everyone's

1. Panes.tsx: always `StartPage`. ChatView.tsx: `EmptyStart` without the switch. store/layoutSync.ts: `written` without it.
2. NewSession.tsx: delete the page (`NewSession`), keep what StartPage and the pickers import from it (`DirPicker`,
   `ensureDir`, the starting panes…), then `skipPanels` is `DirPicker`'s only way. PhoneWorkspacePicker.tsx is used by that
   page alone.
3. AgentPlugins.tsx: the picker's look without `chip` goes.
4. The switch: `startPage` in store/config.ts and store/prefs.ts, the row in SettingsDialog.tsx, its texts in messages.ts, the
   key in cmd/gerdr/configcmd.go, and the sentences about it in the two panel docs (AGENTS.md above, the gerdr-panel skill).
5. The guide and the site have pictures of the old page.

Dropping it: the same list the other way round, and `start` in the panels' ui.json can stay, nothing reads it.

## Known gaps

- On another computer (`host`) the model and permissions can't be picked: its agents' choices aren't known here. The
  conversation starts in that computer's defaults, and they are picked in it.
- A hosting panel's own defaults for what it starts (the Superagent's worker settings) aren't known here. The page shows
  Gerdr's and tells the panel the mode it shows, so that one wins over the panel's; model and effort are brought to what
  the page shows once the conversation is there (`applyOptions`).
- An agent that never ran on this computer has no model menu: only it knows its models, and tells them once started.
  From the first conversation on it is there (`learnOptions` tells the open pages).
- A step that was sent doesn't come back when the AI didn't finish it. The panel's function would say it still isn't set
  up, but asking again right after someone was told "done" or stopped it reads as nagging; `gerdr config set startOver
  '{}'` brings them all back.
