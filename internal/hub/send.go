package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/i18n"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/chatlog"
	"github.com/gerdr-dev/gerdr/internal/agenthost"
)

// ---- 说话 ----

type SendResult struct {
	MessageID string `json:"messageId"`
	Steered   bool   `json:"steered"`
}

// Send 发一条消息：有一轮在跑就插进去（steer），没有就开一轮。这正是 TUI 那边做不好的事：
// 人不用管 agent 此刻忙不忙，说就是了。
// Send：clientID 是 client 自己生成的消息 id（UUID）。网络不好时 client 会拿同一个 id 重发 ——
// 第一次其实已经到了、只是响应丢了 —— 这里认出来直接回上次的结果，不会发出两条。
func (s *Session) Send(ctx context.Context, content []acp.ContentBlock, clientID string) (SendResult, error) {
	return s.SendFrom(ctx, content, clientID, "", false)
}

// SendFrom：from 是发送方的会话 id（另一个 agent 经 `gerdr session send` 发来的），记在日志里给界面标出来。
// urgent：在跑时立即插话（截断当前这次生成），见 acpx.SteerRequest.Now；不在跑时没区别。
func (s *Session) SendFrom(ctx context.Context, content []acp.ContentBlock, clientID, from string, urgent bool) (SendResult, error) {
	return s.SendWith(ctx, content, SendOpts{ClientID: clientID, From: from, Urgent: urgent})
}

// SendOpts: SendFrom's arguments, plus Fold (Event.Fold: the chat shows the message folded to that line) and Show.
// A message no person typed (code's, another agent's) folds to its first line unless it gives its own Fold or Show:
// the user's rule, "everything that isn't me typing or the AI answering should be condensed and set apart". Show is
// for what the person should read whole (a worker's answer passed on, their own words relayed).
// InPlace: Event.InPlace, for a steer.
type SendOpts struct {
	ClientID, From, Fold  string
	Urgent, Show, InPlace bool
	// FoldText: Fold as a dictionary key and variables (chatlog.Event.FoldText), drawn in each device's language
	FoldText json.RawMessage
}

// SendWith is SendFrom with every option.
func (s *Session) SendWith(ctx context.Context, content []acp.ContentBlock, o SendOpts) (SendResult, error) {
	var notes []Note
	res, err := s.sendWith(ctx, content, o, &notes)
	if err == nil {
		s.dropNotes(notes) // they went with it; on an error they wait for the next message
	}
	return res, err
}

