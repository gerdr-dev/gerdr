# Gerdr

Claude Code / Codex 的图形界面：Go 后端（ACP 适配器 + hub + HTTP/WS）+ 界面源码（ui/，**没有打包环节**）+ 桌面 App
（Electron, macOS and Windows: a frozen loader desktop/main.js + preload.js, and the hot half inside the gerdr binary,
internal/desktop: `gerdr shell-core` beside Electron, which runs the backend, updates and the Browser pane's protocol,
and the main-process script internal/desktop/shell/main.js; docs/dev/SHELL.md; `make app` / `make install` / `make win`. Back on Electron since
2026-11-18 because the Browser pane needs a page inside the window: docs/dev/WHY-ELECTRON-COMEBACK.md; the Lightron
shells before it are in git history, why Chromium at all in docs/dev/WHY-ELECTRON.md）。
使用说明见 README.md 和 docs/guide/（README 只放简介和安装，细节按主题分在 guide 里，中英各一份），设计理由和协议的坑见 docs/dev/ARCHITECTURE.md —— **改适配器 / hub / uisite 之前先读它**，
里面每一条都是实测踩出来、会静默出错的。

- 远程访问（中继 / 配对码 / passkey，`internal/auth` `relay` `acme` `remote`；手机上打开本机端口 `https://<port>.<host>`：`internal/portproxy`）的设计和坑在 docs/dev/REMOTE.md，动之前先读。
- Gerdr Connect (sign in with Google; computers of one account reach each other by ICE hole punching / TURN, paired
  once by an 8-digit code run as a PAKE; `internal/remote/connect.go`, `gerdr connect`, the protocol in dialhome's
  `connect` package): docs/dev/CONNECT.md.
- Driving other computers' Gerdr from this one (hosts: `internal/peer`, `server/hosts.go`, session ids `<host>:<id>`):
  docs/dev/MULTIHOST.md. The `/h/<host>/…` proxy must stay behind the same guard as `/api/`.
- 安卓 App（android/：局域网直连、App 里的 passkey、后台通知，`internal/lan`、`remote/lan.go`、`server/appapi.go` `appwatch.go`）：
  docs/dev/ANDROID.md。桥的两半（`Bridge.kt` ↔ `ui/src/lib/android.ts`）要一起改；换正式签名钥匙要改 `config.OfficialAndroidCert`。
- iOS App (ios/: a WKWebView shell, passkey through Safari via the device flow, LAN routing on iOS 17+, notifications
  through a push relay and Apple (`server/apppush.go`; built, off for now), `make ios` / `make ios-typecheck`):
  docs/dev/IOS.md. It speaks Android's bridge format (`window.gerdrIOS`, `WebViewController.swift`), so a bridge
  message change touches `Bridge.kt`, `WebViewController.swift` and `ui/src/lib/android.ts` together.
- Repository memory (the person's notes per repository path, shared by every project and agent, put into every session
  working there: `internal/repomem`, `agentwire.repoMemoryText`, `gerdr memory`, `ctx.repoMemory`): why and the layout
  in the package doc of internal/repomem. Panels write it; they don't inject it themselves.
- Memory (three layers by where a fact holds — global, project, repository — shared by every agent; the agents' own
  memories are off in Gerdr; `internal/memlayer`, `agentwire.MemoryPrompt`, `gerdr memory add --scope`, `memstore`):
  docs/dev/MEMORY.md.
- Artifacts (folders under `~/Gerdr` and the records a piece of work leaves: files, links, paths, text; session
  `artifactsDir`, `gerdr artifacts`, the `<Folder>` component): docs/dev/ARTIFACTS.md.
- Folder sync with S3-compatible storage (`internal/objstore`, `internal/syncer`, `server/syncapi.go`, `ctx.sync`, `gerdr storage /
  sync`, Settings → Storage): docs/dev/SYNC.md. Read it before touching how deletions or the index are handled.
- Measured-and-postponed work (why, numbers, how to do it): docs/dev/todo/, one file each, listed in its README.md. Add one instead of losing the investigation.
- The desktop window's title bar is ours (no system bar, the traffic lights over the rail, `nativeTitleBar` in
  ui/src/lib/native.ts; a Work panel opts in with `"titleBar": true`): docs/dev/TITLEBAR.md.
- Editions (a product shipping Gerdr's App under its own name and with its own add-on: `edition.json` in the bundle,
  `internal/edition`, the simple interface, `ui/src/lib/edition.ts`): docs/dev/EDITION.md. Anything machine-wide
  (a port, a folder, a launchd label) must differ per edition; a text says "Gerdr" as usual and is renamed when shown.
