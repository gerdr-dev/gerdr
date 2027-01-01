# A panel's own Code (CodeView list="replace")

A panel can show Code in its place (`@gerdr/core` `CodeView`): Gerdr's own panes, tabs, splits, terminals and keys,
beside a list the panel draws. With `list="replace"` (the Superagent panel: the secretary and the tasks by status) the
panel also has **panes of its own**, completely apart from Code mode's: its own data, as its tasks and its agents are.

## Why apart

At first there was one layout and each side only filtered its list. Whatever Code had in front stayed in front in
the panel (titled 不是任务), workers' tabs were put into Code's workspaces and hidden there, a split could mix both.

The second try (adc4ecb, 2026-11-26) kept the panel's workspaces inside Code's layout.json, marked with the panel, and
had every device move panes to the side it thought they belonged to. Whether a panel had panes of its own was only
known on a device where the panel had been opened, and the layout is shared by every device: a phone or another
window moved the panel's panes into Code, the device showing the panel moved them back, and in the tug a
conversation just started from the panel lost its pane (开始 seemed to do nothing). **Never let a device's own idea of
whose a pane is decide what is written to shared data.**

So now the two are separate all the way. A conversation belongs to exactly one side, by itself: a panel's carry
`tags.panel`; importing a Code conversation into the panel starts a new one that carries it on (`continueFrom`), it
doesn't move the original. Nothing moves panes between the sides.

## How

- **Stored apart.** Code's panes are layout.json; a panel's are `<panel dir>/user/layout.json` (same shape), so
  renaming, removing and restoring the panel take them along (`internal/work/panellayout.go`). API: `GET
  /api/panel-layouts`, `PUT /api/panel-layout {key, data, client}`, the `panel_layout` push; hello carries
  `panelLayouts`. The file existing is what tells every device the panel has panes of its own.
