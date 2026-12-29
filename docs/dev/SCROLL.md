# 对话列表的滚动：闪、跳、停不到底，怎么复现、怎么查

对话是虚拟列表（our own `ui/packages/chat/src/components/ChatList.tsx`; it was react-virtuoso until fb9189f, the
old code is in git history）：只挂屏幕附近的行，滚出去的卸掉，
卸掉的行用记下的高度垫着占位。所以**任何一行「记的高度」和「实际高度」对不上，滚到那儿就会跳**；
任何一次「布局变了但 scrollTop 没跟上」，眼前的内容就会被推走。这类问题肉眼只看得到「闪了一下」，
靠猜几乎改不对（4caa31c 之前在补偿逻辑上打过好几轮补丁，都是在别处跳得更厉害）。办法只有一个：**逐帧量**。

`tools/scrolltest/` 是这套量法的脚本。改虚拟列表、对话里会变高矮的东西（Markdown、代码块、图片、折叠组）、
滚动 / 贴底 / 分段加载之后，跑一遍对应的场景。

## 怎么跑

```bash
cd tools/scrolltest && npm install          # 只装 playwright-core，用系统的 Chrome（和 Electron 一样是 Chromium）
gerdr session list                           # 找出闪的那个会话的 id
node setup.mjs <会话 id> [<会话 id>…]         # 复制进 ~/.gerdr-dev，一个会话一个 tab（调试实例要先停着）
make dev                                     # 回仓库根起调试实例（7871，界面直接用仓库的 ui/，改了热更新）
node tabs.mjs                                # 然后跑场景，见下表
```

The scripts still find the old react-virtuoso list too (`[data-virtuoso-scroller], [data-chat-scroller]`), for
checking out an older commit. If the debug build doesn't compile (someone else's work in
progress), start the installed binary instead: `GERDR_UI=$PWD/ui GERDR_DIR=~/.gerdr-dev GERDR_PORT=7871 gerdr`.
Beside the unified sidebar there are no numbered tab labels (the tab bar is hidden); `tab(page, n)` then switches with the `selectTab` action (Ctrl+<n>) instead of a click.
Run `panes.mjs` / `tabs.mjs` / `open.mjs` last or `setup.mjs` again after them: they leave the debug layout split or
on another tab, and the scripts after them find no chat.

脚本只对着调试实例（`~/.gerdr-dev`、7871）跑，指到正在用的 7870 会拒绝：它们会点 tab、改 keepTabs，会把用户的布局点乱。
换实例用 `SCROLLTEST_PORT` / `SCROLLTEST_DIR`（**不读 `GERDR_PORT` / `GERDR_DIR`**：在 Gerdr 里跑的 agent 环境里
这两个指着正在用的那个）。每个脚本有问题时退出码是 1。

