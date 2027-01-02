package native

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/agents/native/llm"
)

// 主循环：调模型 → 有工具调用就执行、把结果接上再调 → 没有了就结束。
//
// 插话（_session/steering）不打断正在跑的工具：排进 s.queue，下一次调模型之前接到历史末尾（Claude Code 输入框的
// 默认行为）；Now=true 时连正在流的那次生成一起掐掉（已经出来的字留着）马上带着它重调。A Now steer also gets past a
// running tool: a foreground bash moves itself to the background after urgentGrace, and the batch's calls not yet
// started are skipped (sub-agents and read-only parallel batches are still waited out). 模型说完了、队里还有话，
// 接着调 —— 不会出现「插的那句话没人回」。The model sees it wrapped as a mid-turn message (steerPrefix in
// store.go), so it answers it and goes back to the task instead of ending the turn there.
//
// 打断（session/cancel）：掐掉生成和正在跑的命令，**把这批工具调用的结果补齐**（没跑完的写「被打断」）再结束 ——
// 历史里有 tool_call 没 tool 结果，下一轮两家接口都会 400。
//
// 子 agent（subagent.go）跑的是同一个循环，只是历史在内存里、没有插话和压缩。

// run 是一次循环的执行者：主会话的一轮，或者一个子 agent。
type run struct {
	s      *session
	sub    *subRun // nil = 主会话
	model  resolved
	effort string
	tools  []*tool
	system string

	msgs []llm.Message // 子 agent 的历史（主会话的在 s.entries）
	last string        // 子 agent 最后说的话（交回给主 agent）

	// 本次调模型的流式状态
	tok   *acpx.TokenMeter
	reqN  int
	input int // 最近一次请求的输入 token（上下文多大）
}

// cacheKey 是这条对话线的前缀缓存键（同时作 x-session-id 发给服务商）。子 agent 的历史和主会话完全不同，
// 共用主会话的键会让几条线挤在同一个缓存路由上互相冲掉，服务商那边的会话也会混在一起，所以各用各的。
func (r *run) cacheKey() string {
	if r.sub != nil {
		return r.s.currentID() + "/" + r.sub.toolCall
	}
	return r.s.currentID()
}

// agentID: who this run is, for the usage reports: "" = the main agent, else the sub-agent's tool call id.
func (r *run) agentID() string {
	if r.sub != nil {
		return r.sub.toolCall
	}
	return ""
}

func (r *run) out(u acp.SessionUpdate) {
	if r.sub != nil {
		r.sub.out(r, u)
		return
	}
	r.s.send(u)
}

func (r *run) toolByName(name string) *tool {
	for _, t := range r.tools {
		if t.name == name {
			return t
		}
	}
	return nil
}

// history is the conversation as the model gets it.
func (r *run) history() []llm.Message {
	ms := r.msgs
	if r.sub == nil {
		ms = r.s.contextMessages()
	}
	return dropOldImages(ms, r.s.a.opt.Images.ToolKeep)
}

func (r *run) add(m llm.Message, id string, ui *toolUI) {
	if r.sub != nil {
		r.msgs = append(r.msgs, m)
		return
	}
	r.s.addMsg(m, id, ui)
}

// errStopped：这一轮被打断了（不是出错）。
var errStopped = errors.New("stopped")

// loop 跑到模型不再调工具（且没有排队的插话）为止。
func (r *run) loop(ctx context.Context) error {
	for step := 0; ; step++ {
		if ctx.Err() != nil {
			return errStopped
		}
		if r.sub == nil {
			r.s.drainQueue()
			if err := r.maybeCompact(ctx); err != nil {
				if ctx.Err() != nil {
					return errStopped
				}
				return err
			}
			r.maybeNoteContext()
		}
		res, interrupted, err := r.callModel(ctx)
		if err != nil {
			if ctx.Err() != nil {
				r.keepPartial(res)
				return errStopped
			}
			r.keepPartial(res)
			return err
		}
		if interrupted {
			// 插话要立刻处理：已经说出来的留着，带着插的话重调
			r.keepPartial(res)
			continue
		}
		msg := res.Message
		r.add(msg, "", nil)
		if len(msg.ToolCalls) == 0 {
			if r.sub != nil {
				r.last = msg.Text
				return nil
			}
			if r.s.hasQueued() {
				continue
			}
			if res.Stop == "length" && msg.Text == "" {
				return errors.New("the model hit its output token limit without answering")
			}
			return nil
		}
		if err := r.runTools(ctx, msg.ToolCalls); err != nil {
			return err
		}
	}
}

