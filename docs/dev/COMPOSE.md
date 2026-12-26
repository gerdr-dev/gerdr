# Screens of several panels

A screen put together from several panels is code, like any page: `@gerdr/core` has the pieces, and any page of a
panel places them. What the person adds to a panel's screen is their own file, the panel's `ui/src/screen.tsx`. A
panel can also be laid out on another's screen (ui.json `"base"`): its screen.tsx then adds to that screen. Code:

- `ui/src/core/parts.tsx`: `PanelPart`, another panel's page in a box of yours.
- `ui/src/core/sections.tsx`: `Section`, `Tiles` / `Tile`, `Assistant`, `Browser`, `Stack`, `UnderList`, `RightColumn`.
- `ui/src/lib/compose.ts`: the base and its mark, which panel draws the regions, the right column's bookkeeping.
- `ui/src/lib/layoutEdit.ts` and `ui/src/components/LayoutEdit.tsx`: the ⌥ edit mode, its tray, the steps made on
  screen.tsx or handed to the panel's agent, the slots the regions draw into, the hidden mount of a panel on another's
  screen.
- `ui/src/lib/screenEdit.ts`: the ⌥ steps made on screen.tsx's text (a small JSX reader, the pieces found by their ids,
  lines spliced). `internal/work/screen.go` (`GET` / `POST /api/work/panels/screen`): the file read, and written only
  over what was read.
- `ui/src/components/PanelPane.tsx`: a panel's page outside its own screen.
- `internal/uisite/routes.go` (`screenFile`, `entrySource`): a mounted panel's screen.tsx, drawn by its entry.
- `internal/work/compose.go`: `ScreenFile` and keeping it out of a panel's git (`excludeScreen`), `gerdr panel new
  <name> --base <panel>`, writing ui.json and a starter screen.tsx.

```tsx
// ~/.gerdr/panels/kaikou/ui/src/screen.tsx; ui/ui.json: { "title": "Kaikou 运营", "icon": "compass", "base": "superagent" }
import { Assistant, RightColumn, Section, Tile, Tiles, UnderList } from "@gerdr/core";
export default function Screen() {
  return (
    <>
      <UnderList>
        <Section id="log" panel="superagent" path="/part/log" />
        <Tiles>
          <Tile panel="content" />
        </Tiles>
      </UnderList>
      <RightColumn>
        <Assistant />
      </RightColumn>
    </>
  );
}
```

## Why code, and not a JSON composition

The person (2026-12-08) works in the Superagent's task list and now and then needs the 内容 panel's articles.
Switching the whole screen hid the tasks, and the switching back and forth was the cost. Merging the two panels was
rejected (different workflows), and so was a fix for that one pair: they asked for a general ability, "右侧可以出一个区域放
agent（比如秘书），superagent 的去向组件，浏览器，等等".

The first answer (2026-12-08 to 12-10) was a panel with no code: a `compose` key in its ui.json listing blocks under
the base's list and in a right column, drawn by Gerdr and edited on screen. Each new wish needed a new key (`entry`,
`list: false`, `follow`, `page` parts as tiles, a menu-heavy panel like Annulo's had no answer at all), and in two
days it was a layout language harder to write than JSX (the person, 2026-12-10: "现在 json 那么复杂，反而不如直接写 jsx
了"; "我们的 alt 可以保留，但是只是告知 ai 怎么改，而不是让 json 驱动"). So:

- **Structure is code.** What is where, in what order, nested how: the panel's JSX. Anything React can do is allowed,
  and an agent already writes it well.
- **State is the person's, kept by Gerdr.** A block's height, folded, the page it moved to, a browser's page, the right
  column's width: changed by hand all day, on every device. In the layout's `slots` (`Layout.slots`, keyed
  `<panel key>#<id>`, an entry's `<panel key>#tile:<id>`, `SlotState` in lib/layout.ts), never in the code: an agent's edit doesn't reset them, and a drag
  doesn't need an agent.