| 场景 | 脚本 | 查什么 |
|---|---|---|
| 打开会话 / 切回来那一下抖 | `open.mjs [--tab=1] [--reload]` | 重新挂载（keepTabs=1）或整页加载时逐帧看跳没跳、最后在不在底 |
| 切 tab 回来不在最底下 | `tabs.mjs [--keep=1]` | 来回切，16 / 150 / 600 / 1500ms 各量一次离底部多远 |
| 滚着滚着一闪 | `fling.mjs [--tab=1] [--from="某段话"]` | 触控板式甩动（一串递减的滚轮），逐帧看内容有没有不跟着滚动走 |
| 翻到顶补一段时跳 | `fling.mjs --to-top` | 一直往上甩到头，分段加载每补一段都看一遍 |
| agent 输出时内容在动 / 不跟底 | `stream.mjs --at="用户说的话" [--up=600\|0]` | 截到那句话，后面那一轮流式灌进去；往上翻着看内容动没动 / 贴着底看跟没跟 |
| Phone: the soft keyboard's resize frame is slow (the composer stalls as it goes down) | `grow.mjs [--cpu=4] [--low=462] [--high=778] [--why=25]` | Traces each page height change and sums style / layout / script; `--why` prints what scheduled each style recalc (ANDROID.md "Soft keyboard") |
| Phone: switching panes shows a mid-chat frame, then snaps to the bottom | `panes.mjs [--stream] [--cpu=4] [--ro]` | One tab split in two, phone viewport, focus flipped back and forth (only the focused pane is drawn, so each switch remounts). `--cpu` slows the CPU like a phone, `--stream` feeds output in while switching, `--ro` judges the painted frames |
| Phone main view: quick swipes between conversations flash a blank page | `swipe.mjs [--cpu=4] [--rounds=3]` | Swipes the phone's main view (PhonePager.tsx; it replaced the phone overview on 2026-11-26), three pages one way and back in quick runs, counts frames with an empty page on screen. Neighbours not mounted yet mount once the track rests, so a run of quick swipes past them can count blank frames; the overview's snapshots (`Snap`) went with it, bring them back if this shows up (the overview measured 320 → 46 frames at `--cpu=4` with them) |
| Can't scroll up from the bottom, gets pulled back | `scrollup.mjs [--step=40] [--steps=25]` | Small wheel steps up from the bottom must stick. Run it after touching anything that keeps the chat at the bottom: the first 80px up still count as at the bottom, and the virtual list resizes on every step |
| Scrolling up while a reply streams in gets pulled back | `streamup.mjs [--step=30] [--steps=5] [--gap=1500]` | Small wheel steps up from the bottom with pauses longer than 600ms while output keeps arriving. Leaving the bottom goes by direction, not distance: any user scroll up leaves it, only scrolling back down (or reaching the very bottom) re-sticks (`syncBottom`) |
| Labs "stop at the start of long text": a long text being written stops following at its start | `readtop.mjs [--off] [--back] [--height=700]` | Replays the turn with the longest stretch of text and samples every 50ms: once that text is taller than the screen its start must stay `READ_GAP` (40px) from the top and nothing may move after that; `--back` presses ↓ halfway and checks the same text then follows the bottom again; `--off` shows the old behaviour (its start runs off the top). Design notes on `readCap` in ChatList.tsx |
| Phone: a finger drags up a little mid-reply and stays down; the text under it bobs or runs on | `touchhold.mjs [--up=40] [--hold=3000] [--creep] [--height=462] [--cpu=4] [--ro]` | Touch drag (CDP touch events, phone viewport) from the bottom while a reply streams in, then holds still: no row may move. `--creep`: the finger keeps inching up the chat while held (the content may only follow it); `--height=462` is a phone with the keyboard up. `--up` under ~15px is eaten by the touch slop; `--up=-40` pushes up at the bottom and slips back 1px as it lifts (that slip flings the chat up ~10px by itself), `--taps=3 [--gap=80]` repeats it quickly. When nothing scrolled it checks instead that the jump-to-bottom button never shows, with the finger down or after it lifts; after a real drag, that lifting doesn't stick the chat again (`--back`: dragged back to the end first, it must). Use `--wait=10000` if the reply isn't a screen tall yet when the finger lands |
| Phone: a drag starting on an audio / video player can't leave the bottom, pulled back on every step | `audiotouch.mjs [--up=40] [--hold=400]` | Appends a message with an audio player at the end, drags from the player's middle (holding still halfway) and lifts: the chat must stay off the bottom with the button showing; dragging back down from the player must stick again. The player's built-in controls take the touch, so the page sees no touch events for it (see below) |
| Not scrolling: two videos / sounds playing at once (`ui/src/lib/onePlayer.ts`) | `oneplayer.mjs --v1=… --v2=… --a=…` | Appends a message with two videos and an audio, plays them in turn and against `g.audio`; only the last started may play |
| Not scrolling: a sound goes on after its tab / panel / the App is out of sight (`ui/src/lib/onePlayer.ts`) | `offscreen.mjs --a=… --panel=<folder name> [--phone]` | Two sessions and a panel. Plays a sound in a chat, then switches tab, panel, hides the document: each must pause it, and scrolling past it in its own chat must not |
| Not scrolling: Space on a video scrolls the chat or is typed into a composer (`ui/src/lib/onePlayer.ts`) | `playerspace.mjs` (after `gen.mjs --turns=2`) | Two conversations side by side, either one focused: Space after a click / drag on the timeline must play, then pause, with the chat still and the composers empty |
| Phone: reading a reply as it's written, dragging / flicking now and then; whole screens jump | `touchscroll.mjs [--at="what the user said"] [--fling] [--cpu=4]` | Plays a turn back like `/replay` while dragging, checks every frame, and fails on a whole-chat remount mid-reply (laptop Chrome measures fast enough that no frame shows it; a phone jumps). Use `--at` the turn the user saw it in, steers included |
| The jump-to-bottom button stutters on the way down | `tobottom.mjs [--mobile] [--cpu=4] [--screens=20]` | Scrolls ~20 screens up (wheel, or a touch gesture with `--mobile`), presses the button and checks every frame: only ever moving down, no frame standing still or moving over 400px after the first, none over 50ms, ends at the bottom. rAF frames: a scroll resizes nothing, so `--ro` would see none |
| Phone: typing at the bottom of a chat; the chat jumps a line on each key | `keyboard.mjs [--type] [--cpu=4]` | The chat changes height while a reply plays (the keyboard / IME candidate bar coming and going): every painted frame must stay at the bottom. `--type`: types on the composer's second line and fails on any scroll event that leaves the bottom on its own (the composer's measuring clamped the chat, see below) |
| Rows with images grow back each time they scroll into view | `images.mjs [--delay=200] [--rounds=6] [--width=390]` | Appends a message with three images (responses held back `--delay` ms), lets them load, then scrolls them out of the rendered range and back: no row on screen may change height. Run it after touching how `chat/ChatMedia.tsx` sizes images |
| A broken image / video makes the chat jump | `media.mjs [--src=/tmp/x.png] [--tab=1]` | Appends a message with missing media, parks it mid-screen, watches through every automatic retry, then scrolls it out and back in. Run it after touching `chat/ChatMedia.tsx` |
| At the bottom, expanding a folded row: no jump-to-bottom button, then a snap to the end ~1s later | `expand.mjs [--tab=1]` | Clicks the lowest collapsed toggle on screen while at the bottom: from the first sample on the chat must be off the bottom with the button showing, and stay put for 2s; collapsing it again must land on the end with the button gone. Expanding leaves the bottom (`holding` in `sync`); staying stuck only postponed the snap to the next sync after the 500ms hold. A layout change that puts the chat at the end sticks it again (`sync`): the clamp reads as a move up, so `onScroll` never did |
| Phone: select text, scroll a few screens, drag a handle: the selection jumps to a strange range (from the page header on) | `select.mjs [--screens=4] [--up]` | Selects text on screen, drags the chat on by touch, extends the selection there, then does what Android Chrome does on a handle move: places the other end again from its handle's screen point, which after scrolling is clipped and lands on the header. The selection must still start in the row it was made in. Two causes, both in ChatList.tsx: `held` keeps the selection's rows mounted (an unmounted row moves that end onto the list); the selectionchange handler puts an anchor that left the rows back (the header case, measured with a trace on the phone) |
| Switching tabs is slow (not a scroll problem, same tooling) | `gen.mjs` then `tabswitch.mjs [--dev] [--cpu=4] [--keep=6]`, `tabrenders.mjs [--first] [--owners=Tooltip] [--why=SessionPaneView]`, `tabprofile.mjs [--first]`, `tabfirst.mjs`, `tabrows.mjs`, `mdbench.mjs` | `gen.mjs` writes synthetic sessions (images, videos, long text) as tabs; `tabswitch` times each switch to the first painted frame with long-animation-frame attribution; `tabrenders` counts React renders per switch (+ = mounted), where a component re-renders from and why (props / context / state); `tabprofile` writes a CPU profile; `tabfirst` profiles only the switch → painted window of first visits and sums busy time by what it was doing; `tabrows` shows the rows a first visit mounts, commit by commit, and how many end up on screen (a cold open paints only the screen's rows, the overscan two frames later); `mdbench` times one message's Markdown step by step. Findings and what is left: docs/dev/todo/tab-switches.md |
| Pinned to the bottom after opening, the text shakes and the scrollbar jumps while the rows off screen are measured | `settle.mjs [--reload] [--up=150] [--nudge] [--x= --y=]` | Opens a chat cold (switch, or `--reload` with every older segment loaded first, as a page reload with the transcript cached) and watches it for a few seconds: no row on screen may move by more than 0.2px, none may be drawn over another, the content's height may barely change. `--up`: scroll up while the measuring still runs. `--nudge [--frac]`: a row above the screen grows and shrinks by half a pixel, the box made a fraction of a pixel tall with `--frac`; the text must not move at all. `--x/--y` picks the chat in a split (a 432px column at x=1640 by default, like a panel's chat column) |
| Following output at the bottom, the content seems to move up then back down a little (a probe's rAF samples: -57px then +16px) | `bounce.mjs [--tab=2] [--cpu=4] [--width=900]` | Replays a turn at the bottom, records rAF and painted frames; fails if a painted frame shows the content moving back down. A new row at the end is placed at its estimate and measured in ChatList's ResizeObserver before paint: rAF frames run before that and see the estimate (one 16px move back per replay), painted frames never did (2026-11-16, CPU 4x, 900px too). Judge such reports from painted frames |
| Reading mid-chat while a reply streams in below, the text shakes | `midstream.mjs [--at="a later user message"] [--up=600]` | Scrolls --up px above the bottom, replays the turn after --at, records rAF and painted frames: no row on screen may move by more than 0.2px. Exits 2 when the chat is too short to sit mid-chat (pick a later turn) |
| Mid-chat, open a subagent's conversation and come back: the chat is somewhere else | `subback.mjs [--frac=0.15] [--mode=code\|remount\|both] [--same=1]` | Parks mid-chat (the default run loads older parts on the way), then "查看对话" in Code (a split pane) and an unmount / remount like a panel's SessionChat (a tab switch with keepTabs 1); the top row must come back by key and offset. `--same`: tab 2 shows the same session, so it stays watched while unmounted |
| 某一行自己变高矮 | `rows.mjs [--tab=1]` | 行挂上后高度变没变（DOM 没变也会变）、Virtuoso 记的高度和实际对不对 |

用户说「就在这儿闪」：拿那个会话，`fling.mjs --from="那段话"`，先翻到那儿再甩。闪不闪跟内容关系很大，别拿别的会话代替。

When the phone shows what the scripts don't, measure on the phone: put a trace into ChatView (every scroll event,
every `scrollTop` / `scrollTo` / `scrollBy` with a short stack, input direction, at-bottom changes), collect it during
`/replay` and POST it to `/api/ui/errors` under a `build` that isn't the current one: the server logs it to
`~/.gerdr/logs/gerdr.log` and the rescue panel never shows it. That is how Virtuoso's compensation below was caught;
neither cause showed in headless Chrome (an 860px viewport, no keyboard).

