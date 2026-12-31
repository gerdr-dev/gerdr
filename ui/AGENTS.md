# Gerdr 的界面

这个目录就是 Gerdr 的整个界面，**没有打包环节**：Gerdr 直接读这里的源码，每个文件用 esbuild 单独编译后发给浏览器，
保存即生效：默认的生产版 React 下整页重新渲染（store 里的数据保留）；在 设置 → 实验 关掉「生产版 React」后是 React Refresh 热替换，页面状态尽量保住，报错的组件栈也带文件名。不用 `npm install`、不用 build、不用重启 Gerdr。

界面目录是 git 仓库：`upstream` 分支是 Gerdr 发的版本，`main` 是正在用的；Gerdr 升级时把新版提交到 `upstream` 再合进 `main`
（三方合并，你的改动保留）。只在 `main` 上改、别动 `upstream`。改之前先存个档，改坏了能回去：

```bash
git -C <界面目录> add -A && git -C <界面目录> commit -qm "改界面之前" || true
```

主界面改坏了用户也不至于没辙：页面右侧能拉出编进 Gerdr 的急救面板（不在这个目录里，改不到），能看错误、退回之前的一版、叫 agent 来修。

改完查一下有没有改坏（编译错误、页面里冒出来的运行时错误都在里面；页面开着才有运行时错误）：

```bash
gerdr ui status
```

A device with Settings → Labs → Production React on runs React's production build: an edit re-renders the whole page
instead of swapping in place, and React's errors there are only a number with no file. If you need readable errors
or in-place updates, ask the user to turn it off on that device.

That only shows the errors of the version on screen now. Errors from earlier, e.g. ones the user dismissed or rolled back
in the rescue panel, are in `~/.gerdr/logs/gerdr.log`: `grep -E 'ui client error|ui build failed|ui restored|ui errors dismissed'`.

## 目录