// keepPartial：被打断 / 出错时已经流出来的正文留在历史里（没有工具调用：半截的调用不能执行）。
func (r *run) keepPartial(res llm.Result) {
	m := res.Message
	m.ToolCalls = nil
	if strings.TrimSpace(m.Text) == "" {
		return
	}
	m.Reasoning = nil // 半截的不透明推理还回去会被拒
	m.Blocks = nil
	r.add(m, "", nil)
}

// callModel 调一次模型，边收边推给界面。interrupted = 被 Now 插话掐断了（不算错）。
func (r *run) callModel(ctx context.Context) (llm.Result, bool, error) {
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if r.sub == nil {
		r.s.setStreamCancel(cancel)
		defer r.s.setStreamCancel(nil)
	}
	sctx = llm.WithRetryNotice(sctx, func(err error, attempt int, wait time.Duration) {
		// retry 级别：界面原地更新同一行、重试成功（又出字）就收起；不带级别会按 warn 每次重试新起一行
		r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Meta(map[string]any{
			// "N 秒后自动重试" + noticeDelayMs: the UI counts the wait down (same as the claude adapter and the hub's own retries)
			"notice":        fmt.Sprintf(i18n.S("模型接口出错：%s（%d 秒后自动重试，第 %d 次）", "Model API error: %s (retrying in %ds, attempt %d)"), oneLine(err.Error(), 160), int(wait.Seconds()), attempt),
			"noticeLevel":   "retry",
			"noticeDelayMs": wait.Milliseconds(),
		})}})
	})
	msgID := uuid.NewString()
	key := strconv.Itoa(r.reqN)
	r.reqN++
	req := llm.Request{
		Model: r.model.ID, System: r.system, Messages: r.history(), Tools: toolDefs(r.tools),
		Effort: r.effortValue(), Thinking: r.model.Thinking, CacheKey: r.cacheKey(), MaxTokens: r.model.MaxOutput,
	}
	if r.tok != nil {
		// The request's generation time (the hub's speed measurement) starts as it is sent, not at the stream's first
		// event: a gateway may hold the stream until the model's unstreamed thinking is done. Through one, Opus's
		// first byte came 6.4s in and the request's last 50ms later with all 713 output tokens, which read as
		// 600+ tok/s (measured). Sending also counts the prompt's prefill, a little low but never inflated.
		r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.ProgressStart(r.tok.Total())}})
	}
	res, err := r.client(r.model).Stream(sctx, req, func(e llm.Event) {
		switch e.Kind {
		case "text":
			r.out(acp.SessionUpdate{AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{Content: acp.TextBlock(e.Text), MessageId: acp.Ptr(msgID)}})
		case "thought":
			r.out(acp.SessionUpdate{AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{Content: acp.TextBlock(e.Text), MessageId: acp.Ptr(msgID)}})
		}
		if r.tok != nil && (e.Kind == "text" || e.Kind == "thought" || e.Kind == "tool_args") {
			r.tok.Chars(key, len(e.Text))
			if r.tok.Due() {
				r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Progress(r.tok.Total())}})
			}
		}
	})
	r.s.addUsage(r.model.Key, r.agentID(), res.Usage)
	if res.Usage.Output > 0 && r.tok != nil {
		r.tok.Exact(key, res.Usage.Output)
		r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.ProgressExact(r.tok.Total())}})
	}
	if res.Usage.Input > 0 {
		r.input = res.Usage.Input
		if r.sub == nil {
			r.s.setLastInput(res.Usage.Input, histChars(req.System, req.Messages))
			r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.RequestContext(res.Usage.Input, res.Usage.CacheRead, r.model.Window)}})
			r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.CompactAt(r.model.compactAt(), 0)}})
		}
	}
	if err != nil && ctx.Err() == nil && sctx.Err() != nil {
		return res, true, nil // 只掐了这次生成：Now 插话
	}
	return res, false, err
}

func (r *run) effortValue() string { return effortFor(r.model, r.effort) }

// effortFor is the effort to send: the chosen one if the model takes it, else its default. "off" (thinking off,
// e.g. an embedder's off / low / medium / high levels) is honoured even when the model doesn't list it: the
// protocols that can turn thinking off get "off" (llm translates it per model), the rest their lowest level.
func effortFor(m resolved, e string) string {
	if e == "" {
		e = m.DefaultEffort
	}
	if len(m.Efforts) == 0 {
		return e
	}
	for _, x := range m.Efforts {
		if x == e {
			return e
		}
	}
	if e == "off" {
		switch m.Thinking {
		case "deepseek", "adaptive", "updates", "gemini":
			return "off"
		}
		for _, x := range []string{"none", "minimal"} {
			for _, y := range m.Efforts {
				if x == y {
					return x
				}
			}
		}
		return m.Efforts[0]
	}
	return m.DefaultEffort
}