To try it by hand (on a phone too, against the Gerdr you use): type `/replay` in a chat. It plays the latest turn with
some length back in that window only, about 150 characters a second, then puts the log back (`store.replayLastTurn`;
no agent, nothing sent).

## 量的是什么（`lib.mjs` 的 analyze）

每个 `requestAnimationFrame` 记一帧：scrollTop、总高、列表是否还 `visibility: hidden`、屏幕上每一行的 top 和高度。
相邻两帧都在屏幕上的同一行，屏幕上挪了 `vis`、scrollTop 变了 `ds`：

- 人没在滚：`vis ≠ 0` 就是跳（贴着底、正好跟着 scrollTop 走是在跟新输出，不算）。
- 人在滚：正常 `vis = -ds`。`vis + ds ≠ 0` 说明这一帧布局也变了；`vis ≈ 0` 是有人补过了（compensated），
  否则是跳。补的那一帧人还在甩，剩一点和滚动同方向、不超过一帧甩动量的 `vis` 也算补过了。
- 两帧没有一行相同：整屏换了内容（swapped）。

**认行用 `data-item-index`，别用 `data-index`。** `data-index` 是在当前数据里的位置，往前补一段就全变了；
`data-item-index` = firstItemIndex + 位置，补的时候同一行不变。界面代码里也一样（下面「往前补一段」）。

