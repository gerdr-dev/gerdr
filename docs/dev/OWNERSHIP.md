# Conversations, tasks, panes and panels: who owns what

The rules every change to panes, panel lists and panel capabilities follows. They were written down on 2026-12-16
after a day of bugs that all came from the same gap: whose a conversation is, which layout its pane lives in, which
lists show it and whose menu it gets were each answered separately, in many places, by different rules. A panel
dragged into another's split showed a black pane, a Superagent task opened there showed up in the 内容 panel's
conversation list, it got a plain conversation's menu, and the pane could be dropped into a task-status group.
Each fix was a patch over a missing rule. Read this before adding a panel, a panel capability, a list, a pane kind
or a way of opening a conversation.

## The concepts

- **Conversation** (session): an agent's chat. Tags say what it belongs to: `tags.panel` (a panel's), `tags.bot`
  (a bot's chat), `tags.task` (a Superagent task's worker), `parent` / `reportTo` (a helper another conversation started).
- **Task**: a panel's own record (the Superagent's `t###`) that has at most one worker conversation. A task is the
  panel's data; its conversation is still a conversation and follows the rules below.
- **Layout**: tabs, splits and panes. Code mode has one (`layout.json`); each panel drawing its own Code list
  (`CodeView list="replace"`) has its own (`<panel>/user/layout.json`). docs/dev/HOSTED-CODE.md.
- **Pane**: one place in a layout showing one thing: a conversation, a terminal, a file, a browser page, or a panel's
  page (`PaneLeaf.panel`).
- **Panel page in a pane**: a panel's page drawn inside a split of any layout (another panel's screen included). The
  panel's root page `/` there is the whole panel; any other path (a part, a card like `/todo/<id>`) is that page alone.
- **Screen piece**: a block or tile a composed screen draws (core Section / Tile / PanelPart). Not a pane.

## The rules

1. **One owner.** A conversation belongs to exactly one panel or to Code: its `tags.panel`; else its bot's panel;
   else whatever its `reportTo` / `parent` belongs to, up the chain. The backend's `panelOf` is that rule; every
   other "whose is it" check must give the same answer (target: the backend computes it once and the UI only reads it).
