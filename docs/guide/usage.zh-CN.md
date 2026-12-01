# 怎么用

<sub>[English](usage.md)</sub>

```bash
gerdr             # 起服务，打印一个带令牌的链接，用浏览器打开
gerdr --open      # 起服务并打开浏览器
gerdr url         # 再拿一次登录链接
gerdr acp claude  # 把内置适配器当 stdio ACP agent 跑（给 Zed 等 ACP 客户端用）
```

桌面 App 和命令行可以同时用：App 发现已经有一个 Gerdr 在跑，就直接连它，看到的是同一份会话。mac 上打开 设置 → 通用 →「后台常驻」，⌘Q 退出 App 会话也照跑（[细节](../dev/SERVICE.md)）。

新建会话：选 agent、选目录、开始。下面会列出这个目录下以前的会话，点一下接着聊。

输入框：回车发送，Shift+回车换行（设置里可以改成 ⌘+回车）；`/` 出斜杠命令；Esc 打断；
粘贴 / 拖进来的图片会一起发。agent 在跑的时候发送 = 插话（Ctrl+回车 = 立即插话）。

鼠标移到自己说过的话上点 ↺，再点一次（或回车）确认，就回到这句之前：这句和后面的对话丢掉，原话（文字和图）放回输入框，原样重发直接点发送，想改就改。只退对话，文件不会恢复。

想换个方向试试、又不想丢掉现在这段对话，就 Fork 它：会话菜单（pane 顶部的 ⋯）→「Fork…」（或者输入 `/fork`），再选 agent，同一个或换一个都行。
旁边会开一个叫「Fork: 原来的名字」的新对话（在里面说了话之后，会按新话题改名成「Fork: 新话题」），带着到现在为止的对话，原来的对话不动。
同一种引擎（Claude Code 到 Claude Code、Claude 的角色到 Claude Code……）会直接复制 agent 自己的会话，上下文和原来一模一样（提示词缓存也照样命中），除非在 Fork 窗口里勾上「文字转交」；
换成另一种引擎时，总是把之前的对话整理成文字，在你发第一句话时一起交给它。
正在跑的对话也能 Fork：新对话带走正在跑的这一轮之前的内容，这一轮在原来的对话里接着跑。
一段对话里讨论了好几个方向、想单独接着做其中一个：在有结果的那条回复下面点「从这里分叉」（回复末尾那行时间后面的分叉图标），打开的是同一个 Fork 窗口，
新对话只带到这条回复为止，之后说的都不带（Codex 没法把自己的会话截在中间，这时把到这条回复为止的对话整理成文字交过去）。
agent 也能做：`gerdr session fork`（`--before <messageId>`，那条回复后面那条用户消息的 id，`gerdr session read` 里能看到）。

Claude Desktop 里 Code 标签页的对话可以拿到这里接着聊：设置 → 导入 →「从 Claude Desktop 导入」，勾上要的，历史全都带过来。
在项目文件夹里跑的对话放进那个文件夹的工作空间，在 Desktop 自己的临时文件夹里跑的一起放进「Claude Desktop」工作空间。
导进来之后别再在 Desktop 里接着聊，不然对话会分叉。Desktop 的普通聊天（claude.ai 那种）存在 Anthropic 的服务器上、不在你电脑里，导不了。
agent 也能做：`gerdr session import claude-desktop`。

想让 agent 在单独的 git worktree 里干活（同一个仓库有两个 agent 时互不干扰），跟它说一声「在 worktree 里做」就行，
也可以写进仓库的 AGENTS.md / CLAUDE.md 或 agent 的记忆里，以后都照做。Claude Code 用它自带的 EnterWorktree；
Gerdr Agent 和 Codex 用 Gerdr 给的 `enter_worktree`，在 `<仓库>/.gerdr/worktrees/<名字>` 开一个，新分支从远端默认分支拉出来
（Codex 只有从这个版本起新开的对话才有）。无论哪种，会话都会整个搬过去：pane 顶上显示它的分支，旁边开的终端在那里，
恢复会话也回到那里。worktree 里没有 git 不管的文件（`.env`、`node_modules`），agent 会被提醒从原仓库补过来。

不在的时候不想让一个项目花 token：在左边栏右键它 →「暂停运行」（`gerdr project pause <项目>`）。恢复之前，不会有东西自己唤起
这个项目里的 agent：面板的定时任务和触发器（秘书收到的外来消息、wait_for 到点、自动压缩对话）、给协调者的汇报、`gerdr event watch`
和 `gerdr wait`。它们先攒着不丢，恢复时再送出（中途重启会丢掉攒着的）。你自己发的消息照常发，已经在跑的那一轮照常跑完。
暂停的项目图标右下角有个暂停标记。