列表还 hidden 的帧不算：Virtuoso 定好初始位置之前把列表藏着，这期间跳多少都看不见。

## 哪一帧画出来了

rAF 里看到的不一定是画出来的。一帧的顺序是：rAF 回调 → ResizeObserver 回调 → 画。
Virtuoso 在 ResizeObserver 里量行高、改布局，所以 rAF 里看到「对的」，画出来可能是错的；反过来 rAF 里看到错位，
如果后面 ResizeObserver 里有人补了，画出来又是对的。

要确认：`startFrameLog(page, { ro: true })` 另挂一个 ResizeObserver 记一份（`window.__roFrames`）。它比 Virtuoso 的晚建，
同一阶段按创建顺序排在后面跑，记到的就是这一帧要画的样子。录屏（`launch({ video })`）也行，但 headless 录屏帧率低、
压缩，几毫秒的一帧常常录不到，只适合看「空白了几帧」这种。

修的时候同理：**要赶在画之前补，就在 ResizeObserver 里补，而且这个 observer 要比 Virtuoso 的晚建**
（这时 Virtuoso 该补的已经补完，只补它漏的）。放在 rAF 里补，一是晚一帧、错位先画出来了，二是抢在 Virtuoso 前面，
它本来会补的被补两遍。

## 踩过的坑（都是逐帧量出来的）

- **Shaking at the bottom while the rows off screen are measured** (`settle.mjs --reload`, from a scroll probe add-on in
  the user's page: a panel's chat column, 435px, 192 rows from the cached transcript). After a cold open ChatList
  measures the rows it never mounted in idle batches of 6. Each batch changed the content's height (rows estimated at
  60px, really hundreds): ~25 changes in a second, 11.9k -> 15.5k px. The rows on screen held still to the pixel, but
  not below it: every change put scrollTop back at the end, rounded to a device pixel, and the text moved 0.2-0.96px up
  or down each time, which reads as shaking; the scrollbar thumb jumped with every change too. A probe with a 1px
  threshold saw nothing. Now rows measured off screen while stuck at the bottom keep their size pending (`pending` in
  ChatList.tsx): the layout uses them only once every row is measured or the chat leaves the bottom, so the height
  changes once; meanwhile they're hidden while mounted (they sit at the estimate, drawn at their real size). Estimates
  are the mean of measured rows of the same kind, not 60px.
  That still moved the text once, when the pending sizes came in (the probe, tracing every frame of the first 3s:
  -0.49px on every row at that moment; only some rows visibly jumped, each being positioned on its own). The cause
  under both: rows measure to fractions, the content's total did too, and scrollTop at the bottom is whole, so the
  rows' distance from the end moved by the total's fraction on every change. The layout now rounds the total up to a
  whole pixel and puts the fraction above the first row (`settle.mjs --nudge`: half a pixel added above the screen
  moved the text 0.5px before, 0 now).
  Then a panel's task drawer still flashed after sliding in (the probe again): its chat box was 792.5px tall, and
  `clientHeight` rounds, so ChatList put the end at 11660 while the browser's real end was 11660.5. Whenever the
  content got shorter the browser clamped scrollTop to 11660.5, and ChatList wrote 11660 back: a device pixel up and
  down. The end now comes from the box's laid-out height with its fraction (`getComputedStyle`, not
  `getBoundingClientRect`: the overview scales its tiles). **Headless Chrome can't show this**: it keeps scrollTop
  whole (1000.5 reads back 1001), the user's Chrome on a Retina Mac doesn't. Measure such things in the user's page.
  Estimates for rows never measured are the median of their kind now, not the mean: the drawer's first measured rows
  held one 1700px reply, and the mean made every row above it 4.7k px too tall in all. A kind's own median needs 5 of
  its rows measured (two long user messages on screen made 45 user messages above 97k px too tall), else the median of
  all measured rows.
  The whole-pixel total's pad above the first row brought its own shake: reading mid-chat while a reply streamed in
  below, the pad changed with every chunk and moved every row by 0.3px (the anchor in sync leaves moves under 0.5px
  alone; `midstream.mjs`). The pad now only changes while stuck to the bottom; off it, the fraction goes below the last
  row.

- **Coming back to a chat whose log was pushed again lost its place** (user report from a panel: open a subagent's
  conversation, go back, the main chat is somewhere else; `subback.mjs`). Not the list: re-watching a session sent its
  whole log again from the latest part whenever the page's seqs were at or below the hub's `bootSeq`, i.e. for every
  session idle since the backend started. The older parts the user had loaded were gone, and the remounted chat put
  back a pixel offset (`scrollMem`) into a log 10-20k px shorter. `Hub.eventsAfter` now trusts seqs this same
  connection was sent (`Sub.logged`); a new connection (reconnect, restart) still gets the tail. A panel's `SessionChat`
  stays watched while it shows the subagent, but its `jump` ran again on the remount: it is now done once.