func (s *Session) sendWith(ctx context.Context, content []acp.ContentBlock, o SendOpts, notes *[]Note) (SendResult, error) {
	clientID, from, urgent, fold := o.ClientID, o.From, o.Urgent, strings.TrimSpace(o.Fold)
	// A stop still finishing in the background (Escape): the new turn goes after it, or it would land mid-rollback
	if err := s.waitStopping(ctx); err != nil {
		return SendResult{}, err
	}
	// Nothing typed is still a message when `!` output is waiting to go along (shell.go): sending it on its own is how
	// the user hands the agent a command's result without having to say something
	if len(content) == 0 {
		s.mu.Lock()
		n := len(s.pendingShellLocked()) + len(s.pendingVoiceLocked())
		s.mu.Unlock()
		if n == 0 {
			return SendResult{}, errors.New("empty message")
		}
	}
	msgID := uuid.NewString()
	// Typed by a person: the UI (and `gerdr session send` from a terminal) gives every message an id and no sender;
	// a local function's ctx.sessions.send gives neither, another agent's send names itself in from.
	_, idErr := uuid.Parse(clientID)
	person := from == "" && idErr == nil
	if !person && fold == "" && !o.Show {
		fold = firstLine(content, 80)
	}
	if o.Show {
		fold = ""
	}
	// The key form only goes with the sender's own fold line, never with one made from the text
	var foldText json.RawMessage
	if fold != "" && strings.TrimSpace(o.Fold) != "" {
		foldText = o.FoldText
	}
	if idErr == nil {
		msgID = clientID
		s.mu.Lock()
		if called, ok := s.sendState[msgID]; ok && !called {
			delete(s.sendState, msgID)
			s.mu.Unlock()
			return SendResult{}, ErrSendCancelled
		}
		if s.sending[msgID] {
			s.mu.Unlock()
			return SendResult{}, errors.New(i18n.S("这条消息正在发送", "This message is already being sent"))
		}
		s.loadLocked()
		for _, e := range s.events {
			if e.Kind == EvUser && e.MessageID == msgID {
				s.mu.Unlock()
				return SendResult{MessageID: msgID, Steered: e.Steer}, nil
			}
		}
		if s.sending == nil {
			s.sending = map[string]bool{}
		}
		s.sending[msgID] = true
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.sending, msgID)
			s.mu.Unlock()
		}()
	}
	c, err := s.ensureAttached(ctx)
	// The session is still open somewhere else (an interactive claude in herdr / a terminal; for codex, another Codex
	// holding the thread, which refuses the attach with "active writer"). Writing from both sides would fork the
	// transcript, each side blind to the other. Gerdr forks it here instead: a copy with the whole history that lives
	// only in Gerdr, the other one untouched. That used to be a dialog (fork / kill the other / cancel) whose
	// recommended choice was this fork, shown on the first message of nearly every imported session; the user asked
	// for no dialog, just the recommended choice. Done before the message is recorded, so it's sent once, to the copy.
	held := err != nil && strings.Contains(err.Error(), "active writer")
	if err != nil && !held {
		return SendResult{}, err
	}
	s.mu.Lock()
	gerdrOnly := s.rec.GerdrOnly
	s.mu.Unlock()
	if !held && !gerdrOnly { // a session started here has no other holder to guard against (Record.GerdrOnly)
		held = len(s.heldElsewhere(ctx, c)) > 0
	}
	if held {
		if s.calledOff(msgID) {
			return SendResult{}, ErrSendCancelled
		}
		if err := s.Takeover(ctx, "fork"); err != nil {
			return SendResult{}, err
		}
		if c, err = s.ensureAttached(ctx); err != nil {
			return SendResult{}, err
		}
	}
	// Past here the message has effects (a steer, a held command, an answered question, a new turn): too late to call
	// it off (cancelsend.go). Everything slow before this point (a stop finishing, the agent starting) is just waiting.
	if !s.commitSend(msgID) {
		return SendResult{}, ErrSendCancelled
	}
	defer func() {
		s.mu.Lock()
		delete(s.sendState, msgID)
		s.mu.Unlock()
	}()
	// An inferred turn (inferred.go) is our guess that the agent is still working, not a turn it takes steers in:
	// close it and send this as a new prompt.
	s.endInferred()
	s.mu.Lock()
	running := s.running
	agentSID := s.rec.AgentSessionID
	var asks []string
	for id, p := range s.pending {
		if p.kind == "ask" {
			asks = append(asks, id)
		}
	}
	s.mu.Unlock()
	// A slash command mid-turn that the agent can't take as a steer: hold it until the turn ends (deferred.go).
	// Before answering a pending question with it and before the `!` output goes in front: both happen when it's sent.
	if running && s.holdsCommand(c, content) {
		raw := make([]json.RawMessage, 0, len(content))
		for _, b := range content {
			j, _ := json.Marshal(b)
			raw = append(raw, j)
		}
		if s.deferCommand(msgID, from, fold, content, raw) {
			return SendResult{MessageID: msgID, Steered: true}, nil
		}
		s.mu.Lock()
		running = s.running
		s.mu.Unlock()
	}
	// 提问还挂着，人却直接打字说话了：照 Claude Code，这句话就是回答 —— 先把提问收掉（告诉 agent「他直接在对话里回了」），
	// 再把话插进去。不收的话 agent 一直卡在等提问，插进去的话要等它超时 / 被关掉才轮得到。
	if len(asks) > 0 {
		var said []string
		for _, b := range content {
			if b.Text != nil {
				said = append(said, b.Text.Text)
			}
		}
		resp, _ := json.Marshal(map[string]any{"cancelled": true, "reason": "replied", "text": strings.Join(said, "\n")})
		for _, id := range asks {
			_ = s.Answer(id, resp)
		}
	}

	// 人在这条之前用 `!` 跑过的命令：输出接在最前面一起发过去（shell.go）。日志里记的也是发出去的原样 ——
	// agent 的记录里就是这样，回头比对（CatchUp）、重新载入才对得上；界面认出这几块，不画成人说的话
	// Not in front of a slash command: agents only read a command from the first block, so `!` output ahead of a
	// /compact turned it into plain text the model answered, and nothing was compacted (user report). The output
	// stays pending and goes with the next real message (pendingShellLocked skips command messages).
	if isCmd, _ := s.agentCommand(content); !isCmd {
		s.mu.Lock()
		content = withShell(s.pendingShellLocked(), content)
		// What was said on a live voice call since the last message (voice.go): one block, before the `!` output
		// and the message itself, in the order things happened
		content = withShell(s.pendingVoiceLocked(), content)
		s.mu.Unlock()
		// Notes code left for the next message (note.go): in front of whatever is said now, the person's words included
		var nb []acp.ContentBlock
		nb, *notes = s.takeNotes()
		content = withShell(nb, content)
		// Skill files changed since the last message (skillnote.go): said first, before anything else
		content = withShell(s.skillsChanged(), content)
		// An external agent's first message in this agent session: gerdr's context in place of a system prompt
		// (context.go). Not in front of a command, which agents only read from the first block.
		content = withShell(s.pendingContext(), content)
	}
	// First message after taking over another agent's conversation: the earlier conversation goes in front (handoff.go)
	content = withShell(s.pendingHandoff(), content)
	// Photos straight off a phone camera would not get through to the agent at all (imagefit.go). Shrunk before the
	// message is logged, so the log keeps what the agent got (CatchUp compares the two).
	if fitted, saved := fitPromptImages(content); saved > 0 {
		content = fitted
		s.h.log.Info("prompt images shrunk", "session", s.ID(), "saved", saved)
	}
	raw := make([]json.RawMessage, 0, len(content))
	for _, b := range content {
		j, _ := json.Marshal(b)
		raw = append(raw, j)
	}

	if running && c.Steering() {
		// promptRequired 有两种可能：这一轮刚好结束了（等 running 落下来，按新一轮发），或者
		// 这一轮还没在 agent 那边真正开始（比如 claude 进程还在启动）——那就隔一会儿再插一次。
		for i := 0; i < 100; i++ {
			e := &Event{Kind: EvUser, MessageID: msgID, Content: raw, Steer: true, Now: urgent, From: from, Fold: fold, FoldText: foldText, InPlace: o.InPlace}
			outcome, err := s.steer(ctx, c, agentSID, content, e, person)
			if err != nil {
				return SendResult{}, err
			}
			if outcome == acpx.SteerInjected {
				s.touchTitle(content)
				go s.autoTitle()
				return SendResult{MessageID: msgID, Steered: true}, nil
			}
			if outcome == acpx.SteerHold {
				// This turn can't take a steer (Codex's compact turn): hold it like a mid-turn command and send it
				// once the turn ends. It used to come back as an error and the message was gone (user report).
				if s.deferCommand(msgID, from, fold, content, raw) {
					return SendResult{MessageID: msgID, Steered: true}, nil
				}
				break // the turn ended meanwhile: send it as a new one
			}
			time.Sleep(150 * time.Millisecond)
			s.mu.Lock()
			r := s.running
			s.mu.Unlock()
			if !r {
				break
			}
		}
	} else if running && c.PromptSteer() {
		// The agent steers by a second session/prompt (agenthost.PromptSteer): send it as one, and the turn goes on
		// under it; the earlier prompt's end_turn, which comes at once, is not the turn's end (runTurn).
		s.mu.Lock()
		if s.running && s.stopping == nil {
			s.promptGen++
			gen, turnID := s.promptGen, s.turnMsg
			if person {
				s.byPerson = true
				s.personSaid = PersonSaid{Text: contentText(raw), At: now()}
			}
			s.mu.Unlock()
			s.emit(&Event{Kind: EvUser, MessageID: msgID, Content: raw, Steer: true, From: from, Fold: fold, FoldText: foldText, InPlace: o.InPlace})
			s.touchTitle(content)
			go s.autoTitle()
			go s.runTurn(c, agentSID, msgID, turnID, gen, content)
			return SendResult{MessageID: msgID, Steered: true}, nil
		}
		s.mu.Unlock() // the turn ended meanwhile: send it as a new one
	} else if running {
		return SendResult{}, errors.New(i18n.S("这个 agent 不支持中途插话，等这一轮结束再发", "This agent doesn't take messages mid-turn; send it after this turn ends"))
	}

	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return SendResult{}, errors.New(i18n.S("这一轮还在跑", "This turn is still running"))
	}
	s.running = true
	s.lastErr = ""
	s.turnMsg = msgID
	s.promptGen++
	gen := s.promptGen
	s.turnStarted, s.turnTokens = now(), 0
	s.speed.start(s.turnStarted)
	s.turnMode = s.turnModeLocked()
	s.quiet = false
	s.byPerson = person
	if person {
		s.personSaid = PersonSaid{Text: contentText(raw), At: now()}
	}
	s.mu.Unlock()

	s.emit(&Event{Kind: EvUser, MessageID: msgID, Content: raw, From: from, Fold: fold, FoldText: foldText})
	s.emit(&Event{Kind: EvTurnStart, MessageID: msgID})
	s.touchTitle(content)
	s.setStatus()
	// Name it as soon as the prompt is in, not only when the turn ends: a first turn can run for many minutes, and
	// until then the tab showed the raw first message (users read that as auto-rename not working)
	go s.autoTitle()

	go s.runTurn(c, agentSID, msgID, msgID, gen, content)
	return SendResult{MessageID: msgID}, nil
}