- Desktop App self-update (backend-only ~10MB vs whole App, applied only when idle; `internal/selfupdate`,
  `tools/shell-id.sh`, `desktop/feed.sh`): docs/dev/UPDATE.md. Changing the frozen App's files (desktop/main.js,
  preload.js, package.json, the packaging: tools/shell-id.sh lists them) forces a full download for everyone, so a new
  App feature goes in internal/desktop (the core, shell/main.js), which updates with the backend: docs/dev/SHELL.md.
- The user's own Chrome through Gerdr's browser extension (`browser-extension/`, `internal/chromeext`, `gerdr browser`;
  the gerdr program is its native host): docs/dev/CHROME-EXT.md. Same protocol as Annulo's extension; keep them in step.
- The Browser pane: each project's own headless browser (a profile per project, `internal/projbrowser`), its pages in
  chromeext's tab list, shown through the remote screen's tile stream (`chromeext.View`, `server/screenstream.go`,
  `ui/src/components/browser/`); `gerdr browser open` uses it by default, `--chrome` the extension: docs/dev/BROWSER-PANE.md.
  Read it before changing the screencast, the window sizing or the launch flags — each was a silent freeze once.
- Whose a conversation is, which layout its pane lives in, which lists show it, whose menu and close it gets, and what
  a panel dragged into another's split does: docs/dev/OWNERSHIP.md. Read it before adding a panel capability, a list,
  a pane kind or a way of opening a conversation; fix by its rules, not by a special case.
- A panel showing Code with its own list (CodeView list="replace", the Superagent panel) has its own panes, stored and
  held apart from Code mode's (its `user/layout.json`, `store/layoutSync.ts`, `lib/hostView.ts`); never have a device
  decide whose a pane is and write that to shared data: docs/dev/HOSTED-CODE.md.
- Screens of several panels are code: `@gerdr/core` PanelPart / Section / Tiles / UnderList / RightColumn
  (`core/parts.tsx`, `core/sections.tsx`); what the person adds to any panel's screen is their own file, the panel's
  `ui/src/screen.tsx` (kept out of the panel's git, never shipped by a panel); a panel on another's screen by ui.json
  `base` (`lib/compose.ts`); the ⌥ edit mode that writes its steps into the panel's AI window (`lib/layoutEdit.ts`,
  `components/LayoutEdit.tsx`); a panel's page in a split (`usePanelPane`, parts as files in `pages/part/` and `user/ui/parts/`, `PanelPane.tsx`):
  docs/dev/COMPOSE.md.
- 后台常驻（launchd，`internal/service`、`cmd/gerdr/attach.go`）和 App 怎么分工、怎么跟着 App 升级：docs/dev/SERVICE.md。
- iOS Safari / the iOS App / anything WebKit stutters where Android doesn't (the pager's WebKit branch, style recalc
  costs, measuring on an iPhone through a paired computer): docs/dev/WEBKIT.md.
- 对话列表闪、跳、切回来不在底（虚拟列表 `chat/ChatView.tsx`、会变高矮的 Markdown / 代码块 / 图片）：别猜，
  按 docs/dev/SCROLL.md 用 `tools/scrolltest/` 的脚本逐帧复现，改完再跑一遍。
- 改完跑 `make test`（Go 测试）；动了界面先 `make fmt` 再跑 `make typecheck`（要先 `cd ui && pnpm install`；它也查格式）。
  动了适配器要跑 `make test-e2e`（真 claude / codex，花钱）。
- English-first：提交信息、代码注释、文档一律用英文写，说清**为什么**。已有的中文注释 / 文档不用专门去翻，改到哪段时顺手换成英文。
- Bilingual (zh / en): UI text goes in ui/src/lib/text/<area>.ts via t() (ui/AGENTS.md); backend text people see (CLI,
  errors the UI shows, notices / options written into sessions) is `i18n.S("中文", "English")` from internal/i18n — the
  computer's language, `GERDR_LANG` overrides; logs and model prompts stay as they are. Under `go test` it is zh.
- 起调试实例用独立的目录和端口，别碰默认的 `~/.gerdr` 和 7870：`make dev`（界面直接用仓库里的 ui/，改了立刻热更新）。
- Putting a new backend on this machine (`make install`): **never restart Gerdr yourself** (no `pkill gerdr`, no
  `launchctl kickstart`, no reopening the App). You are one of the agents running on it, and so are the user's others:
  a restart cuts every running turn off. The background service (on by default) picks the new binary up by itself
  once nothing is running — no turn, no pending permission, no background task, no open terminal (`GET /api/busy`,
  `appAttach` in cmd/gerdr/attach.go) — so it happens after your turn ends. The App has to be open for that (it is
  what watches); if the user turned the background service off, tell them to reopen the App when they're idle.
  Exception: an App opened before edbb169 runs an old watcher that never notices the new file; same for an App
  opened before the shell read the bundle's version from disk, while it runs a downloaded backend. Tell the user to quit
  and reopen the App once; with the background service on that is safe even mid-turn (it only replaces the watcher,
  the service and its agents keep running), and the new watcher then restarts the service once idle.
  Same rule as App updates: docs/dev/UPDATE.md.