```
package.json       dependencies：界面用到的第三方包和版本（只有这里写了的包才能 import）
ui.json            标题、图标
src/index.css      样式：主题色变量（:root / .dark）、Tailwind 的 @theme
src/pages/         页面，react-router 按文件路由：index.tsx → /，usage.tsx → /usage，s/[id].tsx → /s/:id
src/layout.tsx     （可选）所有页面外面那一层，里面放 <Outlet />
src/App.tsx        首页的工作台：侧栏、tab 栏、分屏
src/components/    组件
  ui/              shadcn/ui 组件（Button、Dialog、Select……），新组件照它们的写法
  ai-elements/     对话流的组件（AI SDK 的 AI Elements）
  chat/            gerdr-only pieces of the chat: ChatView (wraps the package's, tells it whether the tab shows), RunButton (`! command` in a reply)
  TabBar.tsx       the tab bar (desktop); PhoneBar.tsx: the phone's top row in its place
  Rail.tsx         the strip down the left edge on wider screens, every mode: projects, Code / Work, add-on buttons
                   (RailAddons.tsx, lib/rail.ts: one per add-on, its icon the add-on's), inbox, settings. Nothing of gerdr's is drawn over the Work site (it owns everything right of the rail)
  SidebarChrome.tsx Code mode's list header, the phone drawer's top / bottom rows, the list's resize edge;
                   UnifiedSidebar.tsx: the sidebar's lists; SpaceSwitcher.tsx: switching projects; WsDot.tsx: status dots
  ConnStatus.tsx   the connection status (reconnecting / offline)
  Panes.tsx        the splits and every pane's title bar (a phone draws only the focused pane). Every kind of pane sits
                   in PaneFrame with its bar in PaneBar, which wire what all bars share (drag, middle-click close,
                   the window drag, ×, ⋯, n/m): something every pane's bar should have goes there, not into one pane
  Terminal.tsx     终端 pane 的内容（xterm.js，连服务端的 PTY；xterm 的样式在 index.css 末尾）
  FileViewer.tsx   对话里点了路径之后的查看器（图片 / 视频 / 音频 / PDF / 文本）
  Dialogs.tsx      所有弹窗挂在这一处（store 里的 dialog 决定开哪个）；每个弹窗一个文件：
                   Palette（命令面板）、KeyHelp（快捷键表）、SettingsDialog（设置）、Pickers（会话列表 / 切工作空间）、
                   NameDialogs（重命名、新 session、新工作空间）
  ExtSettings.tsx  设置里的 Skill / MCP 两页
packages/chat/     the conversation UI itself, a package (@gerdr/chat) also published to npm for other apps. Served from source like src/:
  src/components/  ChatView (the whole panel, virtual list), Rows (the conversation as rows), MessageView (user messages / how each block
                   draws), Composer (input box), ToolCall (tool call cards), Cards (permission / question / plan), TasksBar (background tasks)
  src/host.tsx     ChatHost: everything the chat gets from the app (data, actions, slots). gerdr's is src/lib/chatHost.tsx
  src/messages.ts  every text the chat shows, zh + en: add new texts here, not inline
  src/style.css    the chat's CSS (Markdown typography…); gerdr adds it after src/index.css
  Imports inside the package are relative (no @/…), and it can't import gerdr's src/: what it needs from gerdr goes through ChatHost.
src/core/          `@gerdr/core`: what gerdr gives the UIs mounted into this page (each project's Work UI is compiled in and
                   drawn as a second React root, not a frame): SessionChat, useSession, registerCard, usePortalContainer (a panel's
                   overlays go inside its own area, hidden with it), Markdown (the chat's, media included)… Every panel imports
                   it, so keep it small and stable; its types for Work agents are in gerdr's internal/work/builtin/base/ui/src/gerdr-core.d.ts
src/lib/
  mounts.ts        the mounted UIs (window.__GERDR_UI__.mounts, the "gerdr:ui" update event), their cards loaded at start
  cards.ts         card types UIs register: a tool result's gerdrCard.type → its component (ToolCard falls back to the built-in)
  chatHost.tsx     gerdr's ChatHost (store, api, actions, and the composer features only gerdr has)
  api.ts           调 gerdr 后端的 HTTP 接口（所有接口都在这里有一个函数）
  i18n.ts          the interface's language (zh / en, each device its own, follows the system by default) and t();
  messages.ts      the interface's texts, zh + en, merged from text/<area>.ts (one file per area, each with zh and en;
                   text/common.ts has shared words). New text goes in its area's file as t("file.key"), never inline:
                   the key's first segment is the component's file name, so two files can't clash
  store.ts         global state (zustand): sessions, layout, config, transcripts. Re-exports store/: config.ts
                   (the Config type), prefs.ts (per-device settings), layoutSync.ts, transcripts.ts (session logs)
  sync.ts          WebSocket：服务端推来的会话变化、日志
  transcript.ts    re-exports packages/chat/src/transcript.ts (会话日志 → AI SDK 的 UIMessage)
  types.ts         后端数据的类型（SessionSummary、HubEvent……）
  actions.ts       actions: split, open a session, switch tabs. Re-exports actions/, one file per area
                   (panes, tabs, reopen, workspaces, spaces, terminal, sessions, runAction, files)
  keys.ts          快捷键
  phone.ts         手机那一档（usePhone，< 768px）、useVvhStyle（软键盘弹起时的可视高度，给要贴着它的弹窗用）
  addons.ts        the add-on runtime (~/.gerdr/addons); Settings → Add-ons is components/AddonSettings.tsx
```

## 规矩（编译器就是这么认的）

- `@/x` 指 `src/x`。相对路径也行。
- 第三方包：从 npm 包名 import（`import { X } from "lucide-react"`），**包必须写在 package.json 的 dependencies 里，写精确版本**
  （`"recharts": "2.15.4"`，不要 `^`）。加了新包不用安装，浏览器从 esm.sh 拉（Gerdr 本机缓存）。
  能不加新包就不加：图标用 lucide-react，组件优先用 src/components/ui 里现成的。