// steer attempts the ACP interjection once. Callers choose how to handle a turn that cannot accept it.
func (s *Session) steer(ctx context.Context, c *agenthost.Host, agentSID string, content []acp.ContentBlock, e *Event, person bool) (string, error) {
	id := e.MessageID
	// The agent can report the queue state before replying to the call. Keep that state until the message is logged.
	s.mu.Lock()
	s.steering[id] = ""
	s.mu.Unlock()
	res, err := agenthost.Call[acpx.SteerResponse](ctx, c, acpx.MethodSteer, acpx.SteerRequest{
		SessionId: acp.SessionId(agentSID), Prompt: content, MessageId: id, Now: e.Now,
	})
	if err == nil && res.Outcome == acpx.SteerInjected {
		if person {
			s.mu.Lock()
			s.byPerson = true
			s.personSaid = PersonSaid{Text: contentText(e.Content), At: now()}
			s.mu.Unlock()
		}
		s.emit(e)
	}
	s.mu.Lock()
	early := s.steering[id]
	delete(s.steering, id)
	s.mu.Unlock()
	if err == nil && res.Outcome == acpx.SteerInjected && early != "" {
		s.emit(&Event{Kind: EvSteerState, MessageID: id, Text: early})
	}
	return res.Outcome, err
}

var retryWaits = chatlog.RetryWaits