- **代码块的 `content-visibility: auto`**（streamdown 写的行内样式，占位 200px）：屏幕外的块浏览器不排版、按 200px 算，
  滚近了才排成真实高度。虚拟列表提前挂上的行被量成占位高度 → 往上翻一闪一闪。同一行 899 → 753px，DOM 一个字节没变。
  `index.css` 里用 `!important` 压成 visible。再出现「DOM 没变、高度变了」先查这类：`content-visibility`、懒加载图片、字体。
- **Videos in the chat (`<video>`, `chat/ChatMedia.tsx`)**: until metadata arrives a video is the browser default
  300x150, then it grows to its real size (320px tall here). Every remount in the virtual list starts over, so each row
  with a video swung by ~170px (a row with five videos by 840px) and the list jumped whenever it scrolled past. The box
  is now reserved from the aspect ratio (remembered per URL, 16:9 until known). Second trap found on the way: the
  wrapper was `w-fit` and the video's width a percentage of it, so the wrapper took the video's 300px default width and
  the reserved box came out half size. Anything sized as a percentage of a `w-fit` parent has this loop.
- **Images in the chat (`<img>`, `chat/ChatMedia.tsx`)**: an image has no size until it loads, and decoding lands a
  frame or more after mount even from the memory cache. Every remount in the virtual list started the row without its
  images, then grew it back image by image (a row with three screenshots 1290 -> 2292px in steps, scrolling a real
  session; 623 -> 1371px in `images.mjs`, about every other pass). `loading="lazy"` made it worse: rows mounted beside
  the screen to be measured never loaded theirs. The box is now reserved from the natural size, remembered per URL
  after the first load (`aspect-ratio: auto w / h` plus a width with no percentage in it, since the wrapper is `w-fit`),
  and images aren't lazy. An image never loaded on this page still grows once.
- **Bottom-follow lagging behind a row that grew** (phone pane switch, `panes.mjs`): the user's screen recording showed,
  after each switch, one or two frames of content from a few screens up, then a snap to the bottom. Following the
  bottom relied on `totalListHeightChanged`, which Virtuoso only calls after it has measured and reported the new total:
  one to several frames after the row actually grew (a remounted row going from its estimate to its real height, the
  last row growing under a streaming reply). Those frames were painted short of the bottom. ChatView now also sticks
  to the bottom from a ResizeObserver on the item list created after Virtuoso's (in an effect), so it runs before paint
  with the same conditions, plus two: the content height must actually have changed (the item list also resizes when
  rows mount / unmount while scrolling; reacting to that pulled every small scroll up back to the bottom, caught by
  `scrollup.mjs`), and no user input on the scroller in the last 600ms. Headless Chrome on a laptop only shows this with `--cpu=4` and `--ro`: in rAF frames the lag
  shows up with or without the fix, in the painted frames only without it.
- **Broken media retrying in place** (`chat/ChatMedia.tsx`, `media.mjs`): a failed image was remounted for each
  automatic retry (1s, 3s, 8s), so its row went broken-image -> reloading -> failed-chip, each a different height, and the
  virtual list restarted the whole cycle whenever the row scrolled back into view. Now the first failure switches to a
  fixed-height chip (spinner while retrying, "can't open" after), retries probe in the background (`fileStat` for
  local files) and only put the media back once the file is there, and the failure state is kept per URL across
  remounts.
- **A short scroll up mid-reply pulled back to the bottom** (`touchhold.mjs`): two causes, both needed fixing.
  (1) Leaving the bottom was read from the scroll event, which lands a frame after the input; a push to the bottom from
  new output in between undid the move, or landed on the very bottom afterwards and re-stuck it. Now the input itself
  decides (wheel up, finger dragging down, ↑ / PageUp / Home: `trackScrollDir`), and for 600ms after a move up landing
  on the bottom doesn't re-stick. (2) Virtuoso's `followOutput` as a function is only asked for a new row: when the
  list merely grows while Virtuoso counts itself at the bottom (its 80px threshold) it scrolls down for any value but
  `false` (`autoscrollToBottom`, "SIZE_INCREASED"). So off the bottom ChatView passes `false`, not a function returning
  false. Long drags (> 80px) never showed it, which is why "a long drag holds, a short one bobs".
- **A steer waiting at the bottom remounted the whole chat on every tool call** (`touchscroll.mjs --at=…`, from a phone
  recording where whole screens jumped while reading). A queued steer's bubble and the working row are the last two
  rows, so each new tool call changed the third row from the end, which the "rows changed in the middle, measure again"
  rule (`setMeasured(false)`, every row mounted and measured) took for a structural change. Now only a change above the
  first mounted row counts: from there down rows are measured as they are, and a change below the screen moves nothing
  in view. Strictly above: with `>=`, older messages put in front while scrolled to the top (row 0 changes, row 0 is the
  first mounted) skipped the measuring and `fling.mjs --to-top` jumped.