- **不能在代码里 import CSS**、不能 `?raw` / `?url`。样式用 Tailwind class 写在组件上；全局的写进 `src/index.css`。
- 样式是浏览器里的 Tailwind v4（Tailwind browser）：任何 class 都直接生效；`src/index.css` 里不能 `@import` 包或 `@plugin`；
  `@import "./x.css"` 引用 src/ 里自己的 CSS 文件可以（gerdr 后端把它展开，比如 `src/animate.css` 就是这样接进来的动画类）。
- 颜色用主题变量对应的 class（`bg-background`、`text-muted-foreground`、`border`、`bg-brand`、`text-ok`、`text-bad`、`text-warn`），
  不要写死颜色 —— 深浅色两套都要好看。
- **放不下的单行文字在右边淡出，不用「…」**（和 tab 名一个样子）。直接写 Tailwind 的 `truncate`：`src/index.css` 把它改成了
  「溢出时才淡出」；在 React 里要量宽度的用 `FadeText`。不要写 `text-ellipsis`，也不要在字符串末尾手工拼「…」。
- **「…」 after a menu item** means it opens a dialog that asks for more before anything happens (重命名对话…, Fork…, 新建分组…).
  An item that unfolds in place has the chevron and no 「…」; one that acts at once has neither.
- **Times in a list** (last active, last run, sent at) go through `when()` from `@/lib/when` (panels: `when` from `@gerdr/core`): 3 分钟前, then 16:53, 昨天, 12/11. Don't write another "N 天前" formatter; every list reads the same way.
- 圆角用 `rounded-sm/md/lg/xl` 这几档（哪种东西用哪档见 `src/index.css` 里 `--radius` 上面的注释），别用裸 `rounded` 或写死像素。
- **Don't write `group-data-[state=…]:`** (rotating a chevron when its Collapsible / Dialog opens): Chrome then restyles
  the whole subtree of *any* element whose `data-state` changes, which made closing the phone drawer drop frames. Write
  `[[data-state=open]>&]:rotate-90` for a direct child of the element that carries `data-state`. Why: docs/dev/TAILWIND.md.
- 一个 `.tsx` 文件里只导出组件（大写开头 / default）时，改它能热替换、不丢状态；导出了别的（函数、常量）的文件改了会整个重新渲染。

- **Every click shows a reaction at once**, on the thing clicked: a state change ("cutting in…", a spinner, the
  button disabled), not nothing. When the action can't finish right away or hits an edge case (the agent isn't ready
  yet, a retry is needed), handle it inside — retry, wait, fall back — and keep showing that it is in progress; don't
  push the edge case back to the person as a toast telling them it didn't work. A button that sometimes does nothing
  visible reads as broken (user report: "Send now" on a queued message retried silently while the command couldn't
  be moved yet, and looked dead).
- 对话是**虚拟列表**（`packages/chat/src/components/ChatList.tsx`）：「设置 → 实验室」里打开虚拟滚动时，只渲染屏幕附近的行，滚出去的会被卸载（默认关着，但组件要按开着写）。所以对话里的组件**别用 useState 记「展开没」这类状态**
  （滚回来就没了），用 `packages/chat/src/kept.ts` 的 `useKept(key, 初值)`，key 带上会话 id 和这块东西的 id。
- 格式按 `.prettierrc.json`（行宽 160、双引号、分号），`src/` 下的 ts / tsx 已经全部是 prettier 3.9.10 排过的：改完对改了的文件跑
  `npx prettier@3.9.10 --write <文件>`，**要在界面目录里跑** —— 在别处跑（或者把文件拷到 /tmp 再排）读不到 `.prettierrc.json`，
  会按默认的行宽 80 把整个文件拆得稀碎。别换别的版本：不同版本排出来不一样，diff 全是噪音。
  手工对齐的数据表（像素格子、坐标表）前面加一行 `// prettier-ignore`。`.prettierignore` 里的不格式化：`components/ui/`、`ai-elements/`
  是拷进来的上游组件，`index.css` 末尾有原样搬的 xterm.css。