2. **One layout.** A conversation's pane lives only in its owner's layout (the panel's own when it has one, else
   Code's). Never in another panel's layout, never in two. Nothing a device knows locally (which panels it has
   opened) decides which shared layout a pane is written into.
3. **A panel in another panel's split stays inside its pane.** Its list is drawn in that pane, and a conversation
   picked there opens in that same pane, and the pane's title bar becomes that conversation's (title, status, the
   panel's tag and ⋯ menu) with a way back to the list (core `CodeView` in a pane, `paneLists`, `PanelView.session`,
   `PanelPaneView` in Panes.tsx). It never splits the host screen or adds a pane to the host's layout, and it never switches the
   person to the panel's own screen (2026-12-16, the person chose this over opening beside it).
   Code is a panel too (key `<project>/.`): in a split it draws its one list, `CodeList` itself
   (`CodeListInPane`), never a copy: a hand-made copy lost the menu, the counts and new tab at once (2026-12-16). Its
   handlers run in an `inCode` scope (store `asCode`): `get()` and `setLayout` then mean Code's layout, so the same
   actions act on Code's panes, not the screen's. The list's context (`InPaneList`) swaps only what can't stay: a
   pick opens in the pane, a new tab starts a conversation shown there, and drags / open beside / terminal / the
   workspace dialog (which acts after the scope ends) aren't offered. A panel's list is the same: draw the component
   your own screen draws, guarded only where a registration must stay single. A page in a pane must draw something, or its frame
   waits on "Loading" for good (Code's page drew nothing there at first, 2026-12-16).
4. **Behaviour comes from the thing in the pane, not from the screen.** A conversation's menu items, status tag and
   close answer come from the panel that owns the conversation (`lib/codeMenu.ts` `keyFor`), wherever it is shown.
   Only a pane with nothing of anyone's in it (a blank new tab) falls back to the panel the person started it from,
   then the panel shown.
   A panel's page in a pane is its panel's the same way (`page` in those functions): a page that stands for an item
   with no conversation yet (a to-do) gets its tags and menu in the pane's title bar, and draws no second bar.
   Its directory is there too, and as a task alone on its panel's screen it has no × (`useCodePage`).
5. **One primary copy of a panel's registrations.** A panel's list can be drawn twice (its own screen and a split).
   What only the screen's host uses (start / noun / dirs / order / overview, which conversations show no ×) and the
   panel-wide handlers (⌘K items, inbox and open-task handlers, `onShowSession`) are registered by its own screen
   only; a copy in a pane registers none of them (`useHostKey` in core; `inPane` guards in the Superagent's Fusion).
   What a conversation shows wherever it is — its menu items, tag and close answer — the copy registers too, as a
   spare (`lib/codeMenu.ts` `Reg`): the own screen's comes first, the spare is used while the own screen isn't
   mounted, and each removes only its own, so closing the split never takes the own screen's away.
6. **Lists list what is theirs.** A panel's conversation list shows the conversations it owns (rule 1), not whatever
   happens to sit in its layout. Where a pane is decides what a click on its row does, not whether the row is there.
7. **Drops go to what can take them.** A panel's row-drop group (a task status, a person) only takes a conversation
   (`TabDrag.tsx`), and should only take one the panel owns; a drop target never takes the pane it is inside.
8. **Moving inside a pane is a place: back / forward and scroll come with it.** Anything that changes what one pane
   shows without opening another (a panel page going to a child page, a list showing a conversation in its place)
   must be (a) recorded where the history reads it — the pane's `PanelView` (`path`, `session`), which
   `actions/nav.ts` turns into a place's `page` (a task folder's pane: the selection in `lib/folderAt.ts`, kept out of
   the layout as that is shared between devices, and its scroll by `folder/KeptScroll.tsx`), so ⌘[ / ⌘] / the mouse's side buttons / ⌘E / the phone's back step
   through it — and (b) come back scrolled where it was: a panel page's own routes get that from the generated
   entry's ScrollKeep (`internal/uisite/routes.go`, per path); a view that swaps content in place keeps the old
   content mounted and hidden (`invisible`, not unmounted or `display:none`, which loses scrollTop), as CodeView keeps
   the list under a conversation. Both were missed once each (the 内容 panel's pages 2026-12-14 / 12-15, the
   Superagent's list in a split 2026-12-16); a new in-pane view is not done until both work.
9. **"Which panel is shown" is one function.** (Target: today it is computed in a dozen places that only agree
   because panel workspaces are forced into their project.)

## Where the code stands (2026-12-16)

In place: rules 2–3 for a panel's list in a split, 4 for menu and tag, 5, 7 (conversations only), 8.

Not yet, known gaps, fix by the rules above rather than by patches:

- Rule 1: six "whose is it" checks (`panelRoute.ts` ownerOf, `overviewState.ts` panelOwned, `hostView.ts`
  ownerHost — which also depends on the device's `codeHosts` —, `panellayout.go` ownerPanel, `hub.go` /
  `panelsessions.go` panelOf, `work.ts` workProjectOf). A Superagent worker's helper has no `tags.panel`, so the UI
  takes it for Code's: clicking it in the Superagent list switches to Code mode.
- Rule 4 for closing: the × and ⌘W still go by the panel shown (`hostTasks()` in `hosted.ts`, `Panes.tsx`,
  `UnifiedSidebar.tsx`); a bot chat in Code mode gets neither its menu items nor its close.
- Rule 6: the 内容 panel lists every conversation pane in its layout (it skips only those a shown piece leads back
  to); Code's list hides tagged panes by `panelOwned`, so a panel without its own layout has panes listed nowhere.
- Rule 9.