func (r *run) notice(text string) {
	r.s.send(acp.SessionUpdate{SessionInfoUpdate: &acp.SessionSessionInfoUpdate{Meta: acpx.Meta(map[string]any{"notice": text})}})
}

func toolDefs(ts []*tool) []llm.Tool {
	out := make([]llm.Tool, 0, len(ts))
	for _, t := range ts {
		out = append(out, llm.Tool{Name: t.name, Description: t.desc, Parameters: t.params})
	}
	return out
}

// ---- 执行工具 ----

type pending struct {
	tc   llm.ToolCall
	t    *tool
	args map[string]any
	res  result
	ui   *toolUI
	done bool
}

// runTools 执行一批工具调用，结果按原顺序接进历史。全是只读的（读、搜、子 agent）就并发跑，否则按顺序。
func (r *run) runTools(ctx context.Context, calls []llm.ToolCall) error {
	ps := make([]*pending, len(calls))
	parallel := true
	for i, tc := range calls {
		p := &pending{tc: tc, t: r.toolByName(tc.Name)}
		ps[i] = p
		if p.t == nil {
			p.res, p.done = errResult("unknown tool %q", tc.Name), true
			continue
		}
		if strings.TrimSpace(tc.Args) == "" {
			tc.Args = "{}"
		}
		if err := json.Unmarshal([]byte(tc.Args), &p.args); err != nil {
			p.res, p.done = errResult("invalid JSON arguments: %v", err), true
			continue
		}
		if !p.t.readOnly {
			parallel = false
		}
	}
	// 先把这批调用都摆到界面上（等着跑的显示成 pending）
	for _, p := range ps {
		r.start(p)
	}
	exec := func(p *pending) {
		if p.done {
			return
		}
		p.res = r.exec(ctx, p)
		p.done = true
	}
	if parallel {
		var wg sync.WaitGroup
		for _, p := range ps {
			wg.Add(1)
			go func() { defer wg.Done(); exec(p) }()
		}
		wg.Wait()
	} else {
		for _, p := range ps {
			if ctx.Err() != nil {
				break
			}
			// An urgent steer is waiting: don't start the rest of the batch, the model reads the message first
			// (what it says may change the plan). Already-finished calls keep their results.
			if r.sub == nil && !p.done && r.s.isUrgent() {
				p.res, p.done = result{text: "Not run: the user sent a message mid-turn, read it first. Run this again if it still applies.", err: true}, true
				continue
			}
			exec(p)
		}
	}
	stopped := ctx.Err() != nil
	for _, p := range ps {
		if !p.done || (stopped && p.res.text == "") {
			p.res = result{text: "Interrupted by the user before this tool call finished.", err: true}
		}
		r.finish(p)
	}
	if stopped {
		return errStopped
	}
	return nil
}

func (r *run) start(p *pending) {
	title, kind, locs := p.tc.Name, acp.ToolKindOther, []acp.ToolCallLocation(nil)
	if p.t != nil && p.t.show != nil {
		title, kind, locs = p.t.show(p.args, r.s.cwd())
	}
	if p.t != nil && (p.t.name == "write" || p.t.name == "edit") {
		if path := absPath(str(p.args, "path"), r.s.cwd()); r.s.memory().inMemory(path) {
			title = memoryTitle(r.s.memory(), path)
		}
	}
	p.ui = &toolUI{Title: title, Kind: kind, Input: p.args, Locs: locs}
	if p.t != nil && p.t.hidden {
		return
	}
	opts := []acp.ToolCallStartOpt{acp.WithStartKind(kind), acp.WithStartStatus(acp.ToolCallStatusPending), acp.WithStartRawInput(p.args)}
	if len(locs) > 0 {
		opts = append(opts, acp.WithStartLocations(locs))
	}
	r.out(acp.StartToolCall(acp.ToolCallId(p.tc.ID), title, opts...))
}

func (r *run) finish(p *pending) {
	st := acp.ToolCallStatusCompleted
	if p.res.err {
		st = acp.ToolCallStatusFailed
	}
	disp := p.res.display
	if disp == nil {
		disp = []acp.ToolCallContent{acp.ToolContent(acp.TextBlock(tailStr(p.res.text, 64<<10)))}
	}
	p.ui.Status, p.ui.Content = st, disp
	if p.t == nil || !p.t.hidden {
		r.out(acp.UpdateToolCall(acp.ToolCallId(p.tc.ID), acp.WithUpdateStatus(st), acp.WithUpdateContent(disp)))
	}
	text := p.res.text
	if p.t == nil || !p.t.pages {
		text = headTail(text, resultMax)
	}
	content := []llm.Part{llm.TextPart(text)}
	content = append(content, p.res.images...)
	r.add(llm.Message{Role: "tool", CallID: p.tc.ID, Content: content, IsError: p.res.err}, "", p.ui)
}