func retryable(msg string) bool { return chatlog.Retryable(msg) }

// runTurn sends one session/prompt and ends the turn when it answers. msgID is the prompt's message, turnID the
// message that opened the turn (they differ for a PromptSteer steer); gen is the prompt's promptGen: an answer to a
// prompt a later one superseded is dropped, the later one ends the turn.
func (s *Session) runTurn(c *agenthost.Host, agentSID, msgID, turnID string, gen int, content []acp.ContentBlock) {
	s.prepareAgyInference(c)
	superseded := func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.promptGen != gen
	}
	res, err := c.Conn.Prompt(context.Background(), acp.PromptRequest{SessionId: acp.SessionId(agentSID), MessageId: &msgID, Prompt: content})
	// 网络出错：等一会儿让 agent 从断的地方接着做（发一句「继续」，不进对话记录 —— 界面上是一行提示）。
	for attempt := 0; err != nil && attempt < len(retryWaits) && retryable(errText(err)) && !s.isShut() && !superseded(); attempt++ {
		wait := retryWaits[attempt]
		s.emit(&Event{Kind: EvNotice, Level: "retry", Until: now() + wait.Milliseconds(),
			Text: fmt.Sprintf(i18n.S("出错了：%s。%d 秒后自动重试（第 %d/%d 次），按停止可以取消。", "Error: %s — retrying in %ds (attempt %d/%d); press Stop to cancel."), oneLine(errText(err), 200), int(wait.Seconds()), attempt+1, len(retryWaits))})
		if !s.sleepUnlessCancelled(wait) || s.isShut() {
			break
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		c2, aerr := s.ensureAttached(ctx)
		cancel()
		if aerr != nil {
			err = aerr
			continue
		}
		c, agentSID = c2, s.agentSID()
		rid := uuid.NewString()
		res, err = c.Conn.Prompt(context.Background(), acp.PromptRequest{SessionId: acp.SessionId(agentSID), MessageId: &rid, Prompt: []acp.ContentBlock{
			acp.TextBlock(i18n.S("继续。上一次请求因为网络错误中断了，请从中断的地方接着做。", "Continue. The last request was cut off by a network error; pick up where it stopped.")),
		}})
	}
	ev := &Event{Kind: EvTurnEnd, MessageID: turnID}
	s.mu.Lock()
	if s.promptGen != gen {
		s.mu.Unlock()
		return
	}
	ev.DurationMs, ev.OutputTokens = now()-s.turnStarted, s.turnTokens
	s.mu.Unlock()
	if err != nil && s.isShut() {
		err, ev.StopReason = nil, "cancelled" // 人关了 pane、进程是我们杀的：和按停止一样
	} else if err != nil {
		ev.Error = errText(err)
		ev.StopReason = "error"
	} else {
		ev.StopReason = string(res.StopReason)
	}
	// 这一轮结束了，还挂着的审批 / 提问全部作废（agent 那边已经不等了）。
	s.mu.Lock()
	for id, p := range s.pending {
		close(p.ch)
		delete(s.pending, id)
	}
	s.running = false
	s.turnMsg = ""
	// Stopped with Escape: its turn_end already went out (or the turn was rolled back), this one would come twice
	stopped := s.stopTurn
	s.stopTurn = false
	// A stopped turn (Escape, the stop button, a closed pane) is quiet too: the person ended it, a "Done" for it is wrong
	s.quiet = stopped || ev.StopReason == "cancelled" || err == nil && clearOnly(s.events)
	go s.markSynced(10 * time.Second) // 这一轮是我们写的：记下文件现在多大（claude 在一轮之后还会补写标题之类，等一会儿再量）
	if err != nil {
		s.lastErr, s.lastLogin = ev.Error, acpx.LoginCommandOf(err)
	}
	next := s.autoNext && err == nil
	inferred := !next && !stopped && !s.shut && ev.StopReason == string(acp.StopReasonEndTurn) &&
		(len(s.inferOpen) > 0 || s.agyChildren)
	if !next && !inferred {
		s.inferOpen, s.agyChildren = nil, false
	}
	wake := s.autoWake
	s.autoNext, s.autoWake = false, nil
	// agent 自己又接着开了一轮（后台任务回来了）就等那一轮也跑完。出错了、人按了停止就不关了：人要看一眼 / 改主意了
	closeNow := s.closeAfter && !next && !inferred && err == nil && ev.StopReason != "cancelled"
	if !next && !inferred {
		s.closeAfter = false
	}
	if inferred {
		s.startInferredLocked()
	} else if next {
		s.running, s.auto = true, true
		s.turnStarted, s.turnTokens = now(), 0
		s.speed.start(s.turnStarted)
		s.turnMode = s.turnModeLocked()
		s.quiet = false
	}
	// A slash command held back while this turn ran goes next (deferred.go); after the agent's own turn if one follows
	var held *deferredMsg
	if !next && !inferred {
		held = s.popDeferredLocked()
	}
	s.mu.Unlock()
	if !stopped {
		s.emit(ev)
	}
	go s.autoTitle()
	if next || inferred {
		s.emit(&Event{Kind: EvTurnStart, Auto: true, Wake: wake})
	}
	s.flush(true)
	s.setStatus()
	s.h.saveIndex()
	if closeNow {
		go s.h.CloseUI(context.Background(), s.rec.ID)
	}
	if held != nil {
		go s.sendDeferred(held)
	}
}