- **Virtuoso's "upward scrolling compensation" is off; ChatView keeps the top row in place itself** (trace from the
  user's phone, keyboard up so the chat was ~290px tall). While the last scroll went up, Virtuoso `scrollBy`s every
  change of its idea of the total height, as if rows above the screen changed. Two ways that was wrong: a reply being
  written grows at its bottom, below the top of the screen (taller than the screen, so its top was above it), so the
  text ran forward a line (+25.5px) every ~150ms while the user dragged up; and its per-index sizes went stale as rows
  shifted (a steer landing, tool rows coming and going): `scrollBy -225` four times in a second while the real height
  grew 40px each, throwing the user back to their own message. `keepBottomOnShrink` now drops Virtuoso's `scrollBy`
  except while older messages go in front (`settle` works with that one), and `keepAnchor` does the job: the row at the
  top of the screen, by key (`data-chat-row`), keeps its place on screen when its place in the content moves (rows
  above really changed). Run from the list's ResizeObserver, the MutationObserver on its style (top padding) and
  onScroll; the user's own scrolling moves no row within the content, so it isn't undone. A first try that tallied
  height changes below the top and swallowed matching compensations missed both: the compensation comes up to a few
  frames after the resize, and the stale-size ones match nothing. Switching compensation off without `keepAnchor`
  showed in `touchscroll.mjs`: rows above that really change while a reply streams (-229 / +501px) jumped.
- **The composer measuring itself clamped the chat a line short of the bottom.** `fitHeight` set the textarea to
  `height: auto` and read `scrollHeight`: in that forced layout the box is one line tall, the chat above a few lines
  taller, and the browser clamps the chat's scroll position to the new bottom; it stays there when the box grows back
  (measured: 196px off the bottom). Only from the second line on (on the first, "auto" is one line anyway); the chat's
  size is the same before and after, so no ResizeObserver hears of it. The box around the textarea is now held at its
  height while it measures. Rows in rAF frames lie here too: judge painted frames (`--ro`) or the scroll events.
- **Touches judged by the finger's direction left the bottom at the bottom** (phone screen recordings: the
  jump-to-bottom button flashing or staying up while already at the very end). A finger pushing up where nothing can
  scroll, jittering, or slipping back as it lifts all read as "scrolling up"; rounds of direction thresholds and
  re-stick timers each left a hole (quick taps, the lift's fling, a drag back down to the end). A 16px "still at the
  bottom" threshold after that snapped deliberate small pulls back to the end (a trace from the phone: `up=12`, back to
  the end on lifting). Now "at the bottom" is a position, for touches as for everything else: within `END` (2px) of
  the end. A touch (touchstart until its fling settles, `touch` in ChatList.tsx) leaves the bottom once the user
  scrolled the chat off the end, and sticks again when it ends at the end. Touchmoves aren't read. Checked by the
  button matching the position: `touchhold.mjs --up=-40 [--taps=3]`, `--up=20`, `--back`; `flick.mjs` (quick flicks
  up and down, real touch flings).
  Then a slow drag couldn't leave the bottom at all: each scroll event of a slow finger on a dpr-3 phone is a third
  of a pixel, under the "scrolled up by more than 0.5px since last time" test, and while stuck every one was put back
  on the end, so it never added up to `END`. Now, while a touch runs, the stuck chat keeps the finger's offset (up to
  `END`) instead of snapping back, and leaves the bottom by its distance from the end we last placed, not by the step
  between two events. `touchhold.mjs --slow --up=30` (a third of a pixel every 50ms).