// exec 跑一个工具：先过权限，再执行。
func (r *run) exec(ctx context.Context, p *pending) result {
	v, rule := decide(r.s.mode(), p.t, p.args, r.s.cwd(), r.s.memory(), r.s.allowed, r.s.a.opt.SafeCommand)
	switch v {
	case deny:
		return errResult("Not allowed in read-only mode. Describe the change instead, or ask the user to switch modes.")
	case ask:
		opt, err := r.askPermission(ctx, p, rule)
		if err != nil {
			if ctx.Err() != nil {
				return result{}
			}
			return errResult("permission request failed: %v", err)
		}
		switch opt {
		case "allow_always":
			r.s.allow(rule)
		case "allow_once":
		default:
			return errResult("The user declined this tool call. Do not retry it as is; if it is unclear what to do instead, ask the user.")
		}
	}
	if p.t.hidden {
		return p.t.run(&call{ctx: ctx, r: r, id: p.tc.ID}, p.args)
	}
	r.out(acp.UpdateToolCall(acp.ToolCallId(p.tc.ID), acp.WithUpdateStatus(acp.ToolCallStatusInProgress)))
	return p.t.run(&call{ctx: ctx, r: r, id: p.tc.ID, started: time.Now().UnixMilli()}, p.args)
}

func (r *run) askPermission(ctx context.Context, p *pending, rule string) (string, error) {
	opts := []acp.PermissionOption{{OptionId: "allow_once", Name: i18n.S("允许", "Allow"), Kind: acp.PermissionOptionKindAllowOnce}}
	if rule != "" {
		name := i18n.S("本会话都允许", "Always allow in this session")
		switch {
		case rule == "edit":
			name = i18n.S("允许，本会话改文件都不再问", "Allow, and don't ask again for file edits in this session")
		case strings.HasPrefix(rule, "bash:"):
			name = fmt.Sprintf(i18n.S("允许，本会话 `%s` 开头的命令都不再问", "Allow, and don't ask again for commands starting with `%s` in this session"), strings.TrimPrefix(rule, "bash:"))
		case strings.HasPrefix(rule, "fetch:"):
			name = fmt.Sprintf(i18n.S("允许，本会话访问 %s 都不再问", "Allow, and don't ask again for %s in this session"), strings.TrimPrefix(rule, "fetch:"))
		}
		opts = append(opts, acp.PermissionOption{OptionId: "allow_always", Name: name, Kind: acp.PermissionOptionKindAllowAlways})
	}
	opts = append(opts, acp.PermissionOption{OptionId: "reject_once", Name: i18n.S("拒绝", "Deny"), Kind: acp.PermissionOptionKindRejectOnce})
	tc := acp.ToolCallUpdate{
		ToolCallId: acp.ToolCallId(p.tc.ID), Title: acp.Ptr(p.ui.Title), Kind: acp.Ptr(p.ui.Kind),
		Status: acp.Ptr(acp.ToolCallStatusPending), RawInput: p.args, Locations: p.ui.Locs,
	}
	// 改文件的审批卡片上直接给 diff：人要看的就是改成什么样
	if p.t.name == "edit" || p.t.name == "write" {
		if d := previewDiff(&call{ctx: ctx, r: r, id: p.tc.ID}, p.t.name, p.args); d != nil {
			tc.Content = d
		}
	}
	res, err := r.s.a.conn.RequestPermission(ctx, acp.RequestPermissionRequest{SessionId: acp.SessionId(r.s.currentID()), ToolCall: tc, Options: opts})
	if err != nil {
		return "", err
	}
	if res.Outcome.Selected != nil {
		return string(res.Outcome.Selected.OptionId), nil
	}
	return "", nil
}

// client is m's client for this session: Options.ProviderKey may put in this session's own key.
func (r *run) client(m resolved) llm.Client {
	if f := r.s.a.opt.ProviderKey; f != nil {
		if k := f(r.s.currentID(), r.s.clientMetaMap(), m.Provider.ID); k != "" {
			m.Provider.APIKey, m.Provider.APIKeyEnv = k, ""
		}
	}
	return m.client()
}