- **⌥ changes the code.** Edit mode lets the person drag, take out and add on screen, because pointing is how they
  think about a layout. The result is steps, made on the code once Alt is let go: by Gerdr when they are plain (a line
  moved), else by the panel's agent.

It is still called a panel, not a "view" (the person's choice): on the rail it is one more panel, and the icon, order,
badge, rename, removal and `gerdr panel` work unchanged.

## The pieces

- **`PanelPart`** draws another panel's page in its box: the same React root as its own screen (`WorkView`
  `MountRoot`, place "side"), laid out by the box's width. Where it moved to is kept in `slots[<host>#<id>].path`. It
  nests: a page drawn inside another page can draw a third (checked with two parts in one page).
- **`Section`** is a block: a header (icon, title, the fold chevron after it, ⋯ opening it as a pane; the header dragged onto a split
  opens it there) over a body, the line above it a seam to resize. With `panel` + `path` its body is a `PanelPart` and
  its title and icon come from that panel's parts (files, below); else its children under `title` / `icon`. `Assistant`
  and `Browser` are sections with a body of their own. The header is a bot's row in the list (core `BotGroup`, the
  secretary's): a click folding it, the chevron after the title, 20px buttons; so a block under the list reads as one
  more of its rows ("把那一行的 ui 和 秘书、bot 的 UI 对齐", 2026-12-11). It isn't lit on hover as a bot row is ("去掉 hover
  的高亮就行了"): it is a block's header, not an entry to pick. Like the list's rows
  and the panes' title bars it has the icon 12px in, the title 8px after it, its last button under the list's +s, and
  it keeps the list's scrollbar gutter (lib/gutter.ts): with the chevron first and no gutter, a folded block under the
  list stood off from every row above it, the more so once the list scrolled (2026-12-11, "收起来的状态，是没有对齐的").
  Those insets are from the column's edges wherever the header sits: in a panel's own list (a `Stack` in CodeView's
  sidebar, the 内容 panel's) the list's scroller already pads and keeps the gutter, so the header adds nothing there
  (`listInset`); with the same padding in both, the 内容 panel's own headers stood off from its rows. Its drag follows
  the bars' rule (docs/dev/TITLEBAR.md): the arrow cursor, and in the App's top row its quiet stretch drags the window.
  Under the list a block's body is in the list's box too (6px each side, the gutter), as it is inside a panel's own list,
  and the page drawn there is told so (`usePanelPane().inList`) and leaves its own side margins out: on the bare column
  with margins of its own, the 内容 list's rows stood 2–3px off the rows above on each side and its + 7px off the ⋯ and
  the bots' +s (2026-12-11, "我感觉这三处都没有对其"). The right column's bodies stay edge to edge (a chat, the flow).
  A page in a block is drawn on its column's colour, not its page background (`MountRoot` transparent for place
  "side"): inset under the list, the 内容 page's background read as a lighter layer over the sidebar ("有一层灰底").
- **`Tiles` / `Tile`**: a wrapping row of small icon + name entries; a click opens the page in the main area (the pane
  opened from it before, as it was left: `openFromBlock`, `PaneLeaf.block`), again while in front goes back to its home
  page. Each drag opens a new split at the tile's page, even beside a pane from the same tile. They share the
  tile id but navigate independently. A click prefers the focused copy, then one in the current tab. The tile is lit
  while its page is in front. Why: every page the person wanted to reach
  was a block, and the sidebar became a squeezed 资料库 page and folded headers under two lists (2026-12-10:
  "当我所有东西都要有一个入口的时候，全部挤在一起了，这让我怎么用呢？"). Only a list is worth a block's height; a page needs a
  way in. A part its panel marks `"page": true` is offered as a tile. Its state is kept apart from a block's
  (`#tile:<id>`): its default id is its page's name, which a block of that page usually has too, and in one slot the
  two were one thing, marked together in edit mode, opening one pane, the page the block moved to being the one the
  entry opened (2026-12-11, "如果有两个相同的元素，但是我是希望不互相影响").
