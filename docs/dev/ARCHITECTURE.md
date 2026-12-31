# Gerdr 的结构和那些实测出来的坑

## 为什么不是 TUI

herdr-web 那一套是往 TUI 的输入框里模拟按键、再读屏抽话。审批、提问、回退、接续会话全都
只能这么做，脆（换个 agent 版本屏幕长得不一样就坏）。Gerdr 直接对接 agent 的**结构化协议**，
界面自己画。

## 分层

```
React（ui/，不打包）  ←WebSocket / HTTP→  hub（internal/hub）  ←ACP（进程内管道）→  适配器  →  agent
                                                                            claude：stream-json（stdio）
                                                                            codex ：app-server JSON-RPC（stdio）
                                                                            native：直接调模型接口（GPT / DeepSeek…）
                                                        ←ACP（stdio）→  外部 ACP agent（gemini…）
```

- **适配器是完整的 ACP agent**（`agents/{claude,codex}`，实现 acp-go-sdk 的 `Agent`）。
  hub 和它们之间走的是真的 ACP JSON-RPC，只是管道在进程内（`agenthost.StartInProc`）。
  同一份代码 `gerdr acp claude` 就是一个 stdio ACP agent。参考实现是官方 TS 适配器
  `agentclientprotocol/claude-agent-acp` 和 `agentclientprotocol/codex-acp`（不是 zed-industries
  下那个已归档的）—— 改适配器前先去读它们对应的那段和测试，边界情况都在那儿。
- ACP v1 没有的三件事是扩展方法（`acpx`）：
  - `_session/steering`：插话。名字和形状照抄两个官方适配器，以后换回官方的 hub 不用改。
    **A slash command sent mid-turn is not a steer for every agent** (`internal/hub/deferred.go`). Claude Code holds a
    queued `/compact` / `/clear` / skill until the turn ends and runs it then, so the claude adapter advertises
    `steering.commands` and gets them as steers. Gerdr Agent and Codex read commands only from `session/prompt`; to them
    a steer is text for the model (a mid-turn `/compact` got "stopping here so you can compact" and compacted nothing).
    For those the hub logs it as a queued interjection (bottom of the view, Withdraw / ↑ / Esc take it back), holds it,
    and when the turn ends drops that entry and sends it as a turn of its own. A command announced with
    `_meta.midTurn` (Gerdr Agent's `/rename`) is still steered: the agent runs it right away.
  - `_gerdr/rewind`：回退对话（只管对话，文件归 hub）。
  - `_gerdr/ask`：agent → client 提问（claude 的 AskUserQuestion、codex 的 requestUserInput）。
- **hub 的会话日志是唯一事实来源**（`~/.gerdr/sessions/<id>.jsonl`）：用户消息、原样的 ACP
  `session/update`、一轮的开始结束、审批 / 提问及其回答。前端拿整份日志用纯函数归并成
  AI SDK 的 `UIMessage[]`（`ui/src/lib/transcript.ts`），用 AI Elements 画。刷新、换设备、
  重启看到的都一样。同一条消息的流式片段在内存里合并后才落盘（`chunkKey`），一轮几千个
  token 级片段落到文件里只剩几条。
  **Memory stays flat however many sessions there are** (internal/hub/memory.go): images live in `blobs/<sha256>`, not in
  the log (memory or disk); a session's events load on first use and are dropped when it goes idle or the loaded ones
  pass a budget; startup only scans the logs. Anything touching `s.events` must call `loadLocked` first. Measured with
  171 sessions / 280 MB of logs: ~900 MB footprint before, ~30 MB at startup and ~150 MB peak opening all of them after.
- **布局**（工作空间 / tab / pane 树）存在 `~/.gerdr/layout.json`，服务端不解释，前端说了算，
  多个窗口之间靠广播同步。
  The one exception is `gerdr project|workspace|tab|pane …` (internal/server/layoutapi.go, projectop.go, for agents): the server edits layout.json
  itself, then broadcasts it exactly like a PUT from a window. That way it runs once (not once per open window) and works with no
  window open. It edits generic JSON so fields it doesn't know survive. Its tree rules mirror ui/src/lib/actions/ (movePane,
  mergeTab, removeTab; `project new` mirrors actions/spaces.ts addSpace and layout.ts projectNameError), so change both together. Last writer wins: a window that changed the layout less than 300 ms before (its
  PUT still pending) takes the server's version when the broadcast arrives and drops its own change, which the user then redoes.

## The kernel's boundary

The kernel (`internal/hub`, `internal/events`, the trigger rules, the logs) does four things and nothing else:
**take in events, route work by rules, hand work to agents, record every step.** And it never reaches out to the
network itself: anything that needs the internet or a third-party service lives outside it, in an add-on, the shell or
an agent. That keeps the kernel's logic deterministic: what it decides follows from the events, the rules and the logs,
and can be read back from them.

Everything else in the backend is the **shell** (the app around the kernel), not the kernel: the UI's serving and
compiling (`uisite`, esm.sh), the terminal (`term`), the file viewer, remote access (`auth`, `remote`, `acme`, `lan`,
`peer`, the relay), add-on management and stores (`addons`), MCP OAuth (`mcpauth`). The shell may go online; the kernel
doesn't depend on what it brings back. The **agents** go online too: they are the workers the kernel hands work to.

Before adding to the backend, ask: which of the four is it, and does it go online? Neither → an add-on (reading a
message aloud became `g.messageAction` + `g.audio` that way, not a TTS primitive, docs/dev/ADDONS.md).

What was looked at against this (2026-11) and decided:

- **Quotas move out** (`hub/usage.go`, `/api/usage`, `g.usage`): they are a reading of third-party accounts, polled for
  display, none of the four; the kernel even starts a claude process just to ask. Plan in docs/dev/todo/quotas-out-of-kernel.md.
- **Session titles stay** (`hub/title.go`): naming a session is part of recording it, and it must happen with no window
  open (sessions agents start for each other). The model call goes through an agent, and an add-on can take it over
  (`g.sessionTitle`). The one place where a model's answer lands in kernel state; keep it the only one.
- **`g.fetch` stays** (`server/addonfetch.go`): the page's CSP keeps add-ons from reaching out, so the backend does it
  for them. It is a pipe: the kernel neither reads nor keeps what passes through, so none of its own decisions depend
  on the network.
- **The shell's network use stays** (stores, esm.sh, certificates, relay, other hosts, MCP OAuth): it is the app's, not
  the kernel's.

## Claude（stream-json）—— 没有公开文档，照 Agent SDK 的 sdk.d.ts 和抓包写的

起法：`claude --output-format stream-json --verbose --input-format stream-json
--permission-prompt-tool stdio --include-partial-messages [--model] [--permission-mode] [--effort]
[--session-id | --resume [--resume-session-at --fork-session]]`，先发 `control_request{subtype:initialize}`。

会静默出错的几条：

1. **环境变量 `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` 必须带**。不带的话 CLI 不报
   `system/session_state_changed`，只剩 `result` 能当「一轮结束」—— 而插话会把正在跑的那次生成
   截断、先出一个 `result`（stop_reason=tool_use），插进来的话作为第二次接着跑。拿第一个 result
   当结束的表现是：插话之后这一轮被提前判完，插的那句话的回复没人收。官方 SDK 起 CLI 时也带它。
   一轮结束 = 看到过 `running` 之后的 `idle`。
2. **插话**就是往 stdin 再写一条 user 消息，带 `priority`：平时 `"now"`；正等人审批 / 回答时
   用 `"later"` —— `now` 会把那个等待中的 can_use_tool 回调掐掉，卡片撤了，这一轮卡死（官方
   适配器踩过）。user 消息要带 `origin:{kind:"human"}`。
3. **回退**：每条 user 消息带 `uuid`（= Gerdr 的 messageId，必须是 UUID），CLI 原样存进会话记录。
   回退时在 `~/.claude/projects/*/<sessionId>.jsonl` 里找到这条的 `parentUuid`，从那儿
   `--resume 旧 --resume-session-at parent --fork-session --session-id 新` 分叉。原会话不动；
   ACP 的 sessionId 因此会变（`RewindResponse.SessionId`），hub 要换 key。
   **Steers can be rewound too** (Claude Code's own `/rewind` lists them, marked "No code restore"). One the CLI
   picked up after the turn ended is a plain user message with our uuid. One that landed mid-turn is not a user
   message but an `attachment{type:"queued_command", source_uuid:<our uuid>}`: fork at that entry's parent.
   The adapter advertises this as `steering.rewind`; codex doesn't (a steer joins the running turn, `thread/revert`
   only cuts whole turns). The hub closes the cut turn with a `turn_end`, since the real one went with the rest.
   **分叉出来的新会话要等下一句话写进去才有记录**：进程起来了不算数（这句被 Esc 撤回、进程被收掉，下次还得照样分叉），
   适配器以「新会话的记录在不在」判断分叉成了没有。「从哪分叉」agent 只记在内存里，所以 `RewindResponse.Fork`
   交给 hub 存进 `Record.Fork`，接回会话时放在 `_meta.gerdr.fork` 带回去 —— 不然 Gerdr 一重启，
   第 4 条的兜底会把它起成一个空会话，前面的对话全丢（踩过：claude 说「这是第一条消息」）。
4. **建了会话没说过话就没有会话记录**，`--resume` 会报 "No conversation found"。适配器起进程前
   先看记录在不在，不在就按新会话（同一个 id）起；hub 那一侧对任意 agent 也兜了一层
   （接不回 + 一条用户消息都没有 → 新建一个顶上）。
5. 会话记录的目录名是 cwd 的有损变形（非字母数字换成 `-`，长路径还会截断），**同一个目录下
   可能混着别的 cwd 的会话** —— 列「以前的会话」时以记录里的 `cwd` 字段为准。
   **Claude moves itself with EnterWorktree / ExitWorktree** (measured, 2.1.317): its cwd changes in-process, and the
   whole transcript file moves to the worktree's project directory (`relocated` and `worktree-state` entries; nothing is
   left in the old one), so `findTranscript` falls back to a glob by id. `--resume` from the original cwd puts it back
   in the worktree by itself, and init then reports the worktree as `cwd` (symlinks resolved: `/private/tmp/…`). So the
   adapter keeps spawning in the session's cwd and only reports where it is (`acpx.WorkdirKey`, from init and the two
   tools' structured results `worktreePath` / `restoredCwd`); the hub keeps it as `Record.Workdir`, used for the
   branch, `!` commands, @ file search and the paths the chat resolves. Cwd stays the session's home (grouping, Work,
   resume). Not followed: the auto-allow rules still go into the cwd's `.claude/settings.local.json`.
6. 审批：`control_request{subtype:can_use_tool}`，回 `{behavior:"allow", updatedInput, toolUseID}`
   或 `{behavior:"deny", message}`。AskUserQuestion 也走这里：answers 塞进 `updatedInput.answers`
   （`{问题原文: 答案}`，多选用 ", " 连）。CLI 撤回请求发 `control_cancel_request`。
7. 用户的 `~/.claude/settings.json` 照常生效（比如 `defaultMode: auto` 时多数操作不会来问）。
8. **auto 模式下分类器拦的调用不走 can_use_tool**，CLI 自己拒、只在工具结果里留一句
   「…denied by the Claude Code auto mode classifier…」；stream-json 里也没有 /permissions。所以
   适配器认这句话，给工具调用挂 `_meta.gerdr.autoDenied`（能放行它的规则），界面上「允许并重试」=
   `_gerdr/allow_rules` 把规则写进 `<cwd>/.claude/settings.local.json` + 发一句话让它重试。实测：
   - 设置文件改了 CLI **不用重启**就生效（它监视文件）。
   - Bash 规则**逐段匹配**：`a && b` 写成一条精确规则匹配不上，要拆成 `Bash(a)`、`Bash(b)`（它自己的审批建议也是一段一条）。
     带重定向的命令，写的目标路径另有一道检查，规则管不到。
   - 用户在对话里明说要跑的命令分类器基本都放行，想造一个稳定的拒绝很难，所以 hook（PreToolUse 返回 allow）
     那条路没验证成，没用。

内存：一个会话一个 claude 进程（200–400MB）。闲置超时收掉进程（`claude.Options.IdleTimeout`），
下一轮 `--resume`。改思考强度只能换进程（`--effort`），标记 `respawn` 在下一轮前换。

## Codex（app-server）—— 有文档、有 schema

`codex app-server` 一个进程挂所有 thread。协议：按行 JSON-RPC（没有 `"jsonrpc"` 字段）。
类型：`codex app-server generate-ts --out <dir>`。npm 装的 `codex` 是 node 壳，`sysenv.FindCodex`
找包里的原生二进制直接起。

1. 插话 = `turn/steer {threadId, expectedTurnId, input}`，追加进当前这一轮（不打断）。
   Codex can acknowledge input after deciding to end the turn, then persist it after the final answer without
   sampling again. If a completed turn ends in that state, the adapter uses `turn/start` with empty input to
   continue from the saved message. The ACP turn stays open, and the message is recorded only once.
2. 回退 = `thread/revert {threadId, beforeTurnId}`，就地截断。哪一轮：`turn/start` 带的
   `clientUserMessageId` 会被存成 userMessage item 的 `clientId`，重启后也能用 `thread/turns/list` 找回。
3. 默认模式下 codex **没有阻塞式提问工具**：它把问题写在一条 `delivery:"async"` 的 agentMessage
   里（带 `questions`），然后自己 sleep 等回复。适配器把选项挂在 `_meta.gerdr.quickReplies`，
   界面画成按钮，点了就是一次插话。`item/tool/requestUserInput` 只在 plan 协作模式里出现，也接了。