## 设计参考

对话界面的排版照这两个站做的，改对话里的东西、加新组件前先去看对应那一页，保持一个调子：

- **Astryx 的 Chat 组件**（https://astryx.atmeta.com/components/ChatMessage ，左边栏 Chat 下面每一个都可以参考）：
  用户气泡和下面那行时间（ChatMessage / ChatMessageMetadata → `packages/chat/src/components/MessageView.tsx`）、
  工具调用行和折叠组（ChatToolCalls → `packages/chat/src/components/ToolCall.tsx`、`packages/chat/src/components/Rows.tsx`）、
  居中的系统小字（ChatSystemMessage → MessageView 里的 data-notice）、输入框（ChatComposer → `packages/chat/src/components/Composer.tsx`）。
- **beUI Pro**（https://pro.beui.dev ，左边栏 AGENTS 那一组）：运行中的像素转圈（AI Thinking Loaders 的 Pixel orbit
  → `packages/chat/src/components/PixelLoader.tsx`）、提问卡片（Questionnaire → `packages/chat/src/components/Cards.tsx` 的 AskCard）。
  **它是付费组件库：只照着看效果自己写，不要拷它的代码。**
- **logo**：一只银灰色边境牧羊犬的狗头（扁平色块；herdr 是牧人、logo 是羊，Gerdr 是帮他看住一群 agent 的狗）。
  `public/icon.svg` 是唯一的原稿，App 图标（`desktop/res/icon.png`）用仓库根上的 `make icon` 从它生成，改了要重跑。
  运行中的 loading 不用狗（16px 整条狗看不清、狗脸画不好看，试过），用上面 beUI 的像素转圈。
  备用素材在仓库的 `docs/brand/`：像素狗爪印 `paw.svg`、三个爪印一步步落下的动画 `paw-walk.svg`（都跟 currentColor 走），
  需要一个小尺寸的「狗」时先用它；「终端小怪」`critter.svg` / `critter-run.svg`（logo 落选的方向：长了眼睛和腿的终端窗口，
  标题栏三个点是蓝白橙，动起来是三个点轮流亮 + 眨眼），可以当吉祥物用在空状态、报错页之类的地方。

## 常见的改法

- **Add-on or UI edit?** A block in the sidebar or a pane's title bar, a button in the composer, a right-click item,
  a tag on the line under each turn, a command or key, a process that keeps running: write an **add-on** instead of
  editing this directory. It survives Gerdr upgrades without merges, can be switched off, and can be shared through a
  store. How: `~/.gerdr/addons/GUIDE.md` (the add-on guide; the API is `~/.gerdr/addons/gerdr.d.ts`). Edit the UI
  source only for what no add-on slot reaches.

- **加一块显示**（比如每周 / 每月额度）：数据从哪来先看 `src/lib/api.ts`（已有接口）和 `src/lib/types.ts`；
  只有前端能算出来的直接在组件里算。放在哪：左边窄条 `Rail.tsx`（插件面板 / 图标按钮）、pane 标题栏 `Panes.tsx`、输入框下面（`src/lib/chatHost.tsx` 的 composerBar 插槽）。
- **加一个弹窗**：新建一个组件文件（照 `NameDialogs.tsx` 的写法，关掉用 `closeDialog()`），在 store 的 `Dialog` 类型里加一种 `kind`，
  再到 `Dialogs.tsx` 里挂上；用 `@/components/ui/dialog`。
  Read its data with `useDialogOf("<kind>")` (`open` for the Dialog, `d` to draw from), not `store.dialog` directly:
  closing sets that to null at once, and a dialog drawn from it vanishes without its closing fade or fades out empty.