- **`Stack`**: a column of sections sharing its height, anywhere in a page (a CodeView `sidebar` made only of parts:
  what `"list": false` was).
- **`UnderList` / `RightColumn`**: the regions Gerdr draws around a panel's page, under the sidebar's list (at most
  70% of it) and right of the splits. They portal into slots App puts there (`regionSlots` in the store,
  `UnderListSlot`, `RightColumnArea`). The right column is on every panel's screen; under the list needs a list, so a
  panel drawing its own pages (no CodeView: a blank one, 财务, 剪辑台) has only the right column. It was drawn beside
  panes only, and ⌥ on such a panel brought up the tray with nowhere to drop (2026-12-22). There are no panes to follow
  there: `<Assistant />` / `<Browser follow />` are the panel's own, a tile opens in Code, the column's slots are in
  Code's layout (lib/hostView.ts), and a hidden column leaves a strip to bring it back.
  The assistant of such a panel is a piece of that column, not a column of WorkView's: while the panel has no
  screen.tsx (and isn't `"chat": false`), Gerdr draws `<RightColumn><Assistant /></RightColumn>` for it
  (`DefaultAssistant` in LayoutEdit.tsx), and the first ⌥ change writes that out before making the step
  (`starter` in lib/screenEdit.ts). The person, 2026-12-22: "应该是整个积木面板都支持的右侧固定积木位置". Not a
  screen.tsx made with the panel: that file is never published, so an installed panel would have had no assistant. An
  agent's conversation asked for with no assistant on screen comes over the page (`peekUnlessBeside`). A phone keeps
  its 页面 / 助手 switch.
- **A panel of pages has splits through core `PagesView`** (`core/PagesView.tsx`, a new panel's layout.tsx): CodeView
  list="replace" with the menu as its list, its pages as panes, its own layout (HOSTED-CODE.md), like the Superagent and
  内容 (the person, 2026-12-22: 「我希望所有面板都有分屏能力」). Not done for a panel behind its back: its menu is inside its
  page, so Gerdr can't tell the two apart; it moves its menu into PagesView. `"chat": true` there is what puts its
  assistant in the right column by default (a panel with panes otherwise has none). A page that agent opens goes beside
  the tab in front (`browserOpened`), as WorkView's browser column is under the panes. A panel still drawing its own
  pages has nowhere to split, so its blocks don't offer 在右边打开 (it went to Code).
  On a phone both portal into the drawer (`DrawerSlot`) and each piece is a chip
  that opens it full screen as a pane.
- **Only one mount draws the regions**: the panel shown, on its own whole-screen mount; or the panel on its base's
  screen, on its hidden mount (`SCREEN_MOUNT`). Its own page stays mounted out of sight once it was shown, and its
  page in a pane is the same code: both drew the regions a second time (two tile rows, two right columns, 2026-12-10).
  Inside a region a piece counts as shown whatever its root's place is (`RegionShownContext`), and overlays go to the
  page's body, not the hidden root.

## A screen's additions: `ui/src/screen.tsx`

- **Every panel's screen takes additions, in a file that is the person's.** A mounted panel's entry draws its
  `ui/src/screen.tsx` beside its layout, out of sight (a `hidden` box, its own error boundary): only what it puts in
  `UnderList` / `RightColumn` shows, since those portal into Gerdr's regions, and only from the mount that stands for
  the screen. A broken one drops only the additions; its error is reported like a page's (`gerdr panel status`).
- **Why a file of its own** (the person chose it, 2026-12-10): ⌥ was first only on panels whose code was the person's
  (made here, or on another's screen), because an installed panel's code is its author's. Writing the arrangement into
  the author's `layout.tsx` works until the author changes the same file: a panel update rebases the person's changes
  on top (`git pull --rebase --autostash`) and a conflict undoes the whole update, so the Superagent, which updates
  with Gerdr, would stop at an old version. In a file no author ships, an update can't conflict; and arranging works
  the same on every panel (the person: "改 ui 是和面板无关的").
- **Kept out of the panel's git**: `/ui/src/screen.tsx` in the clone's `.git/info/exclude`, written by install
  (`excludeScreen`). So it doesn't count as an edit (`Source.Dirty`), isn't pushed with a panel the person publishes,
  and a panel's repository never carries one. An author who wants regions of their own puts them in their pages or
  layout; the person's go after them.
- Code is a panel too (2026-12-16, `internal/work/code.go`): its key is `<project>/.`, its directory the panels
  directory's `.code`, made on demand from `builtin/code` (a layout that is `<CodeView />`). So Code's screen takes a
  screen.tsx and ⌥ like any other. The person: "我想让 code 真的成为一个面板" — before, every screen feature needed a
  second way for Code (a panel with `"base": "code"` was the only way to add to its screen).

## A panel on another's screen (`"base"`)

- `"base": "superagent"` (a panel of the project) or `"."` (Code; `"code"` and unset, as older panels say, too). Picking the panel shows the base's screen, its very list
  and splits, not a copy (`workPanels` / `mode`, as picking the base would), and marks the panel
  (`store.composed[space]`): the mark lights its rail button and mounts its root out of sight (`ScreenAdditions`), so
  its `UnderList` / `RightColumn` draw on the base's screen.
- **One watcher keeps the mark honest** (`startCompose`, on every store change): the panel asked for as the one to show
  (the palette, a link, the phone's list all set `workPanels`) shows its base instead; once the screen is no longer
  its base (another panel, Code, a conversation opened elsewhere) the mark goes.
- `gerdr panel new <name> --base <panel>` writes ui.json `{ title, icon, base }` and a starter `screen.tsx` that only
  says where to add things; the template's files come in after it (`NewBasedPanel`).

## Sizes

- Every section is held at the height it shows and saved at it once let go (`slots[...].height`). Under the list each
  is as tall as its height and the first grows into the list; in the right column and a `Stack` they share the column
  in proportion, so a window's height change doesn't push the last one out.
- The line above a section is the **seam** with what is above it (the section before, or the list) and follows the
  finger: the one above gains what the one below loses. Changing only the dragged block's height made a squeezed block
  jump at the start and lag the finger.
- Dragging goes through the shared edge drag (`startColResize`, `COL_EDGE` in SidebarChrome.tsx): `touch-none` and
  pointer capture (without them a finger's drag became a page pan and stuttered, on a phone held sideways at 778px), at
  most once a frame, a wider grip for a finger.
- **The right column's width** (`slots[<host>#right].width`) is a flex basis, and App keeps the splits at least
  `MAIN_MIN` (200px) beside it: a saved width gives way on a narrow window instead of squeezing the splits, and comes
  back on a wider one. One width for every device.
- **The person hides the right column** to give the splits its room (2026-12-11: "不然当我想要分屏看东西的话，就太挤了"):
  the button at the end of its top row, ⌥⌘B (`toggleRight`), kept as `slots[<host>#right].folded` (`rightFolded` /
  `toggleRightColumn` in lib/compose.ts). Hidden it takes no room and what is in it unmounts, as what is under the list
  does while the list is hidden, so an assistant there no longer counts as beside and what another panel's page opens
  shows in that page's pane. For the screen's own panel, a conversation that must be seen brings the column back
  (`homeFolded`).
  The way back is a button last on the top-right pane's title bar, the end of the row where the column's own top row
  ended (`useTopRight` in Panes.tsx, measured: which pane that is depends on the splits).
- **The right column's first section is in the window's top row**, open or folded: its header takes the panes' title
  bar height (`usePaneHeadHeight`) and their bottom line, so the top row reads as one line (28px beside 40px looked
  unaligned). Every other header in the column is that tall too: with only the first one so, a column of folded
  headers had one taller than the rest. Under a folded first one, the next section drops its own top line.

## Following the main area

- What the main area is on (`lib/looked.ts`) is the panel of the pane in front (a panel's page; a conversation a panel
  started, e.g. a Superagent task) and, for a conversation, which one; a press in a pane or in a panel's section makes
  it that. A press while arranging doesn't.
- `<Assistant />` shows that panel's assistant: the page it names in its ui.json `"assistant"` (the Superagent: its
  secretary), else its Work agent's conversations (`PanelAssistant` in WorkView.tsx); `panel="content"` pins one. The
  person wanted the agent of what they work on beside it by itself (2026-12-09: "右侧布局应该和主布局有联动的关系").
- **What a panel's assistant is** (decided 2026-12-22): resident, for the person's work in the panel, as the secretary
  is; changing the panel is one of the things to ask it, not a second agent. On a panel of pages it has no conversations
  of its own: the list has them all, and the block shows one of them (marked there; its row goes to the block, the
  rest open as panes: a click puts the cursor in that chat and marks the row current, the pane in front a lighter tint,
  until a pane or another row is touched, `useColumnChat` in `lib/looked.ts`). They were two sets of the same agent, and the person couldn't tell which to use (2026-12-22;
  `useWorkChats`, `adoptChats` tags the ones from before). Every assistant's header has the same row: new conversation (none for one that is a page, the secretary's
  single conversation), ⋯ (history, a new one with another agent, open on the right), hide the column.
- `<Browser follow />` shows the page of what is in front: the one shown for it last, else the last its agent opened,
  whichever is newer; something with no page of its own leaves the page on show.
- **A page's pane has no agent of its own**; a panel's agent is a block of the right column. While one is there, folded
  or not, a conversation a page of that panel opens goes to it, and unfolds it (`setBesideAssistant`,
  `useAssistantBeside`, `peekUnlessBeside`); with none, it shows beside the page. The pane's bar used to have a robot
  button for its Work agent: the person saw one conversation twice side by side, and hiding it only while the block was
  open brought it back each time the block or the column was folded (2026-12-22: "面板自己不应该有 agent 才对").

## Edit mode (⌥)

- Holding Ctrl+Alt (⌃⌥) together, nothing else, for 2s turns it on (200ms brought it up on an Alt meant for something
  else; Alt alone, 2s, was still half of too many shortcuts, 2026-12-18), letting go of either turns it off (after a drag
  in hand lands; Esc and leaving the window too). ⌘K → 编辑布局 (the `editLayout` action, bindable in Settings → keys)
  turns it on until 完成 / Esc. On a touch screen a long press on a section's header
  turns it on until 完成. On any panel's screen, Code's too (what it writes goes to the person's screen.tsx), not
  under 768px.
- In it every piece is a handle with a ×, a tile has a button to become a section and a section of a panel's page one
  to become a tile, each region ends in a place to drop (an empty one is shown where the code has none yet), and a tray
  along the bottom (`LayoutTray`) holds what can be added: the following assistant and browser, each panel's parts
  (its home page as an entry only when it lists none: the Superagent's home is empty), each panel's assistant pinned
  (the part that is its page offered only as that), a browser of its own. One card per page: a block and an entry of
  it turn into each other, so offering both listed it twice (内容 beside 内容列表, 2026-12-11). The tray covers the bottom of the window rather than pushing it up (that resized every terminal and chat
  for the length of an Alt); the regions make room for it (`--compose-tray-h`).
- The tray is a row per source (General, then each panel), each card tagged block or entry, with a line of what it is
  where there is one (Gerdr's own; a part's ui.json `description`); resting the pointer on a panel's card shows its page
  live above the tray, an entry's laid out twice as wide at half size (`TrayPeek`, not kept when it goes). A title and
  "Entry" / the panel's name didn't tell the person what a card was (2026-12-11); a line made up from the kind only
  repeated the tag, so a part without a description has none.
- Where a dragged section would go, room opens, pushing the ones below down (a 3px line was missed, and at the right
  column's top it was cut off). Where a tile would go is a caret in the gap: a room wrapped the row, the column gave it
  height, and everything moved under the pointer, which then aimed two tiles later.
- **Nothing on screen changes from a drag.** Each gesture is a step (`Gesture`: add, move, remove, toTile,
  toSection) marked on its piece; what an addition or a move will put somewhere is drawn there, dashed, with a × to
  take it back (`Pending`), in edit mode and while its steps are shown. Without it a drop left no trace, the person
  dragged the same list in again, and the agent was asked to add it twice (2026-12-10); dragging an addition in again
  now replaces the earlier one (`recordEdit`). The instruction also says every component comes from `@gerdr/core`:
  with a panel's gerdr-core.d.ts not yet upgraded (a new UI before its backend), an agent went through the whole disk
  for a newer one.
- **Letting go of Alt makes the plain steps on screen.tsx at once, undoably.** `LayoutWindows` reads each panel's
  screen.tsx, makes on its text every step it can place (`applySteps`: taken out, moved, added, block ↔ entry) and
  writes it back over what it read (`setPanelScreen`; a 409 means someone, the panel's agent, changed it meanwhile:
  read again, made again). The pieces are found by what names them on screen: a Section / Assistant / Browser by its
  id, a Tile by its id or panel + path, a row of tiles by its tiles (the `tiles:` id), a region by its tag; each must be
  found exactly once and in plain JSX, not inside a `{condition}` or a `.map`, else the step is the agent's. A row of
  tiles or a region a step leaves empty goes too (an empty `<RightColumn>` still shows a column); a region the file
  has no element for yet is added beside the others; a panel with no screen.tsx gets one; the `@gerdr/core` import is
  kept in step. The rest of the file (the person's comments, whatever else their code does) is left as it was. Why:
  the person, 2026-12-11, "互相转换是不是用不着 ai 能力，我们可以直接改代码完成？", then picked every plain step made at
  once over an agent turn per step, which was seconds of waiting, and sometimes a misread step, for a line moved.
  The steps stay drawn as pending until the hot update shows them (else what was dropped blinked out first): the
  panel's page is remounted, and its old page stays on screen until the new module has loaded and drawn in its place in
  one frame (`MountRoot`, `MOUNT_DRAWN`); a change only to panels' files doesn't re-render gerdr's own page either
  (`internal/uisite/runtime.go`). Both had made one ⌥ change blink the window several times (2026-12-16). A toast
  says it is done, with 撤销; the tray offers 撤销上次改动 while it is the last change to that screen. Undo writes the
  text before back over the text after (not over a change made since) and gives the pieces taken out their state back
  (their slots are cleared with them: a browser's page closes). Any failure (a backend older than the UI has no such
  endpoint) leaves every step to the agent, as before.
- **What can't be made that way goes to the panel's AI window; the person only sends.** Each panel with such steps gets
  one window (`LayoutWindows`, `LayoutWindow` in the edit state): a new conversation with its Work agent
  (`startWorkChat`: its folder is the panel's; not made the panel's current chat, which the person keeps for their
  own work), with the instruction typed into its input box (`setComposerText` on the composer `mount:<id>`). The
  instruction is one line (change the panel's screen.tsx to match, the components from `@gerdr/core`) and the steps:
  the rest (made if missing; a piece another file draws, a `<Stack>` in a page, is the author's code and is asked about
  first; heights are state) is in the panel's AGENTS.md, and saying it again made a paragraph for one block added
  (2026-12-11). Each step names the code of each piece (`<Section id="log" panel="superagent" path="/part/log" />`), the region,
  and the piece it goes before by id (a row of tiles by its tiles' titles). It is the whole chat with its input box,
  floating over the bottom-right of the screen: dragged by its header, folded to a pill that says whether it waits to
  be sent, the agent is still at it or it is done. Before it there was a card listing the steps with a box for a note
  and 交给 AI, and before that the conversation opened in a split; the person (2026-12-10): "这个 ai 做成悬浮窗，不要右侧",
  then "不要第一个弹窗，而是直接出现第二个 agent 对话框，input 里面就输入好了更改。用户只需要点击发送". A note is now
  typed into the same box.
- **One window per panel, only on its screen.** Each panel has its own (the person: "不同的面板可以开自己的"), never
  several (the agent only edits the panel and doesn't stay: "一个弹窗就够了"); a later Alt on the same panel writes the new
  steps into the same window. Off that panel's screen, and while edit mode is on, it is hidden, not unmounted: back
  on the panel it shows as it was, with its scroll, draft and the dashed pieces.
- **Sent is: the box emptied and the conversation moved on** (`lastSeq` past the one when the draft went in). The box
  alone wasn't proof: the draft shared with other devices stood in for it for a moment on switching panels, and that
  threw the steps away. Once sent, the steps and their dashed pieces go and the screen follows the code by hot reload;
  the steps of a piece taken out drop its slot (a browser's page closes with it). Closing the window before sending
  throws the steps away.
- **A region the code doesn't have yet stays while steps into it wait**: edit mode shows an empty one to drop into
  (`EmptyRegion`); once Alt is let go it stays, with the dashed pieces, until they are made or sent (`usePendingInto`). On a
  panel's first ⌥ there is no screen.tsx, and what was dropped vanished on letting go.
- **A row of tiles has an id from its tiles** (`tiles:<tile ids>`): `useId` changed when the region moved to another
  mount (switching panels and back), and the dashed tile added before it lost its place.
- Code in the instruction is in backticks: the chat draws it as Markdown, and bare JSX vanished as HTML.

## Where state lives

- **Slots** (`Layout.slots`) in the layout on screen: the base panel's own layout when it has one
  (docs/dev/HOSTED-CODE.md). `server/browserpanes.go` counts a browser section's page as open through `slots` in
  Code's layout and in every panel layout, so it isn't closed as orphaned.
- **ui.json writes** (`SetUIPrefs`, `writeJSONMap`): one at a time (`uiPrefsMu`), each replacing the file whole (a
  renamed temp file). Written in place, an overlapping write read it empty, took it for broken and wrote its own key
  alone, and the panel lost its title and icon (内容看板, twice, 2026-12-10; TestUIPrefsOverlappingSaves).

## A panel's page outside its own screen

The same React root as its own screen (`WorkView` `MountRoot`), told where it is: `usePanelPane()` from `@gerdr/core`
is null on its own screen, `{ id, place: "pane" }` in a split (`PaneLeaf.panel`), `{ id, place: "side" }` in a
`PanelPart` / `Section`.

- **The page lays out by its box**, not the window. The panels measure their root; `md:` follows the window and is
  wrong there. `layout.tsx` leaves out its own menu outside its screen.
- **Parts are files** (`work.fileParts`): every page in a panel's `ui/src/pages/part/` and every component in its
  `user/ui/parts/` (the person's own, drawn at `/_user/parts/<file>` by core `UserView`, internal/uisite). The `/** */`
  comment heading the file says how it shows (`partDoc`): first line the tray's description, `@title`, `@en Title —
  line`, `@page` for a whole page, `@icon`, `@order` (the tray's order; by file name without); read as text, as the tray lists parts before any is loaded. Edit mode offers
  them, and a section takes its title and icon from there. Why files and not a ui.json list (2026-12-18): the person's
  own blocks have no ui.json to be listed in, and a list beside the files was one more thing to keep in step; a page
  outside `part/` is offered by a one-line re-export there. ui.json `"parts"` still works for older panels: a path it
  lists keeps its entry.
  The Superagent offers its secretary and 去向, 内容 its list and conversations.
- **`useOpenPage()`** (inside another page or a section, and in a panel's own list in its own Code, CodeView's
  `sidebar`: `CodeSideContext`) opens a page of the panel in a split on the right, so an item clicked in a narrow list
  opens beside it.
- **What a piece opened is the piece's, not a list's row** (ui/src/lib/shownPieces.ts). A pane a piece opened itself
  (a Section's ⋯, a Tile: `PaneLeaf.block`, its slot id) or one a page drawn in a piece opened (an article picked in
  the 内容 block: `PaneLeaf.from`, `pagePiece(key, path)`, the panel and the piece's page) is left out of the lists
  while a piece on screen leads back to it: the sidebar's workspaces, and `useCodeRows()` marks it `inBlock` for a
  hosting panel's list (the Superagent's 其他). The piece lights what is in front and a click there brings the pane up,
  so a row of its own showed the 内容 block's articles a second time (2026-12-11: "我在内容打开的东西，会出现在
  other"; "内容列表本来就有入口了，再来一次是不是就重复了"). Pieces say they are drawn as they mount (Section and
  Assistant for their page too, so a folded block still counts): a block taken out, its screen not the one shown, the
  right column hidden, and the panes are listed again, nothing open out of reach. `from` is by page, not slot: the
  Superagent's screen and a panel laid out on it each have a 内容 block, and by slot the articles came back under 其他
  on the other screen, beside the list showing them. A pane reached again from a piece while what it recorded isn't
  drawn (another list, a block since taken out, an old block id) is recorded under that piece (`openPanelView`):
  otherwise a pane opened before this stayed a second row for good.
- **`usePageTitle(title)`** (only in a split): the page names what it shows (`PanelView.title`), so the pane's head, its
  row and its tab read "串门…" rather than "内容 · 内容列表". Dropped when the page moves on.
- **A page in a pane can go back** to the page it was opened at (`PanelView.home`): the pane bar's "‹" once it has
  moved on (`panelAway`, `panelHome`), and a tile clicked while what it opened is in front. A panel
  whose pages have a way back of their own says `"ownBack": true` in ui.json: no "‹" over them. Gerdr steers the page
  through its pane's path: `MountRoot` sends the page's router there (`createApp({ onRouter })`,
  internal/uisite/routes.go).
- **A file that is a page** (ui.json `"files"`, ui/src/lib/panelFiles.ts): a path to it clicked in a chat opens the
  panel's page (`openPath` → `openPanelView`), ⌥-click beside, for panels of the project on screen. No link scheme of
  our own: agents already write the file's path, which also works in old replies and for agents outside the panel.
- **On a phone** there is no right column: the assistant's chip in the drawer shows it over a page of its panel
  (`openAssistant`, `PanelView.assistant`, not drawn on a wider screen).
- **What's on screen** (`useScreenContext`) is the latest page that is on screen now: an article left in a background
  tab went along as "what I'm looking at" while the person looked at a conversation (2026-12-10).
- **Messages**: every page of a panel posts on one window, so the bridge's messages carry `project` and are routed to
  the place touched last (`lib/panelMessages.ts`). A conversation a page in a section asks to show goes beside a split
  of that panel, else a new split opens: a section has no room for a chat.
- **Overlays**: a split's root is transformed so the page's fixed overlays stay inside it; a section's isn't, so its
  dialogs cover the window (a dialog inside a 260px block was unusable).
- **On a phone**, a panel's `<PhoneBar>` header in a pane or section gets a strip shaped like Gerdr's top bar
  (core/phoneBar.tsx). Alone in its tab, the pane draws no title bar: Gerdr's top bar names it and carries its ×.
- **Older Gerdr**: a panel that uses these imports `@gerdr/core` as a namespace and checks the export exists; a named
  import of a missing export stops the page from loading.
- **It outlives its place** (`lib/keptPages.ts`). Gerdr unmounts a split or a section for its own reasons (only the
  last `keepTabs` tabs stay mounted, a panel's own panes leave with it, a moved pane is re-parented). The page's state
  lives only in its root, so it came back reset (a folder opened in the 内容 pane closed again after a look at a few
  tasks, 2026-12-09). Now the root is kept out of the document and put back when the place mounts again (by panel,
  place and id), scroll positions included. It goes for good when its pane is in no layout, when its module is
  replaced, or past the 8 kept longest.