4. 审批按轮覆盖：模式 = `approvalPolicy` + `sandboxPolicy`，每次 `turn/start` 带上。
5. userMessage item 在实时流里忽略（client 自己已经显示了），只在 LoadSession 重放时发。
6. **Code mode leaves no item for `exec` / `wait`** (default on since ~0.166): the model calls one `exec` tool with a JS cell
   that calls the real tools, and `wait` to poll a cell that yielded. The app-server emits items for the nested tool calls only;
   `exec` / `wait` themselves appear nowhere in the protocol (not live, not in `thread/read` / `thread/turns/list`), so a pure-JS
   cell left nothing in the chat (the codex TUI doesn't show them either). `codemode.go` reads them from the rollout file
   (`custom_tool_call` / `function_call` + `*_output`): live by polling before each non-delta notification plus a ticker during
   the turn (the call line is written before the nested tools run, so the card lands above them), on replay merged with the
   turn items by timestamp. `sleep` *is* an item (`type: "sleep"`, id = call id).
7. Manual compaction is `thread/compact/start {threadId}`. It cannot take summary instructions, so a panel sends a
   bare `/compact` to Codex. After compaction, `thread/tokenUsage/updated` can report the estimated new size in
   `last.totalTokens` with zero input and output tokens (measured on 0.166). Publish it as context usage immediately,
   so the composer and panel schedules see the new size before another request.

## An agent moving itself into a worktree (acpx.WorkdirKey, package worktree)

A session has a home folder (`Record.Cwd`: how it is grouped, its memory, what a resume passes as cwd) and may work
elsewhere (`Record.Workdir`), which the adapter reports in `session_info_update._meta.gerdr.workdir`. The UI uses it for
the branch in the pane header and the terminal opened beside the session; the hub passes it back in the resume / load
`_meta` (`extMeta`). Who moves it:

- Claude Code: its own EnterWorktree / ExitWorktree (`.claude/worktrees/`); the adapter reads their structured results
  (`claude/workdir.go`), and Claude restores the move itself on resume.
- Gerdr Agent and Codex: `enter_worktree` / `exit_worktree` from Gerdr, the git side in the top-level `worktree`
  package: `<repo>/.gerdr/worktrees/<name>`, branch `<name>` from `origin/<default>` (fetched) else HEAD, kept out of
  git status through `info/exclude`. Native keeps it in its session meta (`Workdir`) and every tool reads it per call.
- Codex, measured on 0.166 (`internal/agenthost/e2e_worktree_test.go`): no tool of its own, so the adapter adds two
  **dynamic tools** (experimental API, `thread/start` only; a resumed thread keeps them, but one started before can't get
  them) and answers `item/tool/call` itself. The move only takes effect at the next `turn/start`, which carries `cwd`
  ("for this turn and subsequent turns"): commands, the sandbox root and the cwd saved with the thread all follow it.
  Until then the running turn's sandbox only writes under the folder it started in — a worktree **beside** the repository
  refused every write mid-turn, one **inside** it doesn't, hence `.gerdr/worktrees/`; the tool's result tells the model
  to give its commands that workdir for the rest of the turn. `thread/resume` with a `cwd` moves the thread there (the
  given one wins over the saved one), so the adapter resumes in `_meta.workdir` when that folder still exists.
- External ACP agents (a `command` in config.json, e.g. `agy acp`): no worktree support, on purpose (the user's call,
  2026-11-25). ACP has no way to move a session's cwd, so a Gerdr-served MCP `enter_worktree` could only make the
  worktree and ask the model to use absolute paths there; one relative path and it edits the main checkout, which is
  what a worktree is meant to prevent. Support one by adapting it (its own tool, or an adapter that can move it).
- **External ACP agents have no system prompt to give** (2026-12-03). session/new takes only cwd, mcpServers and
  `_meta`, and agy ignores `_meta`, so what claude / codex / native get in theirs (project memory, repository notes,
  task folder, system file, gerdr's skills, the GUI and progress-notes hints, a role's prompt) never reached agy. The
  hub puts it in front of the first message of each agent session instead, as a `<gerdr-context>` block
  (`internal/hub/context.go`, `agentwire.ExternalPrompt`; Record.ContextSent = the agent session id it went to). The
  UI never draws it, also when the agent replays it, possibly fused with the user's text (ui transcript.ts). Build its
  `_meta` with `acpx.Meta(...)`: the readers take `_meta.gerdr.<key>`, and a flat map silently drops the project, task
  folder and project skills (that was the first version). gerdr's MCP servers go in mcpServers
  (`agentwire.ExternalMCP`, same source rule as claude / codex; http / sse only when the agent's mcpCapabilities say
  so); the panel's and the voice MCP always went there. Measured with agy: memory, a project skill, `! command`,
  progress notes and an MCP tool call all work.
- **External ACP agents get Gerdr's own full access** (2026-12-10, `internal/hub/fullaccess.go`). agy acp offers
  default / accept-edits / auto / plan, and even auto asks before a file outside the workspace; its
  `--dangerously-skip-permissions` is a flag of the whole process, so it can't be a per-session choice. An external
  agent with no permissive mode of its own gets a `full-access` mode added to its list; it never reaches the agent
  (which keeps its mode), Gerdr answers each permission request with allow itself (a plan's "ready to code?" still
  goes to the person) and ignores the agent's own mode reports while in it. Same id as Codex's, so ModeLevel and the
  permissive-default rules treat it alike.

## Gerdr Agent（native）—— 自己写的 agent，直接调模型接口

`agents/native` (a public package: other programs embed it; the protocol, extension methods and `_meta`
conventions are in its package doc, an in-process example in `agents/native/example_test.go`, what the three engines
support in `agents/EMBEDDING.md`): no subprocess; the loop,
tools and transcripts all live in Gerdr. It imports none of Gerdr's internal packages: Gerdr's skills / MCP settings,
MCP sign-in, the login shell's PATH, `GERDR_NATIVE_SESSION_ID` and secrets.json keys are injected through
`native.Options` by `internal/agentwire` (keep it that way — `go list -deps ./agents/... | grep gerdr/internal` must
stay empty; the claude / codex adapters get Gerdr's skill / MCP settings the same way, through their `Ext`
interfaces). `acpx`, `sysenv` and `rpcline` are public for the same reason. The model layer `native/llm`
speaks four protocols (Chat Completions, Responses, Anthropic Messages, Gemini generateContent; the protocol is picked per provider,
`Provider.API`), each hand-written rather than through an SDK so every gateway quirk is visible and fixable in one place.
Why not pi: interjections, subagents and rewind are missing from or the wrong shape in pi's loop, and pi is
sixty thousand lines; our loop is about a hundred (`loop.go`) and every step is visible. Config is the `llm` key of
config.json (example in the README), read fresh every turn.

会静默出错的几条（实测 / 抄 pi 的）：

1. **一条 assistant 的每个工具调用都要有结果**，少一个下一轮两家都 400。打断（cancel）时没跑完的调用补「被打断」的结果再结束；
   被打断的半截生成只留正文、不留工具调用和推理（半截的推理还回去会被拒）。
2. **DeepSeek 开着思考时历史里每条 assistant 都要带 `reasoning_content`**（没有给空串），带工具调用的那条要把原来的思考带回去。
   Thinking off ("off" effort, which embedders send even when the model doesn't list it): DeepSeek
   `thinking:{type:disabled}`; Claude Sonnet 5.x `thinking:{type:"between_tools"}` (disabled is a 400), other adaptive
   Claude (Opus 5.5…) `thinking:{type:"disabled"}` — leaving the param out keeps thinking on. Matched by model id.
   Responses 用 `store:false` + `include:["reasoning.encrypted_content"]`，推理 item 原样放回 input；中途换了协议的就丢掉。
3. 经网关的 GPT 在 Chat Completions 里，工具调用第一片之后每片都带 `"name":""`，拼的时候不能拿空名字覆盖（经网关实测）。
   Responses 的 `input` 必须是数组。工具结果里放不了图：图另起一条 user 消息跟在这批结果后面。
   Anthropic: assistant turns are replayed as the exact content blocks the API returned (`Message.Blocks`), not rebuilt
   from Text / Reasoning / ToolCalls: thinking blocks carry signatures, newer Claude models check that earlier turns
   weren't edited, and the split fields lose the block order. Anything that edits a message must clear `Blocks`
   (`keepPartial` does). Thinking needs `display:"summarized"`, or newer models stream empty thinking text.
   Gemini (native API, ported from pi's google.js / google-shared.js): its OpenAI-compatible endpoint drops thought
   signatures, which Gemini 3+ requires back on the current turn's function calls, hence a protocol of its own. A
   turn is stored as its parts plus the model (`Message.Blocks` = `{model, parts}`); signatures go back only to that
   same model and only when valid base64, never moved between parts; to another model thoughts become plain text.
   Function calls have no id on the Gemini API (we make one up and never send it, except to claude- / gpt-oss-
   behind Google). Tool images go inside `functionResponse.parts` on Gemini 3+, a separate user content before.
4. **插话不打断工具**：排队，下一次调模型前接到历史末尾。`Now` 掐当前这次生成；正在跑工具时，前台 bash 等 `urgentGrace`（1.5s）
   还没完就自己转后台，同一批里还没开始的调用直接回「没跑：先读用户的话」。Only cutting the stream made an urgent steer wait out a
   two-minute command like a plain one, and people kept withdrawing and resending it. Sub-agents and read-only parallel
   batches are still waited out. 「模型说完了 → 标成空闲」和插话入队在同一把锁里
   （`endIfIdle`），不然中间进来的插话被回成 injected 却没人处理。
5. 流断了（没有 finish_reason / response.completed）报 `stream disconnected`，hub 的 `retryable` 认它、发「继续」重来；
   拿到响应头之前的 429 / 5xx / 网络错误在 llm 层自己重试几次。
6. 没有沙箱，所以「Accept edits」只放行改工作目录里的文件，命令照样问；只读命令（ls、git status、rg……，`permission.go`）任何模式都不问。
7. bash 起在单独的进程组里，打断 / 超时整组杀（`sh -c` 起的 go test、npm 不跟着死会一直挂着）。
8. 会话记录 `<dir>/native/sessions/<id>.jsonl` 存**完整历史**，压缩是追加一条 `compact`，上下文从最后一条往后算 ——
   回退到压缩之前，截掉那条就回到压缩前的上下文。`/clear` 换新 id（和 claude / codex 的同一条路）。
   Before compaction the model is warned once (input past 80% of the threshold, `maybeNoteContext` in session.go) to
   save its progress — its todo list if it keeps one, details a summary would lose — and the system prompt says compaction lets it go on.
   Once per cycle, never a running countdown: telling a model how little is left makes it wrap up early, which is
   why Claude Code's default reminder doesn't report the real window either. The notice is a user message with no
   ID (replay and titles skip it), marked `contextNote` so the cycle knows it had one.
   Automatic compaction never fails the turn (compact.go): a failed or empty summary is retried once on a cut-down
   copy (big tool results, images, reasoning left out), then the oldest messages are dropped locally (`compact`
   entry with `keep`). Failing the turn made clients say "continue", and the next turn resent the same oversized
   summary request: seen 2026-11-10, 70+ times in a row on a 524k-window model, never compacted.
9. 指令文件：`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、git 根到 cwd 每层的 AGENTS.md / CLAUDE.md 都拼进系统提示词；
   skill 列表（内置 + Claude Code 的 + Gerdr 的，按设置的来源）只给名字、描述、路径，模型自己去读。
10. bash 的环境里有 `GERDR_NATIVE_SESSION_ID`，`gerdr session current` 拿它认自己。
11. **后台任务**（`bg.go`）：bash / task 的 `run_in_background`，或界面上「转到后台」（`_gerdr/task_background`，前台的命令 / 子 agent
    在等的 select 里收到就把自己交给后台 goroutine）。跑完时会话在跑 → 通知排进插话队列；闲着 → 自己开一轮，前后发 `autoTurn` true / false
    （hub 当成 agent 自己跑起来了，和 claude 后台任务跑完一样）。子 agent 的 ctx 不挂在这一轮上，前台时这一轮被打断由 select 转达。
    后台任务只在内存里，Gerdr 重启就没了。
12. **MCP**（`mcp.go`，自己写的客户端，只有 initialize / tools/list / tools/call）：stdio、streamable HTTP（响应可能是 JSON 也可能是一段 SSE，
    带 Mcp-Session-Id）、老式 SSE（先等 endpoint 事件）。**只用 Gerdr 那份**（~/.gerdr/ext.json 里开着的），不看设置里的来源：
    以前「Agent 自己的」对它来说是借 Claude Code 配的（~/.claude.json、项目 .mcp.json），分出「引擎」之后用户看不懂一个引擎为什么跟着
    另一个引擎的配置走（用户定的改法）。升级后头一回启动 `ext.MigrateNativeMCP` 把以前借着用的用户级那些拷进 Gerdr 那份一次
    （`<dir>/native-mcp-migrated` 记着；项目 .mcp.json 里的不拷）。skill 还是借 Claude Code 的（~/.claude/skills），没改。
    同一份配置整个 agent 只起一个、各会话共用；起不来的 1 分钟内不重试；每轮最多等 30 秒，没起完的这轮先不带。
    工具名 `mcp__<服务器>__<工具>`，最长 64（两家接口的限制），标了 readOnlyHint 的不审批。**不支持 OAuth**：要登录的服务器（401）算没连上。
    **A server that doesn't connect is not announced in the chat** (2026-12-17: ten broken servers opened every session with ten
    notices). Why it failed: the user has `/mcp`, the agent `gerdr mcp status` (the gerdr-setup skill tells it). Not a tool
    for the model: every request would carry it, and engines other than this one would go without.
    设置里不单独列它连了哪些、连没连上（以前有一块「在用的」+「检查连接」，用户觉得没必要，删了）：要连的就是「Gerdr 的 MCP」里开着的。
13. web_fetch 按域名审批（`fetch:<host>`）：联网能把数据带出去，不算只读。HTML 自己转成 Markdown 风格的文字（x/net/html），不另调模型总结。
14. **Long-term memory** is Gerdr's, not this agent's (docs/dev/MEMORY.md, 2026-12-14): the three layers come in through
    `AppendPrompt` like every agent's, and `Options.MemoryFile` (memstore.LayerOf) says which files they are — writing them
    with write / edit and deleting them with `rm` needs no approval (`decide`'s memoryWrite / `memoryRm`: only .md, no
    globs or other commands in the rm) — with a click for every fact nobody would let it remember. Until then it had its
    own folders (`native/memory/global`, moved into the global layer at start-up, and `projects/<slug>`, shown as
    read-only older notes).
    系统提示词里写明模型名：不写的话问「你是什么模型」它只能猜（用户问过）。
15. **Settings → Memory** (`internal/memstore` + `server/memoryapi.go` + `ui/…/MemorySettings.tsx`): the three layers
    (global, each project's, each repository's notes) in one page. The endpoints write files, so only .md files of those
    layers count (`memstore.Allowed`): the path against the roots as given and the resolved path against the resolved
    roots (macOS's /var and /tmp are links themselves, mixed they don't match); a new file resolves its deepest existing
    folder. A repository's notes are one file, edited whole. Deleting an entry drops its MEMORY.md line too.
16. **What the user sees while it works** comes from two things that only work together (measured on claude-opus-5-5
    through an Anthropic-compatible gateway, 2026-10-30):
    - The "keep the user posted" line in `basePrompt` (`prompt.go`), copied from Claude Code's system prompt: before
      the first tool call say in a sentence what you're about to do, give a brief update when something matters or the
      direction changes, in the user's language. Without it the model often ran several tool calls in a row without a
      word, and there was nothing to show. It helps every model (GPT / DeepSeek notes show as text between tool calls).
    - Claude's `thinking.display` (`Model.Thinking`): `updates` (beta `thinking-display-updates-2026-08-18`, default on
      Opus / Sonnet 5.5 and Fable 5+, what Claude Code sends) hides the reasoning and returns only the model's own short
      notes, sometimes as thinking, mostly as text. `adaptive` (= `summarized`, default on older Claude) is a separate
      model's long English summary of the reasoning: always there, hard to follow. The default `omitted` streams thinking
      blocks with empty text. With `updates` but without the prompt line, eight steps in a row showed nothing at all.
17. **Images are shrunk before they enter the history, the way Claude Code does it** (`images.go`, limits set in
    `agentwire.ImageLimits`; native's own default is none, for embedders). Anthropic's per-image limit depends on how
    many images the *whole request* carries: up to ~20 an edge may be 8000 px, past that 2000-3000 px ("image
    dimensions exceed max allowed size for many-image requests"). A tall screenshot read early goes through fine; once
    images pile up after the last compaction the same request is a 400 on every turn, because the image stays in the
    history (seen 2026-11-02: a 1440×3310 screenshot as the 23rd image since the last compaction). So size can't be
    decided per request; every image is fitted once, on the way in, to Claude Code 2.1.316's limits (read from its
    binary): each edge ≤ 2000 px whatever the model allows (its model table says 2576 for new models, but every
    provider is capped at 2000), at most 4784 tiles of 28×28 (`ceil(w/28)·ceil(h/28)`, the newer models'
    `maxImageTokens`; binary search for the largest size that fits), and 3.75 MB raw (5 MB base64), re-encoding as JPEG
    at quality 80 / 60 / 40 / 20. `TestFitImageMatchesClaudeCode` holds sizes computed with its algorithm. Every path
    goes through it: pasted images, `read`, caller tools, MCP results (these used to skip it), and transcripts loaded
    from disk (`limitHistory`, in memory only, so sessions saved before the limits work again). Not copied: Claude Code
    first tries palette PNG for an over-size PNG; the standard library has no decent quantizer, so we go straight to
    JPEG.
    What tools return is cut further (`toolImage`, `dropOldImages`; `ToolJPEG`, `ToolKeep`), since it piles up: a
    session of building a web page had 30 screenshots in it, 9.2 MB sent again at every step, and the model answered
    the slower the bigger the request (median wait before the first token 1.6 s under 0.2 MB, 9.5 s over 8 MB,
    2026-12-29). An opaque PNG becomes a JPEG of quality 80 (40 real screenshots: 12.4 MB to 3.2 MB), and a request
    carries the latest 8 to 15 of them, a line of text in place of the older ones. They are dropped 8 at a time, not
    one by one: each time the provider's prompt cache is lost from that point on. The person's own images always stay.
    Codex does the same thing for OpenAI models with other numbers (`codex-rs/utils/image`, `core/src/image_preparation.rs`,
    read at cb1bc0a, 2026-11-01): images are fitted when they enter the history (and again on replay), by the image's
    `detail`. `high` (the default): each edge ≤ 2048 px and at most 2500 patches of 32×32; `original` (only models with
    `supports_image_detail_original`, or every image under the `UnifiedImageBudget` feature): ≤ 6000 px and 10000
    patches. Edge first, then shrink by area and round the patch grid down. No byte limit (1 GB sanity guard only);
    it keeps PNG / JPEG / WebP (JPEG re-encoded at 85), GIF becomes PNG; MCP images pass through untouched. The point
    there is matching the server's own downscaling so context accounting is right, not avoiding a 400.
    Examples (Claude Code / Codex high / Codex original): 1440×3310 → 870×2000 / 891×2048 / unchanged; 3024×1898 →
    2000×1255 / 1989×1248 / unchanged; 2000×2000 → 1932×1932 / 1600×1600 / unchanged. Today native applies Claude
    Code's limits to every model; per-protocol limits (Codex's for OpenAI) would be the next step if it matters.

测试：`go test ./agents/native/...` 用假接口跑主循环；`NATIVE_LIVE_BASE / NATIVE_LIVE_KEY / NATIVE_LIVE_MODELS` 设了才跑真模型（花钱）。

### What a provider's model list says (`native/modellist.go`)

Thinking levels per model can't be read from OpenAI's or Gemini's model lists, so they are guessed from the id
(`GeminiEfforts`…), and the guess goes wrong: gemini-4-neon was offered low / medium / high while subhub's upstream
takes xhigh too. A gateway that knows can say so per model: `"reasoning": {"efforts": [...], "default": "..."}`
(subhub, both `/v1/models` and `/v1beta/models`), and `architecture.output_modalities` (image → an image model).
Order: the model's own config, then the list, then the id guess (`fromList` runs before `withDefaults`, which only
fills what is empty). The lists are fetched in the background, hourly, keyed by provider + key; the first config
read after start goes on without (the effort picker of the very first session may still show the guess). Only with
`Options.ModelLists` (gerdr sets it): embedders and tests don't get GETs to `/models` they didn't ask for.

### Image generation (`native/image.go`, `llm/image.go`, `/api/image`, `gerdr image`)

One model makes images for every agent: `llm.imageModel` (empty = the first image model, Gemini providers first).
The native agent calls it through its `generate_image` tool (offered only when a model resolves); Claude Code / Codex
through `gerdr image gen`, which posts to `/api/image` so the request goes out from the backend with the keys there
(agents' environments don't have them); the images come back in the response and the CLI writes them where it runs.
Not a session model on purpose: image models (Nano Banana, gpt-image) don't do function calling, so choosing one as a
session's model would lose every tool.

- `Model.Kind` "image" keeps a model out of everything chat (`Config.models()` skips it; `allModels()` has it). Guessed
  from the id (`-image`, `gpt-image`, `dall-e`, `nano-banana`), not `imagen`: that is Google's `:predict` API, which we
  don't speak. The automatic pick only takes models of kind image: a provider on the Gemini protocol (a gateway)
  doesn't necessarily have Nano Banana.
- Gemini: `generateContent` with `responseModalities ["IMAGE"]` (with TEXT allowed too, Nano Banana now and then
  answers with only a sentence; a 400 about modalities retries with `["TEXT","IMAGE"]`) and `imageConfig.aspectRatio` / `imageSize`
  (`imageSize` only on Pro image models — sent only when asked for). Pro models also return draft images as parts with
  `thought: true`: skip them. No `n`: n requests in parallel. A refusal comes as text or finishReason `IMAGE_SAFETY`
  with no image: reported as the error. Multi-turn editing with thought signatures isn't used: each call is one
  request with the images to edit attached.
- OpenAI: `/images/generations`, or multipart `/images/edits` (`image[]`) with reference images. gpt-image refuses
  `response_format` (it always answers base64); DALL·E needs `response_format: b64_json`. Many gateways have Chat
  Completions but no Images API: their 404 is reported as that.
- Qwen-Image (`llm/image_qwen.go`, told by the id): also `/images/generations`, but editing is the same JSON request
  with data URLs in `image` (no `/images/edits`), it answers with links (b64_json only with n = 1), takes any size up
  to 2048x2048 in area (above 2.25M pixels costs double, so an aspect ratio alone stays below, and an edit asks for its image's own size: left out, the model enlarged it), and transparency is
  `force_rgba`. `consistent_edit` (keeps what the prompt doesn't mention, excludes `force_rgba`) isn't sent.
- Image MIME types come from the bytes, not the label (gateways mislabel).
- The settings page's Test on an image model makes one small image (it can't "reply OK").

## 用量额度（`_gerdr/usage` → hub/usage.go → `/api/usage` → 插件面板的 UsageMeter）

不发 `/usage`（那会进对话记录、输出是给终端看的文字）。两边都有结构化的口：

- claude：stream-json 的 `control_request{subtype:"get_usage", skip_behaviors:true}`，就是 /usage 背后那个（CLI 里标着
  Experimental）。`rate_limits.limits[]` 是服务端给的整份清单（session / weekly_all / weekly_scoped 带模型名），有它以它为准。
  `skip_behaviors` 省掉扫 7 天本地记录（/usage 的「花在哪」）。没有活着的会话进程时临时起一个、initialize 后问、问完关：
  没说过话的进程不写会话记录，1～2 秒；临时那个不带 skill / MCP 参数。
- codex：app-server 的 `account/rateLimits/read`，`rateLimitsByLimitId` 每个桶 primary / secondary 两个窗口，`resetsAt` 是秒。
- agy（Antigravity CLI）：`agy acp` 没有额度 RPC，改跑 `agy usage --json`（`internal/hub/agy_usage.go`），把各模型组（Gemini Models 为主行、其余如 Claude/GPT 为附行）的 `remaining_fraction` 换算成已用百分比。

hub 每家缓存 2 分钟、并发的只真问一次，所以界面几个窗口一起轮询也不会一直起 claude 进程。

输入框里的 `/usage` 也走这一份：Composer 的 `runLocal` 接住、在输入框上面弹一小块 UsagePanel，不发给 agent（claude 的会起一轮，
codex 的 app-server 没这个命令）。代价是没有 claude 那段「用量花在哪」—— 那段只在 CLI 的 /usage 文字里有。

## 输入框里的 `!命令`（hub/shell.go）

照 Claude Code 的 bash 模式：不发给 agent、不起一轮，Gerdr 在会话目录里用登录 shell 直接跑（没有 stdin，自己一个进程组，停止时整组杀）。
stream-json / app-server 都没有这个口（Claude Code 的 `!` 是 TUI 输入框自己做的），三家 agent 一个做法。

- 日志记 `shell` / `shell_out`（攒 200ms 一段，最多 256KB）/ `shell_done`（退出码；stopped / lost；Text = 完整输出的文件），界面画成命令卡片（chat/ShellCard）。
  完整输出另写一份文件（`sessions/<id>.shell/<运行 id>.log`，最多 64MB，删会话时一起删）：日志只记开头，结尾（报错）常在后面。
- 卡片默认收起只露 3 行（照 Claude Code 的「… +N lines」，正好多 1 行就全露）：在跑 / 失败露最后 3 行，成功露开头；收起时不折行。
  原来整段摊开，跑两条 ls 就占满一屏（用户报的）。日志记满时卡片上给「打开完整输出」（文件查看器开那个文件）。
- 长输出照 Claude Code 处理 Bash 长输出的办法：超过 30000 字（或日志记满）不内联，给 agent `<persisted-output>`（文件路径 + 开头、结尾各 2KB），
  要细看它自己去读。原来是掐头去尾、中间直接删掉，agent 再也看不到。
- 带给 agent：下一条消息（包括插话）前面接上 `<bash-input>…</bash-input>\n<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>\n`
  （Claude Code 自己记 `!` 的格式），一条命令一块。「还没带的」= 最后一条用户消息之后跑完的，从日志推，不另存：撤回 / 回退掉那条消息，命令自动算回没带。
  日志里的用户消息记的是带上之后的原样 —— agent 记录里就是这样，CatchUp 比对、重新载入才对得上；块末尾的换行不能省（claude 记录里几块文字直接拼，hub 按换行拼）。
  界面、标题、撤回放回输入框都认 `<bash-input>` 开头跳过这几块；重新载入后没有 shell 事件，靠解析这几块画回卡片。

## A live call's lines in the chat (hub/voice.go)

The live-voice add-on posts each line of a call as it is said (`POST /api/sessions/{id}/voice-turns`, `g.sessions.voiceTurn`):
a `voice_turn` event (role user / assistant, text, turn = the line's id, call), drawn as a bubble (chat/VoiceLine), no
turn of its own. Same model as `!` output: the lines after the last user message ride in front of the next message,
whoever sends it, as one `<gerdr-voice>` block (header line, then `User: ` / `Voice: ` lines, ending in a newline for
the same CatchUp reason). The same turn again appends a new event with the new text; readers take the last one (a line
corrected after it was carried goes again). A line still being said comes as `partial` updates (live captions, ~3 a
second): only its first is logged, to hold its place; the rest go out to open chats without touching the log, and
the agent only ever gets finished lines. The bubble sits where the line began, also while the agent works: the call,
the requests it passed on and the replies read in the order they happened. Parking it at the bottom like a `!` card,
as at first, put what the person said under the answer to it. Said while the agent writes a stretch of text, it waits
right under it and lands when the next thing starts (another stretch, a tool call, a message, the turn's end), so a
Markdown list or code block isn't cut in two (Transcript.held). The request the call passes on is sent `inPlace`
(Event.InPlace): drawn where it was sent, right under its bubble, its "queued" state shown there, instead of waiting at
the bottom until the agent reads it like a typed steer. Replayed from the agent's transcript (no events),
the block is parsed back into bubbles. Titles, `ctx.sessions.read`'s user text and "put back in the composer" skip it.
- Sending it right away (setting `autoSendShell`, on by default; the UI passes `send` to `POST …/shell`): once the
  command finishes, the hub does the empty send itself (`Session.sendShellOutput`), so the output starts a turn (or
  steers into the running one) instead of waiting. A command the agent asked for is one it is waiting on, and people
  missed the empty send after it (user report). Done in the hub, not the UI, so a page closed during a long command
  still sends. A stopped command doesn't send (its output still goes with the next message). Off = the old behaviour.
- agent 不知道有这个功能：Claude Code 只在交互式终端里告诉模型「让用户敲 `! <command>`」，stream-json 下没有。`acpx.ShellHint` 补上，
  并要它写成 `!` 开头的行内代码（或每行都以 `! ` 开头的代码块），界面在旁边画「运行」（chat/Markdown.tsx）。
  认命令要求 `!` 后面有空格、再接像命令开头的字（字母、数字、路径…）：正文里说起这个功能写的「`!命令`」「`! <command>`」、
  代码里的取反 `!Se()` 都不能冒按钮（都踩过）。
- 「运行」旁边的箭头还能放进终端跑（actions.runInTerminal）：新开一个（会话右边分屏，建终端时带 `input`，shell 还在读 profile 时写进去也不丢，
  PTY 先攒着；代价是那行命令会在提示符出来之前先回显一次），或者敲进会话旁边已经开着的终端（`POST /api/terms/{id}/input`，那个 shell 没了就新开）。
  终端能交互（gh auth login 选选项、输密码），但输出不进对话。ShellHint 只有一句（照 Claude Code 原话的写法），
  末尾括号里交代没有 stdin、要输入的让人从菜单改在终端跑 —— 省掉的话 agent 会把 `! gh auth login` 当成点了就能跑的（实测）。
- The terminal's output reaches the agent only if it asks: `gerdr pane read [<pane>] [--lines N]` (layoutapi.go `pane.read`,
  term/text.go). With no pane it reads the terminal in the caller's tab — focused one, else the last — the same one
  "run in the current terminal" types into. The last clause of ShellHint tells the agent it exists: without it, after
  the user ran `npm publish` in the terminal and said "it failed", the agent said it couldn't see the panel and went
  reading npm's log files. Not pushed into the next message like the in-chat run: a terminal has no "command finished"
  (no shell integration), so there's nothing to cut at.
  The ring holds raw PTY bytes, so `Text` replays them with just enough terminal for line-oriented output: \r, erase
  line / below, cursor left/right/up/down, wrapping at the PTY's current width (zsh redraws a long command line counting
  on it; wrapped rows are joined back), and the alternate screen dropped (vim / less). Absolute cursor moves aren't
  followed: a full-screen program still open reads as garbage. The first line of a "run in new terminal" is the
  command echoed before the prompt (see above).

## 回退只回退对话，不动文件

以前 hub 用影子 git 仓库（`~/.gerdr/snapshots/`）给 cwd 打快照、回退时一起恢复文件，已经删了：
cwd 以外改的文件（Bash 写 `~/.zshrc`、隔壁项目）管不到；同一目录的多个会话共享快照，恢复会把别的
会话的改动一起退掉；大目录打快照拖慢发消息。两家 agent 自带的文件回退也靠不住（claude 的 checkpoint
不管 Bash 改的文件，codex 没有），所以干脆不做，要回文件让人自己用 git。

## Continuing a conversation with another agent (hub/handoff.go)

The New Session history list and /resume show every agent's sessions in the cwd; picking one while a different
agent is selected (e.g. Claude's quota ran out, continue in Codex) calls `POST /api/sessions` with `continueFrom`.
No agent can load another's transcript, so the hub makes a **new** session for the target agent whose log is a
copy of the source's events plus a `notice` with `level:"handoff"`; the source session is left untouched (it can
still be resumed with its own agent). Title / TitleKey / CustomTitle are copied so the list reads the same.

- The target agent learns the history from the first user message after the handoff notice: `SendFrom` prepends a
  `<gerdr-handoff from="…">` text block (same mechanism as `!command` output in shell.go). Inline it carries user
  and assistant text plus tool titles only, capped at 80000 runes and cut at a `\n## ` turn boundary, keeping the
  newest turns; the full transcript with tool outputs goes to `sessions/<id>.handoff.md` and the block points
  there, so the agent can read details on demand without blowing its context on turn one.
- Replies are labelled "Assistant", not the agent's name: after chained handoffs (Claude → Codex → Claude) the
  copied log mixes agents and a name per turn would be wrong half the time.
- The block is only sent while no user message has gone out since the latest handoff notice, so it is sent once.
  The UI hides it (transcript.ts `isHandoffContext`) and the title code skips it.
- Rewinding to a message before the handoff notice is refused (`chatlog.ErrBeforeHandoff`): the target agent never
  had those turns as real turns, so there is nothing on its side to roll back to.
- Refused when the source is running (the copy would miss the tail) or when the agent is the same (that's a plain
  resume).
- **One name, here and in the agent**: renaming a session in Gerdr renames the agent's own (`_gerdr/rename`, hub
  `pushTitle`): claude by the control request `rename_session` while it runs, else by appending its `custom-title` /
  `agent-name` lines to the transcript; codex by `thread/name/set`; native in its meta. Auto titles aren't pushed.
  The agent tells the change back (claude `session_title_changed`): `pushedTitle` keeps that from undoing a second
  rename made meanwhile. A name read back from the transcript by a new process (`stored`) that was known already
  (`Record.AgentTitle`) is no news: it used to put an old /rename back over a later name.
- **Fork** (`CreateOptions.Fork`, the session menu's "Fork…", `/fork`, `gerdr session fork`): a new conversation named
  "Fork: <title>", the original left as it is. Two ways, by engine (`Hub.engine`: a role's base):
  - **Same engine** (hub/fork.go `forkSame`): the agent copies its own session (`_gerdr/fork`) and the fork resumes
    the copy, so its prompt starts with the original's word for word: the prompt cache hits and the agent has the
    whole context, tool output included. claude: Gerdr copies the transcript itself (agents/claude/fork.go), only
    each line's `sessionId` swapped, the `<id>/` side folder copied, and the title lines (`custom-title`, `ai-title`,
    `agent-name`) left out, or claude would report the original's name (a /rename even as the user's) on resume. Not
    claude's `--fork-session`, by the user's choice. Message uuids stay, so a rewind in the fork works, past the fork
    too (the `fork` notice doesn't block it). native: its record copied, the /rename title dropped. codex: the
    app-server's `thread/fork`, because a codex 0.166 thread is also registered in its sqlite databases
    (`state_5.sqlite`…) and `thread/resume` takes only an id, so a copied rollout file would never be found. The
    fork keeps the original's mode / model / effort / folder.
  - **Text with the same engine**, when asked for (`CreateOptions.ForkText`: the Fork dialog's tick box, off by
    default; `gerdr session fork --text`): a fresh context that starts from a summary instead of the copy.
  - **Another engine** (always; there is no option), or the agent couldn't copy (nothing written yet, e.g. new or rewound and not spoken since; a
    variant with its own records folder; an external agent): the handoff above, whose `Handoff.Fork` makes the first
    message's block say it's a branch that goes its own way while the original carries on, not a takeover.

  Auto-naming (title.go `contextPrompts`) counts only the messages since the fork (the `fork` notice, or the fork's
  handoff notice), from the first one, and keeps the "Fork: " prefix, so several forks of one conversation get told
  apart; the agent's own title is ignored there (claude titles a session by its first message).

## 界面：没有打包环节（internal/uisite）

界面就是 `ui/` 这个目录的源码（默认装到 `~/.gerdr/ui`，`GERDR_UI` 指到别处）。目的是**让 agent 能直接改界面**：
「加一个每周额度的显示」不用开发、编译、发版，agent 改完保存，用户眼前的界面就变了（内置的 gerdr-ui skill 教它怎么改）。

- 每个文件用 esbuild 单独编成一个 ESM（`/_ui/m/<路径>?v=<版本>`），本地 import 换成依赖的 URL，第三方包 external。
  版本号 = 自己的内容 + 依赖的版本的哈希，依赖变了往上一路变；循环 import 的一组共用一个版本（Tarjan）。
  编译结果按「路径 + 内容」缓存在内存和 `~/.gerdr/cache/ui/modules/`。
- 第三方包：importMap 只给代码里**真用到**的 specifier 生成（esbuild 报上来的），版本取 `ui/package.json`（写精确版本）。
  URL 指向本机的 `/_esm/` 代理（转 esm.sh，结果落盘，离线也能开）。全页面只能有一份 React：默认走生产版（不带 `?dev`），
  **别的包一律 `external=react,react-dom`，react-dom 自己也 `external=react`** ——
  不然 esm.sh 按 peer 范围给 react-dom 挑一个 react，和我们的不是同一个模块，hooks 当场报错。
- **Production React by default, development per device** (`prod.go`; Settings → Labs turns it off with cookie
  `gerdr_react=development`): the primary build and primary vendor bundle (`build()` / `useVendor()`) are production
  (no `dev` in the query), `react/jsx-dev-runtime` points at a served shim (`@jsx-dev-prod.js`, jsxDEV → jsx / jsxs)
  since the UI's own modules are still compiled once with JSXDev, and React Refresh is left out (no production build):
  the runtime re-renders the page from its entry on an edit, so component state is lost but the store isn't. When a
  device opts into development (`gerdr_react=development`), `devFor` builds the `?dev` import map (with React Refresh
  and real `react/jsx-dev-runtime`) and a separate development vendor bundle on demand (never downloaded or bundled at
  startup unless asked for; `ServePage` waits up to 20 s and falls back to production with `react = "preparing"` if
  still building). Build ids stay the primary build's, so hot updates, reloads and error reports are unchanged. Measured
  on the overview at phone width, CPU 4× slowed, 546 sessions: a pushed session summary cost 35 ms of main thread on
  development React, 9.5 ms on production; a tab switch 73-82 ms vs 37-52 ms (tabswitch.mjs), which made it the default.
- **Vendor bundle** (`vendor.go`): the import map doesn't point at esm.sh's files directly but at a bundle the
  backend builds from them with esbuild (sources still fetched through `/_esm/` and its disk cache; no npm), one
  entry chunk per specifier plus shared chunks, under `/_esm/~vendor/<key>/`. esm.sh splits packages very finely
  (every package also starts with a re-export stub), and the browser discovers those files one import level at a
  time: measured 414 requests, 67 s cold and 17 s with a warm cache at 150 ms per request (phone via relay);
  bundled, 34 requests, 9.4 s cold (8.7 s of it the server-side build) and 6.6 s at 150 ms. The key is the
  specifier → URL map, so editing the UI's own files never touches it and hot reload is unchanged; adding a package
  changes the import map (already a full reload) and the page shows a "preparing" screen until the new bundle is out
  (about 1–2 s when the packages are cached). One build = one React, the same rule as before. `import()` inside a
  package (shiki's languages) stays external and loads per file. A failed bundle falls back to the per-file map.
  The cold build's time is almost all downloads, not esbuild (0.2 s): 414 files from the esm.sh instance, at
  least 8 import levels deep (a level is only known once the previous one is parsed), each request 1.3–2 s from
  here (through a proxy exiting in Frankfurt; even CloudFront cache hits). Measured 8.7 s and 16.6 s on two runs.
- The page lists everything the first render loads statically as `<link rel="modulepreload">` (after the import map:
  a preload starts module loading, and a later import map is ignored): the UI's own non-lazy modules plus the vendor
  entry files they use and the shared chunks those pull in (`manifest.json`'s `static`). The browser then fetches it
  all in one round instead of one import level at a time. The UI's own files are **not** bundled: hot reload
  imports a changed file by its new URL, and a bundled copy next to it would be a second instance of the same
  module (two zustand stores). Over HTTP/2 (the relay and LAN ports negotiate h2) the request count itself is
  cheap; the levels were the cost. Measured over h2 at 150 ms: 3.6 s → 1.4 s (20 Mbit/s), 5.2 s → 3.8 s (4 Mbit/s,
  where bandwidth is now the limit). Preloading only fetches and parses, it doesn't run anything, so React Refresh
  still hooks in before react-dom executes.
- Responses to non-loopback clients are gzipped (`server/gzip.go`): the first load over the relay is 5.75 MB of text
  uncompressed, 1.42 MB gzipped; at 4 Mbit/s + 150 ms that's 14.0 s → 7.2 s. Loopback is skipped (the App gains nothing).
- esm.sh 返回的模块里 import 的是 `/react@…/es2022/…` 这种根路径，经过代理落在我们自己的根上，所以代理要把
  import / export from 里以 `/` 开头的串改写成 `/_esm/…`（`esm.go`）。esm.sh 第一次被请求某个包时现场编译，偶尔 5xx，
  代理重试几次（实测 hast-util-to-parse5 第一次 500、再要就好）。
- 页面：`src/pages/` 按文件路由（react-router），`src/layout.tsx` 可选。入口是生成出来的（`routes.go`），它 import 的
  `react-router` 不在依赖图里，importMap 要无条件带上（漏过一次：入口加载失败、整页卡在「加载中」）。
- 热更新：250ms 扫一次签名，稳定一轮才建（agent 一次改好几个文件别推好几次），经 SSE（`/_ui/events`）推给页面。
  能找到 React Refresh 边界（导出全是组件的 .tsx）就就地替换、状态保留；找不到就重新渲染入口；编译出错盖一层报错，修好整页刷新。
- Styles come from Tailwind's browser build (classes compiled in the page as they show up): no CSS imports in code, no
  packages or `@plugin` in `src/index.css`. Its traps (CSS a frame late, CSS silently doing nothing) are in
  docs/dev/TAILWIND.md.
- The page's CSP is `connect-src 'self'`: the UI (add-ons included) can't fetch another origin, whatever CORS headers
  that server sends. Add-ons go through `g.fetch` (POST /api/addons/{id}/fetch, the backend makes the request).
- importMap 只能内联，内联脚本靠每次请求一个 nonce 过 CSP。
- 页面里的报错（渲染出错、点按钮抛异常）POST 回 `/api/ui/errors`，`gerdr ui status` 能看到 —— agent 改完界面靠它确认没改坏。
- 界面目录用 **git 三方合并**升级（`internal/webui/gitmerge.go`）：`upstream` 分支的每个提交是 Gerdr 发的一版
  界面快照（临时 index + commit-tree，不碰工作目录），`main` 是正在用的、人和 agent 在上面改。新版来自两处，走同一条路：
  App 内嵌的那份（启动时 `Install`）和开发时仓库的 ui/（`gerdr ui sync ui` / `make sync-ui`，开着的窗口直接热更新）。
  合之前先把 main 上没提交的改动提交掉；**冲突时 abort、照旧用现在这份** —— 冲突标记留在源码里界面当场编译失败，整个 App 就没法用了。
  `gerdr ui status` 报 `pending_upstream`，agent 跑 `gerdr ui merge` 才把冲突摆出来解决。
  版本号是文件内容的哈希（快照提交里的「界面版本:」），内嵌那份和 sync 那份的排除规则必须一致（`skipFile` ↔ Makefile 的 rsync），
  不然同一份界面算出两个版本、每次启动都白合一次。没有 git 的机器退回老办法（按 `.gerdr-ui.json` 的哈希判断改没改过）。

## 多个会话互相调用（`gerdr session …` + 内置的 Gerdr skill）

和 herdr 的 `herdr agent …` 一个用途：一个会话里的 agent 开新会话、派活、等、读回复。

- 找服务：Gerdr 起 agent 时往环境里塞 `GERDR_ENV=1`、`GERDR_DIR`，并把 Gerdr 所在目录加进 PATH（`sysenv.SetGerdrContext`）。
  其余 `GERDR_*`（令牌、端口）不往下传，CLI 自己从 `<dir>/server.json`、`<dir>/token` 读。
- 认自己：claude 给命令的环境里有 `CLAUDE_CODE_SESSION_ID`，codex 有 `CODEX_THREAD_ID`（实测），CLI 拿它们问
  `/api/resolve` 换 Gerdr 会话 id。claude 回退之后会话 id 会变，hub 那边跟着 rekey，所以按 agent id 查永远是当前的。
  `/clear` changes the id too, but the tab's gerdr session keeps running under the new one and the conversation before
  it is split off into a detached session that keeps the old agent id and title (`hub/clear.go`): one gerdr session per
  agent session, so /resume lists it like any other. A side list of old ids on the tab (`Record.Cleared`, now migrated
  away on load) went stale once an old context was resumed and showed up twice.
- 发消息带 `from`，对方界面上标「来自会话 X」；`gerdr session new` 开的是调用者的子会话（`Record.Parent`）：WS 推 `open` 带上 parent，界面不给它开 pane，
  在跑 / 等人时列在父会话那一行下面（`openSessionNear`、CodeList `childRows`）。分屏开在调用者旁边曾把只有一个 pane 的 tab 变成左右两半
  （2026-12-07）。`--open` / `--focus` / `session open` / fork 才在旁边分屏；`send` 给一个没开着的非子会话，开成它文件夹那个工作空间里的新 tab，不进发送方的 tab。
- **自动放行**：codex 的沙箱连本机端口都算联网，每条 `gerdr session …` 都会来要审批；codex 的「本会话都允许」又只放行一模一样的那条
  命令 —— 协作时每一步都要人点，没法用。所以两个适配器对「只是一条 gerdr session / ui / workspace / tab / pane 命令」直接放行（`sysenv.SafeGerdrCLI`：
  不能拼别的命令、不能有 `$()`、重定向；**不能带 `--mode`**，否则沙箱里的 agent 开一个 bypassPermissions 的会话就等于给自己提权）。
- **Sessions (herdr's `--session`) keep agents apart.** In the layout a session is a `space` on each workspace
  (`ui/src/lib/layout.ts` `Space`; unset = `default`, so old layouts need no migration). Workspaces stay in one flat list, so
  everything that walks the whole layout (locating a conversation, shutting an agent down once no pane shows it) is unchanged;
  only the views filter (sidebar workspaces and agents, next / previous workspace). The current session
  is the active workspace's, and the active workspace is part of each client's own `View`, so each window shows its own session,
  like attaching to a herdr session. Focusing a conversation that's in another session (a notification) just switches over.
  Isolation for agents: `server.SessionSpaces` maps every conversation shown in a pane to its session; the CLI's `list` (and so
  `resolve`, which every command goes through) drops the ones open in another session, and `send` / `open` / `close` refuse to
  cross on the server (`crossSpace`, using `from` / `near`). Closed conversations belong to no session (`--all` lists them);
  reopening one puts it next to the caller, in the caller's session. This is not a security boundary: an agent has the token
  and can call the API itself. herdr's isn't one either: it's a separate socket.
- **A conversation over the Work page** (`showSession` in the Work site's gerdr.ts, `WorkPeek` in WorkView.tsx,
  `store.workPeek`). A page shows a session (a worker it started) in a drawer over itself: the real ChatView with its
  own pane id, so the draft is separate and the composer takes images / files like anywhere else. Not `openChat`
  (that makes it the project's Work agent and redirects reportTo "work") nor `openSession` (leaves Work for Code).
  Why a drawer and not the page copying the reply: a copy showed only the last reply, as plain text, and the user
  decides by reading back. The page puts a line and buttons above the chat (`label`, `actions`, heard back through
  `onSessionPanel`; `items` are one line each for what waits on the user, with a jump icon: on a phone a run-on label
  next to four buttons showed nothing readable): Gerdr gives them no meaning, so a board decides "accept / merge now / go do t16" without Gerdr
  knowing what a task is. It closes on Esc or a click outside, and an Esc pressed inside the page comes as
  `gerdr:escape` from its bridge. Kept for pages written against the bridge; a page now draws such a drawer itself with
  `SessionChat` (lb's board does), so what it shows is the page's code, not Gerdr's.
  Esc used by the panel first (stopping a turn, the @ menu, a dialog) is left alone (`defaultPrevented`).
- **Cards for tool results** (`ToolCard.tsx`, `ChatHost.renderTool`, Rows `ownTool`). A tool result carrying
  `{ gerdrCard: { title, body, tone } }` is drawn as a card. Why: a Work tool putting a step on the user's board
  showed as one folded "called a tool" row, so the user in that chat never saw what was asked. Tools the host draws
  itself stay out of "ran N commands" groups (package-level and general: whatever `renderTool` takes over is meant
  to be seen). A card can be answered in place (`choose`: it runs the Work function the page would, `api.workRun`
  with the card's project), because sending the user elsewhere to answer what's in front of them was the complaint;
  `ref` lets the drawer's `jump` buttons scroll there (ChatView `focus`, a general "scroll to the part the host
  picks" in the package). The chat never waits on such a card: the agent's turn ended when it asked. A card with
  `type` is drawn by the component a UI registered for it (`lib/cards.ts`, `registerCard` in a Work's
  `src/cards.tsx`, loaded at start by `watchMountCards` so a worker's tab in Code draws it too), inside an error
  boundary that falls back to the built-in card from the same title / body / choose. Types are registered per panel
  (2026-11): every project's panels load their cards into the one page, and the same panel installed in two projects
  registered "task-step" twice, the last one winning, so a card asked the other project's board about its task
  ("已撤回" for a step still open). `work.stampCard` sets `gerdrCard.panel` on every tool result (Gerdr's word, not the
  panel's); `mounts.ts` evaluates the cards files one at a time inside `loadingPanel`, so a registration is filed under
  the panel being loaded; `useCardType(type, panel)` takes only that panel's (or a global one, registered outside any
  cards file). Unstamped older cards take the latest registration, as before.
- **Work tools** (`work/tools.go`, `cmd/gerdr/workmcp.go`, `hub.Options.MCP`). A Work's local functions declared in
  `export const tools` are served to the same sessions that get its skills, over MCP: `gerdr panel mcp --project P
  --session S` is a stdio server the hub hands the adapter as a client MCP server on new / resume / load (claude
  allows client MCP tools by name, `--allowedTools mcp__panel`). Its tools/list marks every tool `_meta["anthropic/alwaysLoad"]`, so Claude
  Code puts their schemas in the prompt instead of behind its tool search (deferred, workers called ask_human with
  guessed fields). Each call goes to `/api/work/tools/{name}` and runs the
  function with `ctx.caller.session` = S. Tools, not text an agent ends its reply with: it can act mid-turn, undo
  what it did, and gets an answer; the board's old ```gerdr-task``` block could only add, once per turn, and was
  parsed out of prose. A failing function is the tool's `isError` result, not a JSON-RPC error, so the agent reads why.
- **A Work project's skills** (`skills/` in its Work directory; `Record.SkillDirs`, `hub.Options.SkillDirs`,
  `acpx.SkillRoots`). The user's way of working is a skill, not files the code hands to agents at chosen moments:
  which part matters is the agent's call, as with any skill, and the code staying out of it is what keeps a Work
  site usable by someone else. The Work agent gets them by its cwd (hub.Options.SkillDirs, computed on every new /
  resume, so an older Work conversation picks them up when reattached); sessions from `ctx.sessions.start` carry them
  in `Record.SkillDirs`. Both reach the adapter as `_meta` `skillRoots`: claude links each `<root>/<name>` into the
  session's `--add-dir` shell, codex adds the roots to `skills/extraRoots/set` right before the thread attaches. They
  are given whatever the skill source or a role's skill list says (like the built-in ones): the session was started
  to work by them. native gets them too (`skillsFor`), first, like the others.
- **A panel's `user/` folder** (`work/user.go`). A panel is shared through git; one person's use of it isn't: their
  data, the triggers they turned on (a Slack id in an allow list), their edits of its skills (their repository list).
  One folder holds all of it and ignores itself (`user/.gitignore` = `*`, written on install), decided with the user
  (2026-11) instead of an ignore rule per kind of file, which every new kind would have needed again. Triggers and
  schedules are read from `x/` and `user/x/` by id, user's winning; skills by relative path the same way, handed to
  sessions as `user/.skills`, a tree of symlinks rebuilt on every new / resume (links, so an edit is live; fixed in
  place, so a session reading it meanwhile isn't disturbed), or plain `skills/` while the person changed nothing.
  Not done: telling someone that the default of a skill file they replaced has changed since (dsh-superagent marks
  it "Default updated" and offers both).
- **Schedules** (`work/schedule.go`, run from main for every Work directory). The same format as a hosted function platform's on purpose
  (`schedules/<id>.json`: fn or prompt, every or at) so a schedule reads the same on both. State (last run, paused)
  lives in `<GERDR_DIR>/state/work-schedules/`, not the Work directory: it's this machine's, and a synced or shared Work
  directory must not carry another machine's "already ran". `next` catches a miss up once (every: last + interval;
  at: only today's latest missed time), never once per miss, so waking a laptop after a weekend doesn't fire 500 runs.
  A broken file stops the whole project's schedules, logged once: half a set of watchers silently running is worse.
- **Streams** (`work/stream.go`, 2026-11-06). A panel's functions run and end, so a panel could only poll; a service
  that pushes "changed" (the team server's WebSocket) needs a process that stays up, and that is the backend, the same
  reason Code's own view is live. `streams/<id>.json` names two functions: `connect` returns `{url, headers}` (or null:
  not now, asked again in 30 s), called before every dial so a new token is used; `on` runs for what comes, one run
  at a time, a burst collapsing into one more run with the latest (so `on` is a catch-up, not a per-message handler).
  Redialled with backoff to a minute; silence past 2 min (no message, no ping) counts as dead. Nothing is queued while
  down: the panel keeps a schedule as the backstop. Gerdr knows nothing of what flows over it, so no add-on and no
  team code here. `gerdr panel streams` shows state, error, messages, runs.
- **Coordinating without blocking: reports and tags** (`hub/meta.go`, `server/report.go`). The use is the dispatcher in
  Work: it hands tasks to several workers and keeps talking with the user, instead of sitting on `--wait` (one turn per
  worker, half-duplex) or polling. A session's `Record.ReportTo` names a session that gets a message each time this one
  stops: idle after running / waiting (done), waiting for a person, error. Status changes, not turn ends, because
  "waiting" is the one the coordinator most needs to pass on. The reporter subscribes to the hub (started in main, not
  lazily like the App watcher, since nobody asks for it) and seeds itself from `List` without reporting: a change missed
  while the subscription was cut can't be dated, and reporting every session's current state would wake every
  coordinator. Delivery waits while the target is running, starting or **waiting** (a message to a session with a pending
  question is taken as its answer, see `SendFrom`) and goes out 2 s after the target is free, one message for all that
  piled up, each worker once with its latest state. So a burst of workers finishing costs the coordinator one turn.
  A turn a person drove is not reported (`Summary.ByPerson`: the last message had a client id and no `from`, i.e.
  typed in the UI or `gerdr session send` from a terminal; ctx.sessions.send has neither, agents fill `from`): the
  person read the answer in the worker's chat, and the coordinator only echoed it back (a whole extra turn). The
  queue is memory only (a restart drops undelivered reports; the coordinator can still `session list`). `ReportTo`
  refuses loops (A→B→A would wake each other forever); chains are fine. `Tags` are plain key → value labels Gerdr gives no
  meaning to (`list --tag`, `ctx.sessions.list({ tags })`), the way a coordinator finds "the session for this MR" again.
  Both are persisted in the index; `/clear`'s split-off old context doesn't inherit them (they name the task, which
  carries on in the tab). `waitingSince` / `turn.startedAt` in the summary let a watchdog tell stuck from busy.
  `session new --workspace` places the tab on the server (`placeSession`, by id / number / label within the caller's
  project) instead of broadcasting `open`, so it works with no window open; without `--agent` it uses `defaultAgent`,
  like the UI and `ctx.sessions.start` (it used to be hard-wired to claude).
  A panel's conversation (tagged `panel`: a board's worker) gets a 400 from `session new` (`panelCaller`), except
  `--host` with `--report-to` itself: a helper on another computer, which a panel's `ctx.sessions.start` can't reach.
  That one gets the panel's tag and isn't placed in Code; the caller follows it, the panel shows it as the caller's wait. The panel looks after the agents it runs (their brief, model, reporting, where they show); one
  started past it had none of that: a worker that handed its work on with `session new` left a conversation on no
  board, closed with the old task. Such conversations start agents through the panel's own functions
  (`ctx.sessions.start`, which still records them as `parent`). Before, `session new` from one was quietly adopted
  into the panel (`adoptPanel`: its tag, not placed in Code). `gerdr panel run` from one runs on its panel, not the
  project of its directory (`callerPanel`): a worker sits in a repository, which belongs to the default project.
  Which panel a session is (its skills and `panel mcp` tools, `workOf` in cmd/gerdr/main.go) follows its `panel` tag
  first, then its cwd / skill dirs: one put on a board after it was started (no panel skill dir) gets them too. The MCP
  server's `instructions` carry the panel's text for that conversation (`export function instructions` next to
  `tools`, `Runner.Instructions`): the system prompt keeps it past `/clear`, which drops the brief in the first message.
- **One window per session (App).** "Open in new window" (session bar context menu) and ⌘N open another BrowserWindow on
  `/?space=<id>` (desktop/main.js `pageURL`, through `/auth?next=`). Every window is a full client with its own view, like a
  second browser tab. The page keeps `?space=` current (App.tsx) so a reload stays put; it must not touch it before the layout
  has loaded (the first render uses the default layout and used to overwrite the parameter), and sync.ts reads it at module
  load for the same reason. Each page reports its session to the shell (`space` message): a notification click goes to the
  window showing that session. Every page also sends its own notifications, so the shell drops repeats for 5 s. Menu commands
  go to the focused window. On mac only the last window hides on close; extra windows really close. No ⌘` for switching
  sessions: macOS cycles an app's windows with it.

## 内置 skill、skill / MCP 的来源（internal/ext）

- 来源三选一（skill、MCP 各自选）：只用 agent 自己的（默认）/ 两者都用 / 只用 Gerdr 的。Gerdr 自己那份：skill 在
  `~/.gerdr/skills/<名>/SKILL.md`，MCP 在 `~/.gerdr/ext.json`。
- claude：skill 走 `--add-dir`（目录下的 `.claude/skills` 会被加载，名字不带前缀）。每次起进程建一个壳目录，只链进这次要给的 skill；
  只用 Gerdr 的时候 agent 自己的 skill 用 `skillOverrides: off` 关，**插件里的 skill 按名字关不掉**，只能整个插件 `enabledPlugins: false`。
  MCP 走 `--mcp-config <json>`，只用 Gerdr 的加 `--strict-mcp-config`。参数只能启动时给，所以设置一变（指纹）下一轮前换进程。
  claude 自己配的 MCP（~/.claude.json、.mcp.json）也只在启动时读一次，`claude mcp add` 之后进程里的 /clear 不会重读：
  它的指纹另记，变了只在 /clear 时换进程（`--resume` 再清空）—— 中途换的话工具列表变了，提示缓存全废，长对话下一轮整段重新计费。
- codex：`thread/start` / `thread/resume` 的 `config` 是**合并**进用户配置的，给 `mcp_servers = {}` 删不掉任何东西，只能逐个
  `mcp_servers.<名>.enabled = false`；skill 用 `skills.config = [{path, enabled:false}]` 按会话关（会整个覆盖用户的那张表，所以用户自己关掉的要照抄）；
  Gerdr 的目录用 `skills/extraRoots/set`（整个 app-server 的设置）。**对一个已经加载着的 thread 再 resume，新 config 不生效**，
  要先 `thread/unsubscribe` 让它卸载再 resume（实测）。
- Scope: Gerdr only manages MCP servers from local config files (its own `ext.json`, `~/.claude.json`, `.mcp.json`,
  `~/.codex/config.toml` `[mcp_servers.*]`). Account-side connectors (claude.ai connectors, the apps connected to the
  ChatGPT account, which Codex exposes through its built-in apps channel) and MCP bundled in Codex `[plugins.*]` are
  neither listed nor toggled: they are managed in the account settings, Codex gives no way to list the account apps, and
  their state changes with the account. That's why an agent asked "what MCP do you have" names more than Settings → MCP.
  One asymmetry with "only Gerdr's": for Claude, `--strict-mcp-config` drops the claude.ai connectors too (tested: 22
  `claude.ai *` servers in the init event without it, none with it); for Codex they stay, since only the
  `mcp_servers.<name>` entries Gerdr read from config.toml get `enabled = false`. Accepted for now: "only Gerdr's" asks
  for a clean set anyway. Keeping the connectors would mean dropping strict and denying the local servers by name
  (`permissions.deny: ["mcp__<name>"]`), which still starts their processes.
- Built-in skills (`internal/ext/builtin/`: gerdr, gerdr-browser, gerdr-setup, gerdr-events, gerdr-panel, gerdr-ui) are given whatever
  the source, and each can be switched off in Settings. One topic per skill, description ≤ 1024 characters
  (`TestBuiltinSkillDescriptionLength`): agents show only the start of a description (the native agent and Claude
  Code cut near 1536), and the old single gerdr skill (2809) hid its browser part that way, so agents never opened it
  for a web page. It was split on 2026-11-20; a "gerdr" in a list of names written before (switched off, a role's
  skills, a project's switched-off) still means all its parts (`withSplit` in ext.go).
- Agents change all of this from the CLI: `gerdr skill` / `gerdr mcp` (cmd/gerdr/extcmd.go) write ext.json and the
  skills folder directly, like `gerdr config`, so they work with gerdr stopped. `ext.Manager.Watch` polls a signature of
  both and broadcasts `ext`, which makes open Settings pages refetch (store `extVersion`). The CLI lists built-in skills
  with `InstalledBuiltin`, never `Builtin`: installing deletes and rewrites builtin-skills under running claude processes.
  `gerdr agent create` (agentcmd.go) does a role, its new pool entries and its defaults in one go, all checked before
  anything is written and undone if a later write fails; the pool stays shared (reuse, OAuth keyed by server name,
  secrets in one file) rather than inlined per role.

## MCP OAuth (internal/mcpauth + server/mcpauthapi.go)

- Status = probe: an `initialize` POST per remote server. Claude Code's token is tried first (macOS keychain
  `Claude Code-credentials` → `mcpOAuth`, matched by server URL; elsewhere `~/.claude/.credentials.json`), then Gerdr's own
  (`<GERDR_DIR>/mcp-auth/<name>.json`). So a server already authorized in Claude Code is "signed in" here too, and when that
  token dies the row flips to "needs auth" and Gerdr can sign in by itself. We never refresh Claude Code's token: a refresh
  can rotate the refresh token and log Claude Code out.
- A 401 doesn't land in the native MCP pool's one-minute failure cache, so a fresh login is used on the next call.
- The callback is `/mcp-oauth/callback`, outside `/api`: the authorization server redirects there cross-site, and the
  SameSite=Strict login cookie isn't sent. The single-use, in-memory `state` is the credential.
- Only gerdr-side MCP clients use these tokens (Native engine, Work functions). Claude Code / Codex sessions still sign in
  their own way.

- Reconnecting one server (Settings → MCP, `POST /api/mcp/{name}/reconnect`): `native.ReconnectMCP` drops its connections in
  every pool of this process (each native agent's and Work's, registered at creation), forgets recent failures, connects once
  to report the tool count or the error; then `_gerdr/mcp_reconnect` asks every live Claude Code process to reconnect it too
  (stream-json control request `mcp_reconnect` with `serverName`, found in the CLI; a process without that server errors and is
  skipped). Codex has no equivalent, so its sessions aren't touched.
- Settings → MCP is one list: a row per server however many configs list it (same name + address), tagged Gerdr / Claude /
  Codex; status = last reconnect, else the sign-in check; edit / disable / delete / add-to-Gerdr / sign out live in its menu.

## Work view (internal/work + server/workapi.go + ui WorkView.tsx)

- **Project** = a layout space (herdr's "session", renamed in the UI): its Code workspaces plus its own Work. **Its id is its
  name** (`layout.ts` projectNameError; no `/ \ .`, not a Gerdr route name, unique ignoring case since macOS / Windows paths
  are), and there's no renaming: the address `/<name>` and the Work directory are named after it, so closing a project and
  creating one with the same name later gets its Work back. Older random ids (`s236q0e1`) are renamed to the name on load
  (`nameSpaceIds`, in `withView`). A project's Code comes back too: every layout.json save also writes each open project's
  workspaces to `<GERDR_DIR>/projects/<name>/layout.json` (`config.Store.OnSet` → `work.Runner.SaveLayouts`; closed projects
  keep their last copy), and creating a project reads it back (`GET /api/projects/{name}/layout`, `addSpace`). The global
  layout.json stays the live state of the open projects (windows, devices and `gerdr workspace` work on it). Each project has a
  Work directory — default project `<GERDR_DIR>/work` (where it lived before projects), others `<GERDR_DIR>/projects/<id>/work`
  (`work.Runner.Dir`), installed on first use. The Work agent's current conversation and default agent are per project
  (`config.workSessions` / `workAgents`).
- Which project a `gerdr` command acts in (`server.ResolveSpace`, used by the CLI's `session list` and the layout API alike)
  is looked up from where the caller is, never fixed in an env var at start-up, because workspaces move between projects:
  `--project`, else the pane showing the agent's session, else the Work directory the session runs in (the Work agent is in
  no pane), else the pane showing the terminal (`GERDR_TERM`, the terminal's id, set in every Gerdr shell), else unscoped
  (outside Gerdr). `crossSpace` places a Work agent in its project the same way, so it can't reach other projects either, and
  sessions it starts open in its project's workspace (`openSessionNear`). Work conversations get no title at creation: a given
  title counts as the user's and would turn off automatic naming.
- Code / Work is Gerdr's own switch, on the rail with the project switcher (see "The rail" below) so switching modes
  doesn't move it; `store.mode` per device. Everything between the rail and the Work chat is the user's: `<work dir>/ui`
  is a React site with no build step. Menu, pages and styling are plain code in that site, not configuration.
- **Mounted, not framed** (`uisite/mounts.go`, `server.mountWork`, WorkView `MountRoot`, `lib/mounts.ts`). Each
  project's Work UI is compiled into Gerdr's own page: its files are graph paths `@m/<project>/…` of the host Renderer,
  served and hot-reloaded like the host's, and WorkView renders its entry (`createApp({ path, onNavigate })`, a memory
  router: the address bar is Gerdr's) as a second React root in a `data-gerdr-mount` element. Why not the frame it used
  to be: a frame is another document with its own React, so a page could never use Gerdr's chat, and every chat need
  became a postMessage and Gerdr code for one board (the WorkPeek drawer grew label / actions / items / jump that way).
  In one document there is one import map (the host's package.json wins a version conflict, so there is one React), and
  `import … from "@gerdr/core"` resolves to the host's `src/core/` — the same module instances, one connection, one
  store. What the frame gave is kept by hand: a mount's compile errors, missing packages and render errors stay in its
  area (`mountInfo.Error`, its own route error counter, `MountError` with "have the Work agent fix it"), never the
  full-page overlay; its `index.css` goes into the one Tailwind stylesheet with its plain rules inside
  `@scope ([data-gerdr-mount="<project>"])` (`:root` / `body` become the scope root, `.dark` "the scope root in dark
  mode"), Tailwind's own at-rules staying global; an edit hot-replaces components through the one React Refresh, and
  when it can't, only that mount re-renders (`update.Remount`, the `gerdr:ui` event). Every project with a Work is
  mounted at start (`MountWorks`); a mount's modules load only when it's shown. Its project is compiled in as
  `__GERDR_PROJECT__` (and the old bridge's `location.pathname` lookup is rewritten to it: edited copies aren't
  upgraded). The frame-era bridge (`lib/gerdr.ts` postMessage) still works: the page's `window.parent` is now Gerdr's
  window, both sides post and listen there, and only the mount on screen is listened to. `/work/<project>/<file>` serves
  only its `public/` files now. `gerdr panel status` reads the mount's errors.
- **Every conversation has an owner** (`lib/panelRoute.ts`, `server.PanelTag`). One a panel started
  (`ctx.sessions.start`) is tagged `panel=<its Work key>`; bringing it up from anywhere (`focusSession`: a notification,
  the inbox, the running list, the palette) switches to that panel and hands it over (`core.onShowSession`: a board
  opens the task's drawer), or after a few seconds without a handler shows gerdr's drawer over the panel. Only the
  conversations nobody owns open in Code, in the workspace for their directory (`addTabForSession`), not the one on
  screen. Why: panels are peers and don't know Code exists (core has no `openInCode`); a board's worker used to land in
  a tab of whatever Code workspace was showing. This is the step toward Code being a panel itself (built in): the
  owner of the conversations no panel started.
- `@gerdr/core` (`ui/src/core/index.ts`, types for Work agents in `builtin/base/ui/src/gerdr-core.d.ts`; change both):
  `SessionChat` (a whole conversation for the page to place: its own TooltipProvider / TabActive since a mounted root
  is outside Gerdr's tree; streamed while shown through `store.mountWatch`), `useSession`, `openInCode`, `askSecret`
  (`lib/workSecrets.ts`, Gerdr's dialog), `registerCard` / `DefaultCard`, `toast`, `useDark`. Small on purpose: every
  Work UI written against it breaks when it changes. A page that draws its own chats says `"chat": false` in its
  `ui.json` and gets the whole width (WorkView drops the Work agent column).
- **Panels**: a project has its own Work and any number of panels more, each a whole Work of its own (pages,
  functions, data, schedules, skills, its agent's conversation) in `<project dir>/panels/<name>` (the default
  project's in `<GERDR_DIR>/panels`). Everything about a Work goes by its key: the project's id, or
  `<project>/<panel>` (`work.SplitKey`, `Runner.Dir` / `WorkKey`); what's about the layout (Code's workspaces, which
  project a Work agent is in) by the project part only (`spaceOr`, `WorkProject`, the UI's `spaceOfKey`). A
  panel's mount name has "~" for the "/" (one path segment). The rail shows Code, then one button per panel of the
  project (`PanelButtons`, `store.workPanels` per device: which one Work mode shows), then a + that adds one
  (`WorkSourceDialog`): `git clone` of a published one (`o/r`, a GitHub URL, `file://`), or the built-in blank one.
  Adding never replaces: the first version replaced the project's Work and moved the old one to the trash, and the
  user's own page was gone from view. A panel's face is `icon` / `color` in its `ui.json`, the same kinds as an
  agent's icon (`IconPicker` / `StoredIcon`, shared with Settings → Agent → Roles: a glyph, a line icon, an add-on's sprite,
  a palette colour), set from its right-click "change icon" (`/api/work/panels/icon` writes the site's own file, so it
  travels with the panel); a value it doesn't know, or a sprite whose add-on isn't loaded, draws the default. The agent column folds away per Work
  (`gerdr.workChatHidden`) to a strip with the way back and the agent's status; the chat stays mounted. Settings → Panels (`PanelSettings`, `GET /api/work/panels`) has them all per project: add,
  icon, update, remove; `gerdr panel …` does the same for agents (cmd/gerdr panelCmd, documented in the built-in gerdr
  skill). A panel that isn't there is never made on demand (only a project's own is): a request still on its way from
  the page that showed a removed panel brought it back blank. A project's own Work can be removed too: it goes to the trash and a `<dir>.removed` mark keeps
  `Ensure` from making it again until it's restored (blank). A panel's right-click updates it (`git pull --rebase --autostash`: the user's own changes, their workflow
  skill above all, stay on top of what the published panel brings; a conflict is aborted and reported) or removes it (to
  `trash/panels/`, with an undo in the toast like deleting a project: `UnremovePanel` puts it back as it was). esbuild writes UTF-8 (`Charset`): a panel named 任务看板 has it in its module paths, and escaped
  `\uXXXX` placeholders never matched in `link`.
- **Renaming a panel's directory** (`gerdr panel rename <panel> <name> --dir`, `POST /api/work/panels/rename-dir`)
  changes its key, which is written down all over: session tags / cwd / skill dirs / system prompt file, inbox,
  badges, `workSessions`, the layout, artifacts owners, schedules' state, run logs, `.order.json`, and per device the
  page's localStorage. `work/rename.go` moves the directory and what the Runner keeps; `server/panelrename.go` the
  rest (`hub.MoveDir`, `artifacts.RenamePanel`), then a `panel_renamed` message makes each page move its own
  (`lib/panelRename.ts`; a device that was away does it on load from `GET /api/work/panels/renamed`, before the inbox's
  first fetch, or every item would come back as new). Agents already running for the panel are not restarted, so the
  old name keeps working: `<panels>/.renamed.json` maps it to the new one and `Runner.Canon` applies it wherever a key
  comes in (`Dir`, `WorkKey`, the Runner's entry points: a still-running `gerdr panel mcp --project <old key>` mustn't
  bring the old key back with state of its own), and `<panels>/<old>` stays a symlink for old absolute paths (`Panels`
  skips symlinks, so it isn't a second panel). Old chat cards keep the old key they were stamped with; `canonPanel`
  in lib/cards.ts finds their panel. Refused while one of the panel's functions or schedules runs.
- Page logic lives in local functions `<GERDR_DIR>/work/local/*.ts` (esbuild → moejs, `ctx.mcp(server, tool, args)`; a new runtime per run, its builtins frozen and shared — `internal/work/fn.go`), called by
  name (`gerdr panel run file.export`). Bundled files (`internal/work/builtin/base` for every project: site skeleton, blank
  home page, CLAUDE.md — the same for the default project; it used to get an OKR page on top) are upgraded unless edited,
  and removed when no longer shipped unless edited.
- The right-hand agent is an ordinary session in the project's Work directory (its CLAUDE.md / AGENTS.md teach it the site),
  not in the layout; `watchedSessions` adds it while in Work mode. `gerdr panel run|status` find the project from the cwd.
  `ctx.sessions.start({ reportTo: "work" })` resolves "work" to that conversation (`config.workSessions`), so a function
  can hand a task out and have the result come back to the Work agent.
- **Screen context** (`ui/src/core/screen.ts`): what the user is looking at goes in front of what they send to the
  conversation beside it, so "this one" / "the file I have open" reaches the agent with no path pasted (the content
  panel's user asked whether the AI knew which content was open; it knew the content, not the file or the selection).
  **The rule**: the page on the same screen as the conversation (its split; a tab behind never counts), the last one
  activated when there are several (a conversation's pane is no candidate: typing there activates it), with the file
  open in that same page. Page and file are recorded per place (pane or block) and picked together: the file used to be
  one per panel, and a folder left open in a tab behind went along as if it were the front page's. A block in the
  list's box doesn't count. Another panel's page counts when it is in the conversation's split.
  Only for a panel whose ui.json says `"screen": true` (`optedIn`): it started as every panel's, and a board offered
  to send the card text the user had selected, which nobody there means by "this". Two sources per panel: the page's
  `useScreenContext({ title, text })` and the file open in a `Folder` (ArtifactsFolder) inside that panel
  (`PanelKeyContext`). The selected text was a third and is gone: a drag is usually a copy (with copy-on-select it is
  copied and its highlight cleared at once), selections inside a chat the page embeds are the agent's own words, and
  keeping a selection past the composer's focus meant a chip offering to send text the user had already taken away.
  Pointing at a passage needs its own explicit gesture (e.g. an "ask about this" button on a selection). chatHost's `send` adds
  a `<gerdr-screen summary="…">` block (English for the agent) to a conversation that is the panel's (tags.panel, or its
  agent column's `workSessions`) or in the page's split, while that page is in sight, only when the block differs from the last one that
  conversation got: the same context on every message is noise and tokens. The chat draws the block as a small line on
  that message's bubble (transcript.ts `SCREEN`, `GMeta.screen`), and the composer's `ScreenChip` says beforehand what goes
  along, × to leave it out; sending nothing out of sight is the point. Not added to what gerdr sends for the user
  (`<gerdr-…>` texts). Delivered on send only: an agent mid-turn doesn't see the user switch files (a pull, e.g. a CLI
  reading the current context, is the planned next step).
- Secrets from a page: `secret(name)` in the bridge posts `gerdr:secret`; Gerdr (WorkView `SecretDialog`) asks in its
  own dialog and saves through `/api/work/secrets`. The value never passes through the page: its code is written by an
  agent, and a value in page state is one log line away from a transcript.
  New conversations use an engine or a role from Settings → Agent → Roles (prompt, skills, MCP, default model).

## 角色和新会话默认（设置 → Agent → 角色）

- **角色** = config.json `agents` 里一条带 base（claude / codex / native）的定义：追加的系统提示（`prompt`）、只给哪些 skill / MCP
  （`skills` / `mcp`，按名字；**不写 = 照全局，空数组 = 一个不给**，所以 hub.AgentDef 的这两项不能加 omitempty）、换账号用的 bin / args / env。
  每个角色是一个单独的适配器实例（和「另一个账号」的变体一样），定义一改 SetAgents 就收掉它的连接。
- 限定靠 `ext.Manager.Scoped`：设置、目录、锁和全局的是同一份（`core`；内置 skill 各装各的会在别的 claude 读着时把目录删了重写），
  只在三家各自取 skill / MCP 的地方再筛一遍。
  A role that lists names gets exactly those, **whatever the global source** (`GerdrSkillsOn` / `OwnSkillsOn` /
  `GerdrMCPOn` / `OwnMCPOn`): gerdr's pool with source "agent", the engine's own with source "gerdr". It used to pick
  only from what the source already handed over, so a role naming a gerdr skill under the default source silently got
  nothing, and giving one role a skill meant switching the source for every session. Switched-off entries are still
  never given: off is the global kill switch. The source now only decides for roles without a list. The UI's picker
  (`candidates()` in AgentSettings.tsx) offers every switched-on entry and marks which ones "全部" gives.
  - A repository's own skills (Claude's `.claude/skills` in the working directory or above, origin `claude-project`;
    Codex's `repo` scope) are given whatever the list says (`AllowRepoSkill`): the picker lists no repository, so a
    role with a list used to lose all of them with no way to tick one back. Only a project switching the name off
    drops one.
  - claude：skill 壳目录只链挑中的；claude 自己的 skill 没挑的走 `skillOverrides: off`；插件的 skill 关不了单个，**一个都没挑的插件整个关**
    （它的 MCP / hook 一起没）。MCP 按名字关不掉：把挑中的（Gerdr 的 + ~/.claude.json / .mcp.json 里的）全写进 `--mcp-config` 再 `--strict-mcp-config`，
    代价是插件的 MCP 和 claude.ai 的 connector 也没了。提示词和 MediaHint 拼成**一个** `--append-system-prompt`（给两个后一个盖前一个）。
  - codex：没挑的 `mcp_servers.<名>.enabled = false`、`skills.config` 里关；system 范围的 skill 界面列不出来，不动。提示词接在 `developerInstructions` 后面。
  - native：`skillsFor` / `resolveMCP` 里筛；提示词接在系统提示词最后。基于 native 的角色和原版共用会话目录和记忆。
    还能只用某几家模型服务商（`providers`，`native.Config.Only`）：两个 agent 都用 native 引擎、各走一家。界面上叫「引擎」
    （Claude Code / Codex / Native，Native 的服务商在 config.json 的 llm）和「agent」（引擎 + 提示词 / skill / MCP / 默认值 / 服务商），用户定的说法。
- **What a project switches off** (config.json `projects.<id>.disabledSkills` / `disabledMcp`, the project menu's
  Skills & MCP, `ProjectExtDialog.tsx`): names taken out of every session in the project, whatever its agent.
  Projects that work differently were first handled with a role each, but roles are global: every project offered
  both, and picking the wrong one was easy. A list of what to drop, not what to give (decided with the user,
  2026-11): a whitelist like a role's also dropped what nobody could tick, the skills inside the repository being
  worked on (the picker can't list them: a project isn't one directory) and anything installed later.
  How each engine drops a name (`ext.Manager.ForProject`, `OffSkills` / `OffMCP`, `AllowSkill` / `AllowMCP` say no):
  - claude: skills `skillOverrides: off`; a plugin's skill can't go alone, the plugin goes off once all its skills are
    named. MCP `deniedMcpServers: [{serverName}]` in `--settings`: by name, the claude.ai connectors too, without
    `--strict-mcp-config`, so nothing else is lost (tested, claude 2.1.318). Gerdr's pool / built-ins: not linked.
  - codex: `mcp_servers.<name>.enabled = false` for its own servers that exist; skills in `skills.config`.
  - native: `skillsFor` / `resolveMCP`.
  Unlike a role this is per session, not per adapter instance, so it travels in `_meta` `project`
  (`hub.extMeta` on every new / resume / load; `agentwire.ProjectKey`), and the adapters' `Ext` methods take the
  session's `_meta`. The list is looked up live from config.json (`ext.SetProjectOff`), and it's part of
  `Fingerprint(meta)`, so a change restarts claude's process / re-attaches codex's thread before the next turn,
  the same path a settings change takes. Which project: the pane showing the session (`server.SessionSpaces`), else
  `Record.Project` (set at create: the UI passes its pane's space, `gerdr session new` the caller's, a panel its own:
  the session isn't in any pane yet when the agent starts), else its panel's, else default (`cmd/gerdr`
  `sessionProject`). The project in `_meta` is fixed once the session attaches: moving a tab to another project
  takes effect when the session is next resumed.
  - codex: `skills/extraRoots/set` is app-server-wide, and now threads of different projects want different roots, so
    `Agent.attachMu` holds from `threadConfig` to `thread/start|resume` (it was already racy with panel skill roots).
- **A project's own skills and memory** (`<GERDR_DIR>/projects/<id>/skills` and `/memory`, `internal/ext/project.go`,
  `agentwire/project.go`; the project menu's dialog, tabs Skills / Memory, `ProjectSkills.tsx`, `MemorySettings`
  with `project`). Decided with the user (2026-11): on this computer, not in a repository; per Gerdr project, because
  a project spans several repositories and that layer was missing (repositories have .claude/skills and CLAUDE.md,
  the agents' memories are per directory). Kept in the project's directory so they go to the trash with it.
  - Skills ride the panel-skill path: `cmd/gerdr` `sessionSkills` adds the project's folder to `hub.Options.SkillDirs`
    → `_meta skillRoots`. The session's own roots now go **first** everywhere (claude `ClaudeAddDir` links them before
    gerdr's pool, codex `extraRoots` lists them first, native `skillsFor` puts them first), so a project's or panel's
    skill wins over a same-named gerdr one. Native now gets skill roots too. `ext.RootsFingerprint` (the skill names
    in the roots) is part of claude / codex's session fingerprint: a skill added or removed restarts claude's process
    / re-attaches codex's thread before the next turn; an edit doesn't need to (links / files read live).
  - An edit is live on disk but not in what a running agent read days ago. So each message gets a
    `<gerdr-skills-changed>` block in front naming the session's skill files changed since the last one (hub
    `skillnote.go`); the chat draws it as a notice. A global setting, on by default (config.json `skillUpdates`,
    Settings → Skill), not something to turn on per session: nobody would (the user, 2026-11-18). One
    session can override it: `gerdr session set <s> --skill-updates on|off|default`. Not left to Claude Code's own "file changed" note: that only covers files still in its
    read cache, which compaction empties, and codex / native have none (2026-11-17, a panel task that ran for weeks).
  - Panels have the same ride-along for their own news: `ctx.sessions.note(id, key, text, { fold })` leaves a
    `<gerdr-note fold="…">` block that goes in front of the conversation's next message, whoever sends it (hub
    `note.go`, kept in the Record until it went; the key is scoped to the panel). The chat draws the fold as a notice
    line above the message. With `now: true`, the hub first tries an urgent steer on the attached host. A refusal,
    error or idle session leaves the note pending. Only adapters advertising `steering.activeOnly` take this path:
    Codex binds the steer to a turn ID and Gerdr Agent checks its active turn under the queue lock. Claude Code
    can read a message from stdin after its turn ends and start another turn, so its notes ride on the next message.
  - Memory is the same format as Claude Code's auto memory (one .md per fact, MEMORY.md index). The index goes into
    the system prompt through `AppendPrompt` (claude `--append-system-prompt`, codex developerInstructions, native
    every model call), with where it lives and what belongs there; entries are read on demand. Read when the agent
    starts: an index change doesn't restart a running session (a cold prompt cache for little). Native writes
    there without approval (`Options.MemoryFile`).
  - Settings → Memory lists every project's memory (agent `project`, `memstore.ListProjects`, names from the
    layout's `spaces`), even empty ones, so there's a place to start. `memstore.Allowed` takes only
    `projects/<id>/memory/**`: the project directory also holds panels and the layout.
  - Verified end to end (2026-11-09, dev instance): claude and codex sessions in the project named the project skill
    and quoted the memory index; native not run live (no LLM configured there).
- **新会话默认**：config.json `defaultModes[agent]` / `defaultConfig[agent][配置项 id]`（内置的和角色一样按 id；Gerdr Agent 的默认模型就是
  `llm.defaultModel`，不另存）。**在后端套**（`hub.Create`，`Options.Defaults` 每次现取）：界面和 `gerdr session new` 开出来的一样。
  三家在 session/new 里能接的配置项不一样（claude 接 model / effort，codex、native 只接 model），所以新建之后对着 agent 报回来的当前值
  补 `SetConfig`：先 model（换模型会重置思考强度）再别的，值不在可选项里的跳过（存的模型可能已经没了）。默认模式 agent 不认不报错
  （`checkMode` 只查调用方点名的）。Sessions from `gerdr session new` (NoPermissiveDefault) don't get a permissive ("full
  access") default mode: that command runs without approval, so a sandboxed agent must not borrow the user's default to
  open an unguarded session (same reason it refuses `--mode`). A panel's sessions (workHost) do get it: the user installed
  the panel and set that default, and workers coming up in ask mode was the bug (2026-11-27).
  So do the helpers a panel worker starts (`gerdr session new --report-to self`), up to the worker's own level
  (`hub.ModeLevel`, `CallerModeLevel`): `open.near` is only what the CLI says, so naming a panel worker gives a helper
  no more than that worker already has. Levels compare across engines because the same id differs: Claude Code's
  `auto` (a classifier approves all but dangerous steps) is full access in practice, Codex's `auto` is a workspace
  sandbox that asks to write outside it or use the network, so a Claude auto worker gets a full-access Codex helper
  and a Codex auto worker doesn't (2026-12-07).
- 编辑默认值的下拉框拿 optCache（上次这种 agent 报的模式 / 配置项，`Agents()` 的 `options`）画；没开过会话的角色用底子的。
  输入框下面每个下拉底部「设为新会话的默认」直接存当前值（`ui/src/lib/defaults.ts`）。

## 后台任务、子 agent、agent 自己开的一轮

- claude 在 stream-json 里报 `task_started / task_progress / task_updated / task_notification / background_tasks_changed`；
  停任务是 control `stop_task`，把前台的命令 / 子 agent 转后台是 `background_tasks {tool_use_id}`（= claude 里的 ctrl+b）。
- **后台任务跑完后 CLI 会自己开一轮**（running → idle，前面没有 user 消息）。没有 session/prompt 对应，适配器用
  session_info_update 的 `_meta.gerdr.autoTurn` 告诉 hub；它可能比上一轮 Prompt 的响应先到，hub 用 `autoNext` 接上，不然那一轮在界面上是「闲着」。
- **External ACP agents work on after their prompt answers and say nothing** (`agy acp`, measured 2026-11-23: end_turn
  right after starting background subagents, then minutes of tool calls / messages as they come back). ACP has no
  "auto turn" message, so for agents with a `command` the hub guesses one (`internal/hub/inferred.go`): a content
  update while idle opens an auto turn. An unfinished tool call also carries straight into an auto turn when the
  prompt returns, so session status and `/api/busy` stay busy until the agent has reported completion and gone quiet.
  Agy reports `invoke_subagent` complete when the child is launched. After that launch, the hub uses Agy's local
  read-only conversation index (when available via `sqlite3`) to keep the inferred turn open through quiet periods
  while the child still has work. An asynchronous Shell launch without a corresponding step output also counts
  as active: the index can briefly say idle during those commands. If local state is unavailable, use the ACP quiet
  timer. Agy accepts `session/cancel` for inferred turns. A message during an inferred turn starts a new prompt
  and carries forward any outstanding work.
  Session replay doesn't start one, and our adapters report their own turns.
- **Agy steers by a second session/prompt** (`agy acp` 1.5.24, measured 2026-12-04; `agenthost.PromptSteer`). It
  advertises no steering in initialize, so it is recognised by agentInfo.name. A prompt sent while one runs makes the
  running one answer end_turn at once without stopping anything (a running command goes on), and the new prompt carries
  the turn on; the model reads it after its current step (a reply being written is finished first). The hub sends a
  mid-turn message that way and counts prompts per turn (`promptGen`): only the latest prompt's answer ends the turn.
  There is no queue state and no withdraw: once sent, agy has it.
- **A background sub-agent keeps the turn open; a background Bash doesn't** (measured, 2.1.323). The CLI's own schema
  says idle "fires after heldBackResult flushes and the bg-agent do-while exits": while a background Agent runs, the
  CLI holds the result and stays running even after the model has finished talking, so Gerdr keeps spinning and later
  messages go in as steers. A background Bash goes idle at once and wakes an auto turn later. Left as is on purpose
  (it's claude's behaviour); ending the turn ourselves on `end_turn` + only background agents running would mean
  mapping the prompts sent meanwhile onto the CLI's still-open run and doing without the held-back `result`.
- **What woke an auto turn isn't in stream-json** (measured, 2.1.x). A Monitor wakes the agent on every new output line while
  it still runs, and the stream shows nothing but `session_state_changed running`: no task_notification, no user message.
  The CLI writes the `<task-notification>` (task id, the Monitor's `<event>` or the task's `<status>`) into the transcript as
  a user message with `origin.kind = task-notification`, a few ms around going running, so the adapter polls the transcript
  tail briefly (`wakeOf`) and sends it as `_meta.gerdr.autoTurnWake`; the hub keeps it on the turn_start (`wake`).
- **`--resume` 一个有没跑完的后台任务的会话**（进程被收掉 / 关了 pane / Gerdr 重启时任务还在跑）：CLI 一起来先报那个任务
  stopped、自己跑起来，这时我们那句的 turn 还没挂上；那句常被并进同一段 running 跑完才 idle，中间不再有 running。
  所以「这一轮开始了」还要认 `command_lifecycle started`（command_uuid = 那句的 uuid），只认 running 的话一直转（实测）。
- 子 agent：claude 的子 agent 工具调用带 `parent_tool_use_id`；它的话打上 `_meta.gerdr.subagent` 推出来（主对话不显示，只读面板显示）。
  前台子 agent 最后那句话只在 Agent 工具的结果里，而且被 CLI 包了一层「[Subagent hand-back] … The report follows:」+ agentId + usage，要剥掉（`subReport`）。
  codex 的子 agent 是另一个 thread：主 thread 上有 `subAgentActivity` item，子 thread 的通知照样推到同一条连接上，适配器把它挂到主会话下。
- **A codex sub-agent the main agent didn't `wait` for finishes silently** (0.166, measured): the main thread gets a
  `subAgentActivity completed` item and no turn, so an agent that ended its turn never hears back. Codex's
  `wake_on_agent_messages` (under development) makes it start a turn on the main thread then. The adapter turns it on
  per thread (`features.wake_on_agent_messages` in thread/start | resume config) only when `experimentalFeature/list`
  has it and `multi_agent` is on; `experimentalFeature/enablement/set` answers `{}` and ignores it, and a process-wide
  `-c` would also change threads that aren't ours. That turn has no session/prompt: the adapter keeps its id (so
  steering and cancel reach it) and reports it as `autoTurn`, woken by the sub-agent (`agents/codex/wake.go`). The
  agent is told in developerInstructions only then; the gerdr skill sends it to `--report-to self` otherwise.
- A sub-agent waiting on a long command polls: the model picks `yield_time_ms` 30000, so each 30 s is a model call
  re-reading its context (5 minutes measured ~280k input tokens, 94% cached). Asked to, it waits inside one code-mode
  cell with a JavaScript loop and `yield_time_ms` 300000; the wake hint and the skill say so.

## 从 herdr 导入（internal/herdrimport + server/importapi.go）

数据全来自 herdr 的命令行（workspace / tab / pane list，多 pane 的 tab 再问 pane layout），只读。
- 会话 id 是 pane list 里的 `agent_session`（`herdr integration install` 装的 hook 报的，kind 实测是 `id`）。没装 hook 的 agent pane 导不了，列出来说明原因。
- 分屏：pane layout 只给每个 pane 的矩形，按「一刀能把它们分成两边」递归切回二叉树。**rect 的字段是 width / height**，
  结构体不写 json tag 的话 x / y 靠大小写不敏感碰巧对上、宽高全是 0，比例全变 0（踩过）。
- tab 名去掉 tab 编号插件加的「1.」「 Ⅱ」，纯数字（herdr 的默认名）当没有名字。
- 会话还在 herdr 里开着：claude 能接（两边写同一份记录会分叉，界面上提醒先退出），codex 直接拒绝（`already has an active writer`）。
- 已经在 Gerdr 里的会话（按 agent 会话 id 认）复用，不导两份。布局是前端的，服务端只建会话、回「哪个位置放哪个会话」。

## 重试

- 发消息带 client 生成的 UUID，网络不好时前端拿同一个 id 重发，hub 认出来不会发两条。
- WebSocket 应用层心跳（浏览器读不到协议层的 ping/pong）：20 秒一问，45 秒没回音收掉重连；回到前台 / 网络恢复立刻问一次。
- 一轮因为网络 / 过载 / agent 进程死了失败：hub 等 5/15/30 秒发一句「继续」重来（不进对话记录，界面上是一行提示）。
  额度用完、参数错不重试。agent 自己在重试 API（claude 的 `api_retry`、codex 的 `willRetry`）也显示一行提示。
- **关 pane = 关 agent 那边**（`Hub.Shutdown`，界面上 pane / tab / 工作空间关掉、会话在布局里哪儿都不显示了才调）：
  claude 进程当场杀掉，不然要白挂到闲置超时（15 分钟、几百 MB）。Gerdr 的记录留着，⌘⇧T 放回来、下次发话 `--resume` 接上。
  杀进程让在跑的那一轮报「进程意外退出」—— 正好是上面会自动重试的那种，不拦的话 5 秒后发一句「继续」又把进程拉起来：
  `Session.shut` 标着「是我们关的」，这一轮记成取消、不重试，再接上时清掉。

## 前端
- 对话是**虚拟列表**（react-virtuoso，`chat/Rows.tsx`）。一行不是一条消息，是消息里的一块（一段文字 / 一个工具调用 / 一张卡片）：
  一轮回复常常就有几百个工具调用，按消息切的话最长那一轮照样整个渲染。行是 memo 的，只比里面的 part 对象 —— 流式时只有最后一行重渲染。
  滚出去会卸载，所以展开状态放在组件外（`lib/kept.ts`）。流式输出时最后一行在长高，followOutput 要等下一拍才跟、落后一两行一顿一顿的，
  所以 `totalListHeightChanged` 里在底部就当场推到底（实测最大落后从 93px 降到 32px）。
- 切走的 tab 不卸载（最近 `keepTabs` 个，visibility 藏，display:none 会丢滚动位置），它们的会话照常订阅，切回来不用整份重推。
  `Transcript.reset` 的 id 从头编：同一份日志重放出来的 id 一样，组件才不会全部重建。

- 快捷键按 `KeyboardEvent.code` 认，不按 `key`：中文输入法开着时 key 是 "Process"。进前缀时
  还会让输入框失焦（不然第二个键先进输入法组字，preventDefault 都拦不住），做完动作再还回来。
- 输入框里回车要挡输入法（`isComposing` / `keyCode 229`）：中文选词就是按回车。
- Add-ons run in the page: the backend bundles them with esbuild (the Go one, no node) into ESM, the page `import()`s
  them from a Blob URL, so the CSP allows `blob:` scripts. Every add-on hook is wrapped in try/catch; errors are kept
  under the add-on's name. Folders, manifest, stores: docs/dev/ADDONS.md.
- A session summary carries its slash commands as `commandsKey`, not the list (hub/commands.go cmdSets): a list is
  ~60 KB, every session of an agent shares one of a few, and summaries go out with the whole session list on load and
  on every streamed chunk. Inline, 181 sessions made /api/hello 8.7 MB (3.3 MB gzipped: the copies sit beyond gzip's
  32 KB window) and the phone App sat on "连接中…" for 5-10 s. The page fetches `/api/commands/<key>` (immutable)
  only for sessions on screen (ui/src/lib/commandSets.ts, used by components/chat/ChatView.tsx).
- WebSocket 推送攒 30ms 一帧（流式片段很碎）；`Msg.Events` 不能 `omitempty`——空日志的会话也要
  推一帧 reset，前端靠它知道「加载完了」（踩过：空会话永远显示「加载中」）。
- The composer is shared per session across devices (phone and computer see the same box): the tab sends
  `{t:"draft", id, draft:{text, sel, imgs, from}}` over /ws (throttled 120ms), the hub keeps it in memory (`hub/draft.go`)
  and pushes it to every tab watching that session, the writer included, plus once to a tab that starts watching
  (`init`). Whole-draft last writer wins, no merging. What keeps devices from drifting is the server's order: a tab
  ignores foreign drafts while one of its own is unsent or not echoed back yet (that one lands after them everywhere),
  so it never undoes a newer write of its own with an older one from elsewhere (`sync.ts` gotDraft).
  - `sel`: the caret / selection of whoever typed or moved it last, applied on the other devices (not to an unfocused
    box on a touch screen: the tap that focuses it places the caret, and moving an unfocused field's selection can pop
    the iOS keyboard). Putting a remote draft in moves the caret around (React resets it on the value change), so the
    composer doesn't push selection changes until it's done (`applying`); otherwise two devices echo carets forever.
  - `imgs`: references only, never bytes (the websocket read limit is 1 MiB). A pasted image is stored with
    `POST /api/blobs` (same content-addressed store as transcript images) and shared as its `/api/blobs/<sha256>`; an
    uploaded video as its path. A device that got an image this way has no base64 for it: send fetches the bytes then.
    Images still uploading stay out of the shared list and are kept at the end when a remote draft is applied.

### The rail (ui/src/components/Rail.tsx)

On wider screens gerdr's own controls live on a 48px strip down the left edge, the same in every mode: projects (one
chip each, a dot when another project needs you), Code / Work (one vertical capsule, icons only), the add-on panel, inbox, shortcuts, settings, and on
Android the LAN / relay route. Code mode's list sits to its right (its header only names the project and hides the
list; the rail's Code button, pressed again, brings it back). In Work mode the rest of the window is the Work page
and the chat; nothing of gerdr's is drawn over the page.

Why: gerdr used to share the left column with the Work site — its header (project switcher + mode switch) and its
settings row were laid over the site's menu, and the site had to size its menu with `--gerdr-sidebar-w` and pad its
bottom by `--gerdr-menu-bottom`. That contract lived in code the Work agent rewrites, so it broke silently: a site
from an older template kept its menu at every width while gerdr assumed tabs below 768px, which drew gerdr's bars
across the menu and dropped its resize handle (seen on a tablet). With the rail there is nothing for a site to line
up with. Old sites still get `gerdr:sidebar {width: 224, bottom: 0}` on load (WorkView.tsx `LEGACY_SIDEBAR`), so a
menu written for the variables keeps a sane width and no gap.

- The add-on blocks (`g.slot("panel")`) open in panels beside the rail: one button per add-on, with the icon the add-on
  declared (docs/dev/ADDONS.md).
  A bad or lost connection shows as a thin loading bar along the top of every screen (`ConnNotice`), and as a toast only once it
  has been gone for 20 s: a toast each time was too much on a weak network.
- The phone has no rail: its drawer keeps `SidebarHeader` / `SidebarBottom` (SidebarChrome.tsx), its top bar the rest.
  The add-on blocks aren't in the drawer for good either (they took a quarter of a phone's height from the list): a
  button per add-on in its bottom row opens them in a sheet (`PhoneAddonButtons`, RailAddons.tsx).
- The desktop App has the system title bar, so the rail needs no room for the traffic lights.
- A phone on its side is past the phone width (768) but ~400px tall, ~150px with the soft keyboard up: the whole rail
  scrolls (not just the projects, which got squeezed to nothing under the fixed rest), and below 560px tall
  (`short:` variant, index.css) the gaps tighten. On a touch screen the shortcut-list button is
  the command palette instead.

## 手机上（< 768px，照 herdr-web）

- 一次只画焦点那一个 pane，**不改布局里的 zoom**：布局存在服务端、和桌面共用，手机上看一眼不该把电脑上的分屏变成放大。
  Switching panes / tabs goes through the sidebar, which becomes a drawer with roomier rows (two lines, ≥ 44px) and a
  search box; ☰, the title in `PhoneBar` (the tab bar's stand-in, badge on ☰ = how many wait on you) and the pane title
  bar's `1/3` all open it. There used to be a separate flat pane list (`PaneSwitcher`), dropped because it listed the same
  panes as the drawer and every change had to be made twice.
- A drawer row goes on `pointerup`, not `click`: with the keyboard up (the search box), the same tap first drops the
  keyboard, `--vvh` changes, the list reflows and the click gets lost (herdr-web, measured on a real phone: "the first tap
  only closes the keyboard").
- `--vvh` = visualViewport 的高度：iOS 弹键盘不缩布局视口，不跟着它走输入框就被盖住。输入框在手机上 16px 字：小于 16px iOS 聚焦时整页放大。
  触屏上回车是换行（软键盘没有 Shift），发送走按钮。

## 对话里的路径原地打开（ui/src/lib/paths.ts + server/fileview.go）

- 认路径的规则照搬 herdr-web（中文标点当终止符、光秃秃的相对路径必须带扩展名、截断的不认……），作为 rehype 插件排在
  streamdown 默认插件**后面**：harden / sanitize 跑完才加 `data-gerdr-path`，不会被清掉；用 data 属性不用假 scheme 的 href，
  href 会过 urlTransform，不认识的协议会被清空。
- `/api/fs/raw` 的响应一律 `CSP: sandbox`，html / xml / js 按纯文本吐：同源下被当页面打开的 .html / .svg 里的脚本会带着我们的 cookie 跑，
  而 agent 写出来 / 抓下来的文件都不可信。PDF 例外（Chrome 的 PDF 查看器在 sandbox 下不渲染）。走 ServeContent 带 Range，视频才能拖。
- 打不开时先原样问、再剥行号锚点重试（`a.md#L21` / `main.go:42`）—— 不能先剥，`notes#1.md` 是合法文件名。

## 同一个会话在别处也开着（herdr / 终端 / Codex App）

导入的会话、在终端里 resume 过的会话，常常同时在 Gerdr 和别处开着。实测出来的语义：

- **claude 不拦**：两个进程同时 `--resume` 同一个会话，各自往同一个记录文件里追加、各接在自己看到的最后一条后面
  —— 记录分叉，两边都只看得见自己那一半。判据是交互式 claude 的登记文件 `<配置目录>/sessions/<pid>.json`
  （退出时删，强杀会残留，所以还要核 pid 活着；Gerdr 自己起的 stream-json 进程**不写**这个文件）。
  Before a message is sent Gerdr asks once (`_gerdr/holders`); if someone holds it, Gerdr forks it on its own
  (`--fork-session` copies it into a new session with the whole history) and sends there. That used to be a dialog
  (fork / close the other one / cancel) that came up on the first message of nearly every imported session, always
  answered with the recommended fork; the user asked for it gone. Closing the other one instead is still
  `POST /api/sessions/{id}/takeover {"action":"kill"}` (SIGTERM, then **wait for the process to exit**, not for the
  file to go: it deletes the file first and finishes writing the transcript a second or two later).
- **codex 自己拦**：一个 thread 同一时间只有一处能写。Gerdr 先开着，终端里的 codex 显示「open in another app」；
  终端先开着，Gerdr 这边 `thread/resume` 报 `already has an active writer`。不会分叉，但光秃秃一句英文人不知道怎么办，
  so it's handled the same way: forked on its own (`thread/fork`, without attaching to the original first).
  There's no registration file, so Gerdr doesn't know which process holds it and can't close it.
- **追上**：Gerdr 的对话日志只记它经手的事。别处接着聊过，agent 的记录文件会长 —— 但**文件变长不等于别处聊过**：
  自己一轮刚完就重启（来不及记大小）、claude 一轮之后补写的收尾、切模式写的那一行，都会让它变长（第一版只比大小，
  用户撞上了误报）。所以判据是「上次对齐之后（`Record.SyncedSize`），记录里有没有 Gerdr 没发过的人话」：agent 把那一段
  里人说的话列出来（`_gerdr/transcript_stat` 的 `since`），和自己日志里的比（空白归一、前 200 字）。有生人话才整份重放
  （`Session.Reload`），否则只把位置挪过去。claude 被打断时自己补写的 `[Request interrupted by user…]` 也是 user 消息，
  不算人话（不然重启一下 App 就误报「在别处接着聊过」）。重放出来的历史消息是 `user_message_chunk`（messageId = 记录里的 uuid），
  不是 Gerdr 自己记的 user 事件 —— 回退要两种都认，只认后者的话重新载入过的消息全都「找不到这条消息」。
  Which messages are Gerdr's is decided by **id** first: Gerdr sends its messageId as the uuid and claude stores
  it, so `transcript_stat` also returns each message's uuid (`newUserIds`). Comparing texts alone kept misfiring on
  shapes the adapter rewrites (an attachment's resource_link becomes an "@path" block, `!` output, joined blocks) and
  reloaded whole conversations; the text is now only the fallback for agents without ids.
- **Stop (Esc) answers before the agent has stopped** (`Session.Escape` / `finishStop`): a claude still starting up
  (the session's first message) takes a second or more to act on the interrupt, and the stop button hung that long.
  So once the interrupt is sent the turn is over for Gerdr: its turn_end is logged (or, rolled back, the message is cut
  from the log and handed back), the status reads idle, and whatever the agent still sends of that turn is dropped
  (`stopTurn` in `emit`; its own turn_end too, or there'd be two). The agent's side is rewound once it has really
  stopped; until then `Session.stopping` is set and Send / Rewind wait for it, so a new message can't land mid-rollback.
- **Only imported sessions have an "elsewhere"** (`Record.GerdrOnly`): a session started in Gerdr, or forked into
  a copy only Gerdr writes to (Takeover), skips both the holders check before a message and the catch-up. If someone
  resumes it in a terminal anyway, the two copies fork and Gerdr keeps its own — the user's choice, after the
  guards kept misfiring on sessions that never lived anywhere else. Records from before the flag keep both checks.
- **Gerdr 被强杀时那一轮没断**：Gerdr 被 SIGKILL / 崩溃（App 退出等不及也会：Electron 3 秒就强杀）时来不及杀 claude，
  claude 只看到 stdin 断了，会**把手上这一轮跑完**、写进自己的记录才退（实测又跑了一分钟）。Gerdr 日志停在半截、
  重启时补了「中断」，而上面的追上只认生人话，多出来的全是 agent 回复，救不回来。所以重启时日志里有没收尾的一轮，
  就单独核对（`adoptOrphanTurn`）：孤儿还在（stream-json 进程也登记 `sessions/<pid>.json`，重启后已不算自己起的，
  holders 认得出）就等它退；之后记录在 Gerdr 最后一条日志之后还被写过（超过日志落盘间隔），就整份重放，否则「中断」留着。
  这条路也顺带补回「一轮其实跑完了、日志没来得及落盘」的那一截。

另一个**静默**的坑：在一个 Claude Code 的终端 pane 里敲 `gerdr`，它会继承那个 claude 给子进程打的标记
（`CLAUDE_CODE_CHILD_SESSION` 等），带着它的子 claude **不写会话记录**（底部一行「Transcript saving is off」，
stream-json 模式下没人看得见）—— resume、回退、追上全部失效。`sysenv.ChildEnv` 按名字去掉这几个。

## 急救面板（server/rescueapi.go + server/rescue/ + webui/history.go）

主界面就是界面目录里可以改的源码，对话面板也在里面：改坏了就没地方叫 agent 修（修东西的工具和被修的是同一个）。
留一页**改不到**的：

- 一个从页面右侧拉出来的面板，和主界面并排：一边看主界面坏成什么样、修好没有，一边和 agent 说话（主界面让出右边那块，不盖住）。
  源码在 `server/rescue/src`（React），`go generate ./internal/server` 用 esbuild 连 React 一起打成 `rescue/app.js` 入库、
  `go:embed` 编进二进制（包从 `ui/node_modules` 取，编 Gerdr 不需要 node）。由 uisite 的页面外壳直接 `<script>` 引入，
  不走界面目录的编译、不用 importmap / esm.sh、挂在自己的 Shadow DOM 里 —— 主界面可能就是坏在这几样上，崩了它也照样能用。
  开没开记在 localStorage，刷新后还在；外壳自己的全屏层（编译错误的红屏、加载中）开着面板时也让开右边。
- 只做修界面要的：看 `/api/ui/status` 的错误、退回之前的一版、在界面目录里开一个会话对话
  （发消息、看回复和工具调用、审批 / 提问、打断）。**别往里加主界面的功能**，越简单越不会坏、越不用跟着维护。
- 入口都不在界面目录里：uisite 生成的两种报错页（编译错误的 overlay、渲染错误的 RouteError）和加载太久的提示上有链接
  （`window.__gerdrRescue.open()`，脚本没加载到就走 `/rescue`，它跳回 `/?rescue=1` 打开面板）；页面报了错、面板又关着时右下角冒一个「急救」；
  App 菜单「帮助 → 急救」先在页面里调 open，不行再 `loadURL`（菜单不经过页面，页面坏了也点得动）。
- 退回（`webui.Restore`）只往前提交：先把现在的样子提交一次存档，再 `read-tree -u --reset <版本>` 按那一版重建
  （它没有的文件删掉），再提交一次。坏的那版留在历史里，改动找得回来；合并到一半的先 abort。
- 新建急救对话时第一句预填好（带上现在的错误），人看一眼再发。

## 终端（internal/term + server/termapi.go + ui/src/components/Terminal.tsx）

终端是一种 pane（布局里 `PaneLeaf.term`），shell 跑在 Gerdr 进程的 PTY 里（creack/pty），界面用 xterm.js 经
`/api/terms/{id}/ws` 连上来：二进制帧是输入 / 输出，文本帧是 resize / 退出码 / 心跳。

- **断开再接**：和 tmux 一样，PTY 不跟着页面走。每个终端留最近 512KB 原始输出，连上时先重放一遍（客户端先 `reset` 再写）。
  不在服务端维护屏幕状态（要一个完整的终端模拟器）：重放跨过 resize 的那段可能错位，全屏程序 ctrl+l 一下就好。
  同一个终端可以同时开在几处（电脑 + 手机），输出广播给每个连着的；跟不上的连接直接踢掉，让它重连拿重放。
- **Gerdr 重启 = 终端全没**：PTY 是 Gerdr 的子进程。布局里留着 id 和 cwd，pane 上给「在 xx 重开」。
  So only a terminal with a program in its foreground holds an update back (`/api/busy` `terms`, `Term.Running`:
  the PTY's foreground process group, TIOCGPGRP, is the shell's own pid while it sits at the prompt). Counting every
  open pane meant one idle shell blocked updates for days. Jobs put in the background with `&` aren't seen: they
  look the same as a prompt theme's helper (powerlevel10k's gitstatusd), which every such shell would then count.
  Windows (ConPTY) has no foreground group to ask, so a live terminal there always counts.
- **关 pane 就杀 shell**（SIGHUP 给整个进程组，2 秒后 SIGKILL）：不然它在服务端没人看得见地一直跑。
  shell 自己退出（exit、ctrl+d）时 pane 自动收掉，**不看退出码**：ctrl+d 时 zsh 带的是上一条命令的退出码
  （前面 ctrl+c 过就是 130，踩过）。只有被信号杀掉的（退出码 -1：Gerdr 退出、被 kill）留着给「重开」。
- **先建后放**：开终端的动作先 `POST /api/terms` 拿到 id 再写进布局。布局是几个客户端共用的，「pane 里有终端但还没建」
  的中间态被别的客户端看见，它们会各自去建一个。
- **环境**：`sysenv.ChildEnv` 那一份（去掉 claude 的子进程标记），加 TERM / COLORTERM；launchd 起的 Gerdr 没有 LANG，
  不补的话 zsh 把中文当转义序列。shell 用 `-l`（PATH 在 profile 里）。
- **分屏跟着 shell 的当前目录**：从终端旁边开新终端时带 `from`，服务端问 shell 的 cwd（mac 上 `lsof -d cwd`，Linux 读 /proc）。
- **前缀键**：全局的前缀状态机（lib/commands.ts）在 capture 阶段先拿到键，所以 ctrl+b 照样是 Gerdr 的；按两下前缀
  发 `gerdr:prefix-literal`，终端把 ^B 交给 shell（终端里跑着 tmux 时要用）。
- xterm 的 CSS 不能 import，原样搬进了 index.css 末尾；配色从主题变量取，oklch 画到 canvas 上读回 rgb（xterm 只认 rgb / hex）。
- Windows runs terminals on ConPTY (internal/term/pty_windows.go; Windows 10 1809+). The shell is the one the native
  agent's bash tool uses (`native.Shell()`: Git Bash, else PowerShell), started with `-l -i` and `CHERE_INVOKING=1`
  (Git Bash's profile cd's to $HOME without it). STARTF_USESTDHANDLES with no handles, or a Gerdr whose stdout is
  redirected (the background service) hands that to the shell and the pane stays blank. No process group: the shell
  runs in a job object (KILL_ON_JOB_CLOSE), and closing the pane terminates the job. Splits don't follow `cd` there
  (no cheap way to read another process's cwd).

## 远程访问（internal/auth、relay、acme、remote + server/remoteapi.go）

经云端中继对外，配对码 + passkey；本机令牌在远程不认。设计和坑在 [REMOTE.md](REMOTE.md)，动这块之前先读它。

## Desktop App (desktop/)

Electron on macOS and Windows (back since 2026-11-18: [WHY-ELECTRON-COMEBACK.md](WHY-ELECTRON-COMEBACK.md); the
Lightron shells before it are in git history, [WHY-ELECTRON.md](WHY-ELECTRON.md) keeps why Chromium and the traps any
shell meets: quitting, the parent process on Windows, menus, signing). Two halves ([SHELL.md](SHELL.md)): the frozen
App (`desktop/main.js`, a loader, and `preload.js`, the bridge `window.gerdrNative`) and the hot half inside the gerdr
binary (`internal/desktop`): `gerdr shell-core`, a Go process beside Electron (protocol in `internal/desktop/el/el.go`),
and the main-process script it hands the loader (`internal/desktop/shell/main.js`: windows, the Browser pane's pages
as WebContentsViews, menus, Dock). The core starts `gerdr --app --parent-pid`, reads `GERDR_READY <url>` from its
stdout, attaches to a Gerdr already running (the data dir is locked), and runs updates.
An App started from Finder has only the system dirs on its PATH, so the backend asks the login shell for its PATH once
at start (`sysenv.AdoptLoginPath`), or it wouldn't find claude / codex. Building: `make app` (this Mac) / `make dmg` /
`make win`; `make install` puts this Mac's build in /Applications.