// clearOnly: the turn at the end of evs did nothing but /clear — the clear notice, and not a word from the agent.
// Such a turn ends with nothing to read, so it isn't announced as done (Summary.Quiet). A stopped turn isn't either.
func clearOnly(evs []*Event) bool {
	cleared := false
	for i := len(evs) - 1; i >= 0; i-- {
		e := evs[i]
		switch {
		case e.Kind == EvTurnStart:
			return cleared
		case e.Kind == EvNotice && e.Level == "clear":
			cleared = true
		case e.Kind == EvUpdate:
			var u struct {
				SessionUpdate string `json:"sessionUpdate"`
			}
			if json.Unmarshal(e.Update, &u) == nil && u.SessionUpdate == "agent_message_chunk" {
				return false
			}
		}
	}
	return false
}

// agentError is an error an agent answered with, reading as what it says. The protocol's own reads as its JSON, which
// reached people where a start failed: the new-conversation page, a panel's card.
type agentError struct{ error }

func (e agentError) Error() string { return errText(e.error) }
func (e agentError) Unwrap() error { return e.error }

func errText(err error) string {
	var re *acp.RequestError
	if errors.As(err, &re) {
		if m, ok := re.Data.(map[string]any); ok {
			if msg, ok := m["message"].(string); ok && msg != "" {
				return msg
			}
			if msg, ok := m["error"].(string); ok && msg != "" {
				return msg
			}
		}
		if re.Message != "" {
			return re.Message
		}
	}
	return err.Error()
}