- **Held apart in the UI** (`ui/src/lib/store/layoutSync.ts`). `layout` in the store is the layout on screen,
  `layoutOwner` whose it is ("" = Code's, else the panel key), `stashed` the others. Nothing merges them. What is
  about all projects (the project list, switching projects, every project's dot on the rail) reads Code's:
  `codeLayout()`; `spaces.ts` acts on it with `setLayoutOf("", …)` even while a panel's panes are on screen.
  `setLayoutOf(owner, …)` changes a layout that isn't on screen (an agent opening a conversation beside itself).
- **The screen** (`ui/src/lib/hostView.ts`). Switching to a panel with its own list puts its layout on screen (made
  and saved the first time: one workspace in its project); Code mode, another project or a panel that adds to Code's
  list brings Code's back. Each layout keeps where you were in it (per device, `gerdr.view:<owner>`).
- **Which side a conversation opens in**: `ownerHost` — a panel's (`tags.panel`) when that panel has panes of its own,
  else Code's. `focusSession`, `addTabForSession`, `openSessionNear` and the panel's `showInCodeView` go to that side
  first, then act on its layout. One exception: `showInCodeView(id, undefined, { beside: true, from: pane })` from a
  page whose pane is in the layout on screen opens the conversation right of that pane, there, even when it is another
  panel's layout (a Creght editor split into the Superagent's panes asking for its site's chat). Going to the owner
  first took the person away from where they asked. It takes the place of the conversation that page pane opened
  before, if that one is still in the tab, and a page in a block (`from` its block's id) gets it beside the tab in
  front. **A panel page always passes `from`**: without it the 内容 panel's 对话, clicked in the Superagent, switched to
  内容 and split the chat beside whatever article was last open there, two unrelated things side by side (2026-12-22). A pane closed there is closed as Code does (the host's close
  fallback hands back what isn't its own).
- **The server reads both** (`internal/server/panellayout.go`): `LayoutAll` is Code's layout plus every panel's
  workspaces, marked, for what asks "which panes are there" (a session's project, do-not-disturb, Browser panes still
  shown, `gerdr pane …`, whose result `setLayoutAll` writes back to the file each workspace came from). A conversation a
  panel starts with `workspace` set goes into the panel's own layout (`placeSessionWith`).
  The `gerdr session` CLI works out what is open from /api/hello and merges the same way (`MergeLayouts`): reading
  only `layout` there, it listed every conversation open in a panel as closed (2027-01-01).
- **Old data**: `MigrateHostWorkspaces`, at start-up and on every save of layout.json while a device still runs an old
  UI: workspaces marked for a panel move to its file, and a panel's conversations sitting as tabs in Code's workspaces
  (the first design) move to the panel's layout or go if it already shows them.
- `useCodeRows()` gives the panel its own panes (on screen or not); `useCodeRows("code")` Code mode's (what 从 Code
  导入 offers).
- A panel's own page in one of its panes (an article of 内容) is `kind: "page"` in `useCodeRows()`, with `page: { key,
  path, title }`: the panel's list lights the item that is in front by it, and leaves those panes out of its rows.
  A pane a screen piece leads back to (opened from a block, or from the page a block draws: an article from the 内容
  block) has `inBlock` set: the piece is its entry, so the panel's list leaves it out too (COMPOSE.md, "What a piece
  opened is the piece's").
  `useOpenPage()` opens one from the panel's own list (see COMPOSE.md), `showInCodeView(id, undefined, { beside: true })`
  splits a conversation beside the tab in front (the article and the conversation working on it side by side).
- Every row of the panel's list is core `CodeRow`: by pane, by conversation (`session`, a closed tab's too: the same
  Row with no pane behind it, `LooseRow` in UnifiedSidebar.tsx) or with no conversation (`label` / `icon` / `onPick` /
  `menu` / `drag`). A panel used to draw a look-alike for rows without a pane, which lost the status and unread dots
  (a folded group lit green with no row inside showing why); keep new row kinds in that one Row.
- Closing (`actions/hosted.ts`; every pane's ×, its row's ×, ⌘W, a middle click): only a panel that calls
  `useCodeCloseFallback` has tasks (the Superagent). There a conversation alone in its tab, or with only a Browser pane
  or terminal beside it, is the task on screen: no ×, and closing it hands the pane to the panel. A tab holding two of
  the list's things (conversations, or a conversation and a panel page) closes either as Code does. In any other panel
  (内容) conversations close as in Code. Panel pages count as the list's things because counting only conversations
  made a conversation beside an article impossible to close (2026-12-10).

- **The whole panel in another panel's split** (the panel dragged from the rail into a split: its root page `/` in a
  pane): `CodeView` there draws its `sidebar` in the pane, and a conversation picked in it opens in that same pane,
  its title bar becoming that conversation's with a way back (`paneLists`, `PanelView.session`): `showInCodeView` finds the owner's list in the active tab of
  the screen shown and hands it the conversation. Nothing is added to the screen's layout, so a conversation stays in
  its own panel's layout only (docs/dev/OWNERSHIP.md). The copy in a pane registers menu, tag and close only as a
  spare, and nothing else per panel (`useHostKey`; the panel guards its own handlers the same way).

A panel of pages gets all this from core `PagesView` (COMPOSE.md).

Code itself is such a panel (key `<project>/.`, docs/dev/COMPOSE.md): its page is `<CodeView />`, `list="add"`, known
before its code loads (`store.codeHost`), so its panes are Code's layout.json (owner `""`). There is no Code mode any
more: the panel on screen is `workPanels[project]`, Code when a project has none (`panelOn`).

Only `list="replace"` panels have panes of their own. A `list="add"` panel draws its part above Code's own list and
shows Code's layout; a panel that doesn't show Code opens its conversations in Code ("open in Code"), as before.

## A layout coming in over what was just done here

A device takes whole layouts from the server (another device's save, a reconnect's hello), so one from before a local
change undoes it. On a phone reconnecting over a slow line that lost a new tab ("+ did nothing"), or a conversation
started and already saved: its pane went and the screen fell back to the new-conversation page (2026-12-23).
`store/layoutSync.ts` guards both: a blank tab or a start not saved yet is kept over whatever comes in (`fresh`,
`pending`, `creating`), and a hello's layouts are read again when anything was changed or saved here while the answer
was on its way (`freshLayouts`). Tests: `bun test tools/layouttest`.

As the page starts they come in as one change (`loadLayouts`), and hostView puts the shown panel's on screen before the
first draw (`boot`'s `onLayouts`). They used to be set one after the other, and with hostView already watching (the UI
updated under an open page, which starts over with its store kept) Code's landed on screen as the panel's, the panel's
stayed as Code's, and the next save wrote both that way. Only on a slow line, where the panel is back before the hello is.

## Upgrading

The UI is synced before the backend restarts onto a new binary. Against a backend without `panelLayouts` it keeps the
one-layout behaviour and saves nothing to the new endpoint; when the backend comes back with them the page reloads once.