- **TanStack Virtual, tried in Labs (`TanList.tsx`, "新的对话列表"), then set aside for a list of our own.** What it
  needed on top of its chat mode (`anchorTo: "end"`), each found by these scripts or on the user's phone:
  following the bottom ourselves (its `followOnAppend` follows appends only: a reply growing in place, rows measured
  after opening and the log being replaced all left it short of the bottom, up to 17000px); "at the bottom" = 2px,
  not 80 (else the distance from the end is kept while output grows, and text runs under a finger 40px up); leaving it
  by input direction (as above); every row measured once before shrinking to the rows near the screen (else 6-7
  jumps scrolling up, rows coming in at the estimate); hidden until positioned (the first render shows rows 0-2);
  sizes of rows on screen and below handed over by our own ResizeObserver before paint (its own hands them over a
  frame or more later: rows drawn over each other, the bottom lagging; on a phone ~0.5s), but rows wholly above the
  screen left to it (sizing those ahead of it broke its prepend anchoring: 2-4 jumps); rows absolutely placed (in
  normal flow a row growing above the screen moves what's on screen before it compensates); following the chat's
  own size changes (keyboard). Still wrong when set aside, on the user's phone only: a very long chat opened partway
  up instead of at the bottom (not reproduced headless, CPU x6, reload or reopening from the list), and the
  jump-to-bottom button scrolling in stutters. Lesson for our own list: one place that owns scrollTop, sizes known
  before paint, the bottom followed by us, positions by row key.
- **Our own list (`ChatList.tsx`), the chat list since; react-virtuoso and its patches in `ChatView.tsx` removed.** The
  Virtuoso entries above describe that removed code; they stay as the record of what a chat list has to handle. Built on that lesson: one function (`sync`) measures rows,
  lays them out from sizes kept by key, writes positions to the DOM and puts scrollTop where it belongs, all before
  paint (after every commit and from a ResizeObserver on the rows). At the bottom: the end. Otherwise the row at the
  top of the screen keeps its distance from the screen's top, found by key in the layout from before the change; that
  one rule covers rows above changing size, older messages going in front, and a reply growing under the top row.
  What the scripts caught while building it:
  - The jump-to-bottom button: Virtuoso's smooth scroll (the default list) jumps up to 2000px in a frame and drops
    frames on a phone profile (`tobottom.mjs --mobile --cpu=4`: 10 steps over 400px, 3 frames over 50ms), the stutter
    the user saw. Ours animates itself, towards a target recomputed each frame, after skipping to 1.5 screens short.
  - A finger's touchmoves stop reaching the list when the row under it is replaced (a tool call's "peek" row becomes
    its group: a new key, the touched node detached). The scroll still happens but the list never heard the finger
    move up, stayed stuck and pulled back to the bottom on every line (`touchhold.mjs --height=462`, only when the
    finger lands on such a row). So a scroll up while a finger is down (from touchstart) leaves the bottom too. The
    Virtuoso path's `trackScrollDir` reads touchmove the same way and has the same hole.
  - Some rows finish rendering a frame after they mount (one grew 200px): hidden for two frames on opening, as Virtuoso
    does (`open.mjs --reload`). The cause turned out to be Tailwind running in the browser, compiling classes it hasn't
    seen a frame late (docs/dev/TAILWIND.md). So only the first chat opened in a page is hidden; hiding every open
    showed a blank chat for two frames on each session switch on a phone (`panes.mjs --cpu=4` reports `hidden 0` now).
    A session using classes no chat before it used can still resize once on its first open.
  - Frames from the previous tab's chat counted as a "whole screen swapped" when switching tabs: the frame log now
    tags each frame with its scroller and only compares frames of the same one.
  - Older messages coming in: the rows of a message cut off at the top get new keys once the rest of it arrives, so
    the anchor row's key can vanish; then the next row from before that still exists anchors (`fling.mjs --to-top`:
    the whole screen swapped on the first load). The new rows are mounted once beside the range, measured and dropped,
    instead of mounting the whole chat again (`touchscroll.mjs --fling --height=462`). The remount check there skips
    frames that mount rows with a lower item index than any seen before: those are older messages, not a remount.
  - A width change (sidebar toggled, seam dragged, a split pane zoomed) used to measure every row again the way
    opening does: the whole chat mounted in one flushSync, ~600ms headless per change on a 15MB session with older
    pages loaded, ~700ms in the user's profile per pane zoom. Now only the mounted rows are measured; the rest keep
    their old-width size as an estimate until they mount, and the top row's anchor absorbs the difference
    (`fling.mjs --resize [--to-top]`: the same jumps as before the change, all rows resizing on their own).
  - A tab not kept mounted (keepTabs 1) remounts its chat on every switch, and opening measured every loaded row by
    mounting them all: 768ms switching back to a 15MB session with older pages loaded (headless). Measured sizes now
    outlive the list in a module-level cache by pane + session (`memKey`, the scroll memory's key), used when the width
    is the same: only the rows near where it opens are mounted (156ms). Stale cached sizes are measured as their rows
    mount, like after a width change. `tabs.mjs --keep=1`, `open.mjs --reload`, `scrollup.mjs`: no jumps; a position
    mid-chat comes back to the same row and offset.
  - `keyboard.mjs --type` judged rAF frames, which run before layout and show the composer's new height before the
    list has stuck to the bottom. The `--ro` log now also watches the scroller, so it sees frames where only the chat's
    own size changed, and both modes judge painted frames.
- **A small trackpad scroll up couldn't leave the bottom on a Mac** (user report; the scripts all passed). In Electron on
  a Retina screen scrollTop is fractional (3114.5 at the end) and a slow trackpad scroll moves it half a pixel per
  event. That isn't "up" by the scroll event's `> 0.5px` test and stays within `END`, so every step was stuck again and
  put back on the end: it never got 2px away. Now a wheel / key up holds off re-sticking from scroll events for 300ms
  (`upAt`), and a wheel down within `END` sticks again. **Headless Chrome can't show this**: it keeps scrollTop whole
  (wheel steps and `scrollTop -= 0.5` both round). To check it, start the repo's Electron
  (`desktop/node_modules/.bin/electron`) with a tiny main.js that adds `remote-debugging-port` and loads the debug
  instance, `chromium.connectOverCDP` to it, and repeat "dispatch a `WheelEvent` with deltaY -1, then
  `scrollTop -= 0.5`": the distance from the end has to grow (before the fix: 1, 1, 1, …).
- **On a phone, after opening a menu in the chat, dragging was pulled back to the end** (user's screen recording; the
  scripts all passed). Radix's modal menu sets `pointer-events: none` on body while open, so the finger that closes it
  lands on `<html>`, not the scroller, and the same finger then scrolls the chat. The list's `touchstart` was on the
  scroller, so `touch` stayed false and every move was taken as a clamp and written back to the end (`sync`, ~1px each
  frame: a juddering drag). Now `touchstart` is listened on window and counts when it hits the scroller, or `<html>` /
  `<body>` at a point inside it. **Headless Chrome didn't reproduce it** (`menutouch.mjs` passes before and after);
  found with a temporary trace on the phone that POSTed touch / scroll / `setStuck` / `scrollTop` writes to
  `/api/ui/errors` (it lands in `gerdr.log` as `ui client error`), synced with `make sync-ui`.
- **On a phone, a drag starting on an audio player in the chat was pulled back to the end on every step** (user's screen
  recording, 2026-11-29). Chromium's built-in media controls take the touch: the page gets no touchstart, touchmove or
  touchend for it, only pointermoves and a `pointercancel` (pointerType `touch`) as the pan starts, before its first
  scroll event, then the scroll events and a `scrollend`. `touch` stayed false, so `onScroll` took every step as a clamp
  and put it back on the end. Now a touch `pointercancel` inside the scroller with no finger known down starts a touch,
  and it ends as a lifted one does, `SETTLE` after its last scroll. Holding still mid-drag for longer than that ends it
  early; off the end that changes nothing, within `END` it sticks again. Headless Chrome reproduces it (`audiotouch.mjs`).
- **Phone overview (now the main view's swipe, PhonePager.tsx): swiping between tiles stuttered, jumped back after letting go, and stuck halfway** (user screen
  recordings, measured frame by frame: the 8px gap between two pages located in every frame of the recording). Each
  had its own cause; headless Chrome at CPU x4 with the user's sessions (a debug instance) reproduced all but one:
  - Letting go: the page jumped forward, stood, jumped back to where the finger let go and slid again (236px each way).
    The pager centred its pages on the shown tile and, once the tile switched mid-slide, moved the track by a page width
    read back from the running transition (`getComputedStyle`). With the main thread busy rendering that read lagged the
    compositor, so the track was put back to the start. Pages now sit at fixed places by index (`pageX` in
    packages/chat/src/swipePager.ts) and the slide simply heads for the next page's place: nothing is re-centred or read back.
  - A second finger joining a drag dropped the gesture with the track mid-way: it is released first now.
  - The slide coming to rest was one 300–400ms task: the new neighbour only got watched then, its whole log arrived
    and was taken in (parse, rows, measure). The phone watches two pages either side (`phonePages`), and the pages two
    steps away mount ahead when idle (OverviewPhone `far`), so a turn mounts and loads nothing.
  - A cold open (no cached row sizes) mounted every loaded row at once to measure it. It mounts the rows near where it
    opens and measures the rest when idle, `BATCH` at a time and never during a touch (ChatList `scheduleBatch`): the
    anchor row absorbs the new sizes, as after a width change (`fling.mjs --to-top`, `touchscroll.mjs --fling`: 0
    jumps). A cold open that must land mid-chat (`startTop`) still measures everything first.
  - Tried and dropped: pages as a native `scroll-snap` scroller (the compositor moves them whatever the main thread
    does). Quick swipes in a row stuck while it re-centred after `scrollend`, and the user found the system's snap
    animation less pleasant than ours.
  - The user felt one direction stutter and not the other, finger held; headless Chrome showed no difference, and the
    phone's frames (perf probe) were even in both directions once the fixes above were in. Measure on the phone: the
    perf-probe add-on's gesture records (`sx` signed travel, `heldSlow` / `heldFrames` while the finger is down).
- **Virtuoso 把行高取整**（默认 `Math.round(getBoundingClientRect().height)`）：41.5 记 42、39.8 记 40，
  卸掉的行越多攒得越多，量完缩回那一下整段挪一截（卸 32 行差 10px），会话越长越明显。`itemSize` 换成不取整的。
  `rows.mjs` 报「记的和实际不一样」就是这个。
- **往前补一段（firstItemIndex 往小改）**：Virtuoso 只在插进去那一下按估的行高 scrollBy 一次，新行量出真实高度
  （差几千像素）后不再补 → 整屏被顶走。ChatView 里补完 1.5 秒内盯住眼前顶上那一行，在 ResizeObserver 里补差额。
- **「在底部」被布局变化改成 false**：重新挂载、边挂边量时 scrollTop 被临时推离底部一截，onScroll 就记成不在底部，
  之后不再追底、还记进 scrollMem，下次切回来照着恢复到半中间（tab 不保留时切面板必现）。
  现在离开底部只认人在这个滚动区里的输入（滚轮 / 触摸 / 按键 / 按住拖），没人动就推回底部。
  输入只认滚动区里的：切 tab 本身就是一次点击，全局算的话正好把挂载那段放过去了。
- **测试环境和真机不一样的地方**：headless 默认藏滚动条（mac 接鼠标时滚动条常显、占宽度，宽度不同行高就不同）；
  dpr 要 2；要拿出事的那个会话；「刚打开就滚」和「开着跑了好几轮再滚」不一样（后者有行在屏幕外变过内容）——
  后者用 `stream.mjs` 先灌再翻。
- 显式传 `itemSize={undefined}` 会让 Virtuoso 报 `e is not a function`，要么传函数要么不传这个 prop。

## 加一个场景

照现有的脚本写：`launch` → `open` → `useStore`（拿到页面里的 store，能改 config、`applyEvents` 灌事件）→
`tab(n)` → `startFrameLog` → 动手 → `stopFrameLog` → `analyze` / `report`。验证脚本有没有用：
把要防的那处修复临时改掉，脚本应该报出来、退出码 1；改回来应该过。