func (s *Session) touchTitle(content []acp.ContentBlock) {
	s.mu.Lock()
	if s.rec.Title != "" && !(s.rec.TitleStale && !s.rec.CustomTitle) {
		s.mu.Unlock()
		return
	}
	for _, b := range content {
		if b.Text == nil || injectedText(b.Text.Text) {
			continue
		}
		if t := strings.Join(strings.Fields(stripImageTokens(b.Text.Text)), " "); t != "" && commandIn(t) == "" {
			if utf8.RuneCountInString(t) > 60 {
				t = string([]rune(t)[:60]) + "…"
			}
			s.rec.Title, s.rec.TitleStale = t, false
			break
		}
	}
	s.mu.Unlock()
	s.h.broadcastSession(s)
	s.h.saveIndex()
}

func (s *Session) isShut() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.shut
}

// sleepUnlessCancelled：自动重试前的等待；人按了停止就提前返回 false。
func (s *Session) sleepUnlessCancelled(d time.Duration) bool {
	s.mu.Lock()
	s.retryCancel = make(chan struct{})
	ch := s.retryCancel
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.retryCancel = nil
		s.mu.Unlock()
	}()
	select {
	case <-time.After(d):
		return true
	case <-ch:
		return false
	}
}

func oneLine(t string, n int) string {
	t = strings.Join(strings.Fields(t), " ")
	if utf8.RuneCountInString(t) > n {
		t = string([]rune(t)[:n]) + "…"
	}
	return t
}

func (s *Session) Cancel(ctx context.Context) error {
	s.mu.Lock()
	if s.retryCancel != nil {
		close(s.retryCancel)
		s.retryCancel = nil
	}
	running := s.running
	sid := s.rec.AgentSessionID
	s.mu.Unlock()
	if !running {
		return nil
	}
	c, err := s.h.host(ctx, s.rec.Agent)
	if err != nil {
		return err
	}
	return c.Conn.Cancel(ctx, acp.CancelNotification{SessionId: acp.SessionId(sid)})
}

// firstLine: the message's first non-empty line of text, cut to n runes: what a message no person typed folds to.
func firstLine(content []acp.ContentBlock, n int) string {
	for _, b := range content {
		if b.Text == nil || injectedText(b.Text.Text) {
			continue
		}
		for _, l := range strings.Split(b.Text.Text, "\n") {
			if l = strings.TrimSpace(l); l != "" {
				if r := []rune(l); len(r) > n {
					return string(r[:n]) + "…"
				}
				return l
			}
		}
	}
	return ""
}
