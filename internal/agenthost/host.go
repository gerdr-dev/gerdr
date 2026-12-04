// Package agenthost 是 ACP 的 client 那一头：把一个 ACP agent 接上，替 hub 收发。
//
// 内置的两个适配器（claude / codex）走**进程内管道**：适配器照样是一个完整的 ACP agent
// （同一份代码也能 `gerdr acp claude` 跑成 stdio agent 给别的编辑器用），只是两头之间
// 不经过子进程，省掉一层进程和序列化之外的开销。外部 agent（gemini、opencode…）走 stdio。
package agenthost

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os/exec"
	"strings"
	"sync/atomic"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// Handler 是 hub 那一侧：收 agent 推来的东西。
type Handler interface {
	OnUpdate(n acp.SessionNotification)
	OnPermission(ctx context.Context, req acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error)
	OnAsk(ctx context.Context, req acpx.AskRequest) (acpx.AskResponse, error)
}

// InProcAgent 是内置适配器要实现的东西。
type InProcAgent interface {
	acp.Agent
	SetConn(*acp.AgentSideConnection)
	Close()
}

type Host struct {
	Conn *acp.ClientSideConnection
	Info acp.InitializeResponse
	stop func()
}

func (h *Host) Close() {
	if h.stop != nil {
		h.stop()
	}
}

// Steering 报告对方认不认 `_session/steering`。
func (h *Host) Steering() bool {
	s, ok := h.Info.Meta["steering"].(map[string]any)
	return ok && s["supported"] == true
}

// PromptSteer reports whether the agent takes a second session/prompt while one runs as a steer: Antigravity's
// `agy acp` (changelog 1.5: "steering a running turn by sending another prompt"; measured 1.5.24). The running
// prompt answers end_turn at once without stopping anything (a running command goes on), and the new one carries the
// turn on: the model reads the message after its current step (a reply being written is finished first). It isn't
// in the initialize response, so it is recognised by name, as prepareAgyInference does.
func (h *Host) PromptSteer() bool {
	return h.Info.AgentInfo != nil && h.Info.AgentInfo.Name == "Antigravity ACP Server"
}

// SteerActiveOnly reports whether a steer is guaranteed to require an active turn, even if it just ended.
func (h *Host) SteerActiveOnly() bool {
	s, ok := h.Info.Meta["steering"].(map[string]any)
	return ok && s["activeOnly"] == true
}

// SteerRewind reports whether a steer can be rewound on its own. Codex can't: a steer joins the running
// turn and thread/revert only cuts whole turns.
func (h *Host) SteerRewind() bool {
	s, ok := h.Info.Meta["steering"].(map[string]any)
	return ok && s["rewind"] == true
}

// SteerCommands reports whether a slash command sent mid-turn can go in as a steer: the agent runs it itself at the
// right time (Claude Code holds it until the turn ends). Otherwise the hub holds it back and sends it as a turn of
// its own once the running one ends (hub/deferred.go): to the others a steer is just text for the model.
func (h *Host) SteerCommands() bool {
	s, ok := h.Info.Meta["steering"].(map[string]any)
	return ok && s["commands"] == true
}

func StartInProc(ctx context.Context, agent InProcAgent, handler Handler, log *slog.Logger) (*Host, error) {
	c2aR, c2aW := io.Pipe()
	a2cR, a2cW := io.Pipe()
	in := &lineWatch{r: c2aR}
	aconn := acp.NewAgentSideConnection(agent, a2cW, in)
	aconn.SetLogger(log)
	agent.SetConn(aconn)
	cconn := acp.NewClientSideConnection(&client{h: handler}, c2aW, a2cR)
	cconn.SetLogger(log)
	h := &Host{Conn: cconn, stop: func() {
		agent.Close()
		_ = c2aW.Close()
		_ = a2cW.Close()
	}}
	// When one side stops reading, the other must find out. io.Pipe has no buffer: once the agent side gives up (its
	// reader refuses a line over the SDK's 10MB, as a prompt with a 13MB photo did on 2026-11-22), the hub's write of
	// the rest of that line blocks for ever, every later write (a cancel, Escape) queues behind it, and the turn spins
	// with no way to stop it. Closing both pipes with the cause makes those writes and the pending requests fail at
	// once; the hub then sees Conn.Done and starts a fresh agent for the next turn (Hub.host).
	go func() {
		var cause error
		select {
		case <-aconn.Done():
			cause = errors.New(i18n.S("agent 的连接断了", "the agent's connection closed"))
			if in.long() {
				cause = errors.New(i18n.S("消息太大（超过 10MB，多半是图片太大），agent 断开了连接", "the message was too large (over 10MB, likely an image), and the agent dropped the connection"))
			}
		case <-cconn.Done():
			cause = errors.New(i18n.S("连接断了", "the connection closed"))
		}
		// The reading ends only: a writer blocked on a pipe gets the error its reader was closed with, while a closed
		// writer end would hand it a bare io.ErrClosedPipe instead of the cause. Host.Close closes the writers.
		_ = c2aR.CloseWithError(cause)
		_ = a2cR.CloseWithError(cause)
		log.Warn("in-process agent connection closed", "cause", cause)
	}()
	if err := h.initialize(ctx); err != nil {
		h.Close()
		return nil, err
	}
	return h, nil
}