## 快捷键

和 herdr / tmux 一样：先按前缀 `ctrl+b`，松开，再按：

| 键 | 作用 | 键 | 作用 |
|---|---|---|---|
| `v` | 左右分屏 | `-` | 上下分屏 |
| `h j k l` / 方向键 | 切 pane | `shift+h/j/k/l` | 和邻居交换 |
| `x` | 关 pane | `z` | 放大 / 还原 |
| `c` | 新 tab | `n` / `p` | 下一个 / 上一个 tab |
| `1`…`9` | 跳到第几个 tab | `;` | 上次的 tab |
| `shift+x` | 关 tab | `shift+t` | 重命名 tab |
| `shift+n` | 新工作空间 | `w` | 切工作空间 |
| `g` | 会话列表 | `o` | 跳到在等你的会话 |
| `u` / `d` | 上一个 / 下一个要你处理的会话 | `:` | 命令面板（也可以 ⌘K） |
| `t` | 开终端（跟着当前目录） | `b` | 侧栏 |
| `i` | 右边开浏览器 | `?` | 全部快捷键 |

中文输入法开着也能用（按物理键位认键）。全部可以在「设置 → 快捷键」里改。
mac App 里另有 ⌘T 新 tab、⌘1…9 跳到侧栏「进行中」的第 N 个 agent（按住 ⌘ 会显示编号；切 tab 用 prefix+1…9）、⌘E 回到上一个 tab（跨工作空间）这些菜单快捷键；⌘D / ⌘⇧D 把焦点那个复制一份放右边 / 下面（会话就是同 agent、同目录、同模式的新会话，直接开起来；终端就是同目录终端），要空面板用 prefix+v / prefix+-。

## 浏览器面板

对话旁边可以开一个浏览器：pane 的「⋯」菜单 →「右边开浏览器」，或者 `prefix+i`，在顶上输入网址。agent 用
`gerdr browser open` 打开的网页默认是最小化的，只在角落里留一个小条，新开了页面或换了页面时上面有个小蓝点，
点开就能看着它操作；要你来操作时（替它登录、过验证码）
它会把页面停到对话旁边，你直接在里面点、打字（中文输入法、粘贴都行）。它用完关掉页面，面板也跟着关。

每个项目有一个自己的浏览器（profile 放在 `~/.gerdr/projects/<项目>/browser`）：在这个项目里登录过的网站会一直保持登录，
别的项目看不到。它是 Gerdr 在后台跑的 Chrome（用这台电脑装的 Chrome / Edge / Brave / Chromium），画面一块一块传过来，
所以手机上、远程访问时也看得到、点得了。要让 agent 用你平时那个已经登录好的 Chrome，见下面的浏览器插件。

## 你自己的 Chrome（浏览器插件）

项目浏览器一开始什么都没登录。agent 要用你自己的账号（公司后台、平时常用的网站），你又不想在项目浏览器里再登录一次，
就在平时用的 Chrome 里装 **Gerdr 浏览器插件**：设置 → 浏览器 →「从 Chrome 应用商店安装」
（[商店页面](https://chromewebstore.google.com/detail/hkooiloghnflaffpkfapfodomgkdpnff)）。Chrome 开着、Gerdr 在运行，
它就会自动连上；设置 → 浏览器 里能看到连上了哪些 Chrome、各自允许了哪些网站。

你让 agent 用它时它才用（`gerdr browser open --chrome`）。它能做的事是受限的：

- agent 第一次要用某个网站时，插件弹窗问你，只允许这一个网站；点 Chrome 工具栏上的插件图标能看到、移除允许的网站；
- 只在它自己打开的标签页里操作，这些标签页在 Chrome 里归在「Gerdr」组、页面带蓝色边框；页面离开允许的网站就停止控制；
- 不读取、不修改 cookie 和网站存储，只和同一台电脑上的 Gerdr 通信。

有几个 Chrome 用户？点插件图标给每个起个名字（「工作」「个人」），告诉 agent 用哪个就行。隐私政策：https://gerdr.dev/privacy 。

## 内存

- Codex：所有会话共用一个 `codex app-server` 进程（几十 MB）。
- Claude Code：一个会话一个 `claude` 进程（几百 MB，CLI 的结构）。闲置 15 分钟的会话会被收掉进程，
  下次说话时自动 `--resume`，对话不丢。
- Gerdr 本身：一个 Go 进程，没有 node。