- **"Is a dialog open?"** (before focusing a composer / terminal, before taking a key): `dialogOver(el)` /
  `dialogsOnScreen()` from `@/lib/phone`, never `document.querySelector("[role=dialog]")`. Views kept mounted out of
  sight (a panel while Code shows, another project's panel) keep their open drawers in the DOM, invisible; the raw
  check counted them and auto-focus stopped everywhere (new tab, split, copy-on-select).
- **加一个页面**：新建 `src/pages/<名字>.tsx`（default export 一个组件），用 `import { Link } from "react-router"` 链过去。
- **手机上的样子**：判断用 `usePhone()`（JS 里要分岔的）或 `max-md:` class（纯样式）。手机上没有 hover，
  只在悬停时露出来的按钮要加 `[@media(hover:none)]:opacity-100` 之类让它常显。
- **改对话里某种东西的样子**：消息 `packages/chat/src/components/MessageView.tsx`，工具调用 `…/ToolCall.tsx`，审批 / 提问卡片 `…/Cards.tsx`。
- **A card in a chat keeps its height when it is answered**: every card with buttons (approve / answer / send…) is as tall
  after the click as before. The button row becomes a row of the same height saying how it ended (sent, skipped, the
  time), and text that was in an input box stays in the same frame. A card that shrinks or grows moves the chat
  under the reader's eyes, and the virtual list then jumps (docs/dev/SCROLL.md). Cards that show the same thing look
  the same: a message the agent sent by itself is drawn like a draft the user sent. The user's rule, 2026-12-02.
- **Adding a shortcut**: `MAC_KEYS` in `src/lib/keys.ts` (keys with ⌘ are dropped on Windows / Linux; give one in `PC_EXTRA`)
  + an entry in `src/lib/actions/runAction.ts`. There a key is an intent and each view (Code, Work, the overview —
  `actions/views.ts`) has its own table: `APP` for what means the same everywhere, `CODE` for the panes, `WORK` /
  `OVERVIEW` for what those views give their own meaning to. A key the view on screen doesn't have only takes the user
  back to Code, so nothing changes out of sight. "The focused session / composer" is `currentView().session()` / `.composer()`.

后端没有的数据（比如要查 API 用量）界面拿不到：告诉用户需要后端加接口，别在前端硬凑。

## Switching to something that loads

A tap that switches the view to a session (a tab, a pane, an overview tile, a sidebar row) often lands on one whose
transcript isn't here yet or is behind. Drawing it at once shows "loading" or the stale cache, then the real thing: a
flash, worst on a phone over the remote link. Any new switcher or page follows the same choreography, so there is
exactly **one visible change, from the old view straight to the ready new one**:

1. **The control answers at once**: the picked row / chip takes its selected look on the tap (change the layout right
   away; only the drawing waits).
2. **Hold the old view** until the new one is ready: draw through `useCaughtUp(key, sessionIds, canHold)` (`src/lib/catchup.ts`;
   examples in `App.tsx` for tabs, `Panes.tsx` `HeldSessionPane`, `PhonePager.tsx` via App's held tab). Effects that would
   uncover the view (closing the phone drawer) go through `whenCaughtUp(id, fn)`. Both give up after `HOLD_MS` (500ms)
   and draw what there is.
3. **Past 200ms, mark the control**: `<BorderFlow />` inside it (the control is `relative`), shown while
   `useSlowCatchUp(id)` is true: a solid segment that lengthens in and runs round the border. A control without a border uses
   the default `line`; one with a border uses `mode="gap"` with `color` = its border colour, so the border stays and a
   gap runs round it (it drops its own border meanwhile; `TileChip` in `OverviewTile.tsx`). That is the loading mark of a
   picked control; spinners and skeletons stay for content with no old view to hold.

Waiting is decided in `sync.ts` `syncWatch` (`store.catchingUp`): only when the session list's `lastSeq` is past what the
UI holds, so an agent with nothing new switches instantly. Keep it that way: a hold on every switch made switching feel slow.

## 类型检查（可选）

运行不需要，想在改完跑一下 TypeScript 检查的话：`pnpm install && npx tsc --noEmit`（第一次要装开发依赖）。