// StartProcess starts an external ACP agent over stdio. env (K=V) goes on top of the child environment: it is how
// Settings → Agents points one at another account or config (e.g. OPENCODE_CONFIG, PI_CODING_AGENT_DIR, an API key).
func StartProcess(ctx context.Context, argv []string, env []string, cwd string, handler Handler, log *slog.Logger) (*Host, error) {
	if len(argv) == 0 {
		return nil, errors.New("empty command")
	}
	sysenv.AdoptLoginPath()
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = cwd
	cmd.Env = sysenv.ChildEnv(env...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = &stderrLog{log: log}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", strings.Join(argv, " "), err)
	}
	cconn := acp.NewClientSideConnection(&client{h: handler}, stdin, stdout)
	cconn.SetLogger(log)
	h := &Host{Conn: cconn, stop: func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	}}
	go func() { _ = cmd.Wait() }()
	if err := h.initialize(ctx); err != nil {
		h.Close()
		return nil, err
	}
	return h, nil
}

func (h *Host) initialize(ctx context.Context) error {
	res, err := h.Conn.Initialize(ctx, acp.InitializeRequest{
		ProtocolVersion: acp.ProtocolVersionNumber,
		ClientInfo:      &acp.Implementation{Name: "gerdr", Version: "1"},
		ClientCapabilities: acp.ClientCapabilities{
			Meta: acpx.Meta(map[string]any{"ask": true}),
		},
	})
	if err != nil {
		return fmt.Errorf("initialize: %w", err)
	}
	h.Info = res
	return nil
}

type stderrLog struct{ log *slog.Logger }

func (w *stderrLog) Write(p []byte) (int, error) {
	if s := strings.TrimSpace(string(p)); s != "" {
		w.log.Debug("agent stderr", "line", s)
	}
	return len(p), nil
}

// client 实现 acp.Client。gerdr 不声明 fs / terminal 能力，agent 自己读写文件、自己跑命令。
type client struct{ h Handler }

func (c *client) ReadTextFile(ctx context.Context, p acp.ReadTextFileRequest) (acp.ReadTextFileResponse, error) {
	return acp.ReadTextFileResponse{}, acp.NewMethodNotFound("fs/read_text_file")
}
func (c *client) WriteTextFile(ctx context.Context, p acp.WriteTextFileRequest) (acp.WriteTextFileResponse, error) {
	return acp.WriteTextFileResponse{}, acp.NewMethodNotFound("fs/write_text_file")
}
func (c *client) RequestPermission(ctx context.Context, p acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	return c.h.OnPermission(ctx, p)
}
func (c *client) SessionUpdate(ctx context.Context, n acp.SessionNotification) error {
	c.h.OnUpdate(n)
	return nil
}
func (c *client) CreateTerminal(ctx context.Context, p acp.CreateTerminalRequest) (acp.CreateTerminalResponse, error) {
	return acp.CreateTerminalResponse{}, acp.NewMethodNotFound("terminal/create")
}
func (c *client) KillTerminal(ctx context.Context, p acp.KillTerminalRequest) (acp.KillTerminalResponse, error) {
	return acp.KillTerminalResponse{}, acp.NewMethodNotFound("terminal/kill")
}
func (c *client) TerminalOutput(ctx context.Context, p acp.TerminalOutputRequest) (acp.TerminalOutputResponse, error) {
	return acp.TerminalOutputResponse{}, acp.NewMethodNotFound("terminal/output")
}
func (c *client) ReleaseTerminal(ctx context.Context, p acp.ReleaseTerminalRequest) (acp.ReleaseTerminalResponse, error) {
	return acp.ReleaseTerminalResponse{}, acp.NewMethodNotFound("terminal/release")
}
func (c *client) WaitForTerminalExit(ctx context.Context, p acp.WaitForTerminalExitRequest) (acp.WaitForTerminalExitResponse, error) {
	return acp.WaitForTerminalExitResponse{}, acp.NewMethodNotFound("terminal/wait_for_exit")
}

func (c *client) HandleExtensionMethod(ctx context.Context, method string, params json.RawMessage) (any, error) {
	if method == acpx.MethodAsk {
		var req acpx.AskRequest
		if err := json.Unmarshal(params, &req); err != nil {
			return nil, acp.NewInvalidParams(err.Error())
		}
		return c.h.OnAsk(ctx, req)
	}
	return nil, acp.NewMethodNotFound(method)
}

// Call 调一个扩展方法并解出结果。
func Call[T any](ctx context.Context, h *Host, method string, params any) (T, error) {
	var out T
	raw, err := h.Conn.CallExtension(ctx, method, params)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(raw, &out)
	return out, err
}

// maxLine is the longest line acp-go-sdk reads (connection.go receive: maxBufSize, v0.13.5); a longer one closes the
// connection with bufio.ErrTooLong, which the SDK doesn't hand out.
const maxLine = 10 << 20

// lineWatch counts the bytes of the line being read, so a connection that closes mid-line can be told apart: the
// SDK only logs why.
type lineWatch struct {
	r   io.Reader
	cur atomic.Int64 // bytes since the last newline
}

func (w *lineWatch) Read(p []byte) (int, error) {
	n, err := w.r.Read(p)
	if n > 0 {
		if i := bytes.LastIndexByte(p[:n], '\n'); i >= 0 {
			w.cur.Store(int64(n - i - 1))
		} else {
			w.cur.Add(int64(n))
		}
	}
	return n, err
}

func (w *lineWatch) long() bool { return w.cur.Load() >= maxLine }