- Once a UI change is checked, run `make sync-ui`: it goes to `~/.gerdr/ui`, the copy the Gerdr in use reads (open pages
  update live); left in the repository's ui/, the user never sees it. Don't cp by hand or commit over there:
  `gerdr ui sync` also updates the manifest (or the next upgrade takes the files for the user's own edits) and won't
  overwrite what the user changed. It can't tell that another agent synced something newer: be level with local main first
  (`git rev-list --count HEAD..main` says 0), or their files go back to your older ones.
- Tailwind runs in the browser: something drawn unstyled / at the wrong size for a frame after it mounts, or a class /
  CSS rule that silently does nothing → docs/dev/TAILWIND.md. Also there: a phone drawing one wrong frame (boxes missing,
  text on text) when an animation ends, which looks like Tailwind and is compositing.
- `@gerdr/chat` (ui/packages/chat) also serves outside hosts (apps that install it from npm), and every change they need
  costs a release (a `chat-v<version>` tag, published by CI: docs/dev/CHAT-RELEASE.md) and every host's upgrade. So a host's new chat feature lives in the host, built
  on the existing slots, `ChatHost` hooks and `memoryDrafts`. When the package itself must change, add a general hook
  that hands the whole class of behaviour to hosts, not the one feature. Two known gaps, left open on purpose until the
  next host need hits one: attachments (the Composer only knows images / videos and `localPath`; a hook would let the
  host turn a picked / pasted / dropped file into content blocks, or refuse it) and message content (a hook would let
  the host draw its own block types, e.g. an element-reference card).
- 界面怎么写（能 import 什么、样式、目录）在 ui/AGENTS.md；那份也是给用户的 agent 看的（内置的 gerdr-ui skill 让它先读）。
- 内置 skill 在 internal/ext/builtin/，会随二进制发给每个 agent：改 `gerdr session` / `gerdr ui` 的命令行时同步改它们。
- **Every new feature is also for agents.** Agents run inside Gerdr and the user asks them to set things up, so whatever
  a person can do in the UI an agent must be able to do too, and know that it can: a CLI command or flag (`gerdr …`,
  works with only files when it can), the built-in skill text that tells agents about it (internal/ext/builtin/,
  including its `description`, which decides when the skill is read; one topic per skill, at most 1024 characters, as
  agents cut the rest, so a topic that doesn't fit gets its own skill), and the CLI help. A feature only in the UI
  gets missed: project skills shipped UI-only, and an agent asked to write one for a project said Gerdr had no
  per-project skills and put it in the global pool. Check this before calling a feature done.
- Intakes (a panel declares the kinds of work it takes from elsewhere, `intakes/<id>.json`; the secretary hands work
  to the panel that owns it: `internal/work/intake.go`, `ctx.intakes`, `gerdr panel intakes / intake`): docs/dev/INTAKES.md.
- Events (chat messages, mentions… as one record; `internal/events`, `work/trigger.go`, `gerdr event`) and waiting
  for a state (an MR's reviews / pipeline / merge: `internal/waits`, `server/waitsapi.go`, `gerdr wait`, triggers with
  `until`): docs/dev/EVENTS.md. Sources are polls / add-ons, never built into Gerdr; panels subscribe with triggers/*.json.
- Secrets an agent uses by name without reading them (`internal/secretbox`, `gerdr secret`, `gerdr browser copy-secret`, a card's
  password fields): docs/dev/SECRETS.md.
- Add-ons (`internal/addons`, `ui/src/lib/addons.ts`, Settings → Add-ons): docs/dev/ADDONS.md for how it works;
  `internal/addons/builtin/GUIDE.md` is the guide for writing one (installed as `~/.gerdr/addons/GUIDE.md`), keep it
  in step with the API. The UI's add-on API
  must match `internal/addons/builtin/gerdr.d.ts`; the add-ons themselves live in the gerdr-dev/gerdr-addon repo.
- Adding a panel capability (ctx, the bridge, the built-in template, a panel site): mechanism in code; a user's choice
  that only code follows is a setting (user/settings.json, defaults in code), how agents should work is prose in the
  panel's skills/ (the authors' default, not where a person adds preferences: that is a settings field or memory),
  when things run is schedules/ — never a hard-coded value. The rule and why: "Adding to this panel" in
  internal/work/builtin/base/AGENTS.md — every panel agent reads it too.
- 界面组件里不写具体颜色，用 index.css 里的 token（bg / muted / brand / ok / warn / bad…）。
