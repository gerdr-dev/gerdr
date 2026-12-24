package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 64 << 10,
	// permessage-deflate：会话日志是 JSON，压完小好几倍。远程（中继 / 手机流量）打开大会话时，
	// 整份日志是一帧，不压的话慢网络上 15 秒写不完就被写期限掐断、重连再推，永远打不开。
	// 中继那段是字节隧道，压缩是浏览器和这里端到端协商的。
	EnableCompression: true,
	CheckOrigin: func(r *http.Request) bool {
		o := r.Header.Get("Origin")
		if o == "" {
			return true // 非浏览器客户端（有令牌就行）
		}
		u, err := url.Parse(o)
		return err == nil && u.Host == r.Host
	},
}

// ws：推会话列表 / 日志 / 布局 / 配置的变化。客户端发两种消息：{t:"watch", ids:[…], since:{id:seq}}、{t:"ping"}（回 {t:"pong"}）。
// Plus {t:"draft", id, draft:{text, sel, imgs, from}}: the unsent composer content, mirrored to the other devices (hub/draft.go).
// Plus {t:"cards", ids:[…]}: inbox cards the user clicked or closed in this window, passed on to every window and
// device as "cards_closed" so the same card doesn't stay up on the others (ui/src/lib/inbox.ts).
// wsCompressMin: messages smaller than this go out uncompressed (see write below).
const wsCompressMin = 4 << 10

// wsPart: a page that opens /ws?parts=1 gets a longer message in pieces of this size, {t:"part", s:"…", end:true on the
// last}: the JSON cut up, put together again by the page (lib/sync.ts). A browser says nothing of a message until all of
// it is in, and pongs wait behind it: a conversation's log of several MB took more than 25 s to reach a phone on a
// mobile network, so the page took the connection for dead and dropped it, and the next one started from nothing. Pieces
// also get the write deadline each, instead of one 30 s for everything.
const wsPart = 128 << 10

// cutParts cuts b into pieces of at most n bytes, never inside a character.
func cutParts(b []byte, n int) (out []string) {
	for len(b) > n {
		i := n
		for i > n-utf8.UTFMax && !utf8.RuneStart(b[i]) {
			i--
		}
		out = append(out, string(b[:i]))
		b = b[i:]
	}
	return append(out, string(b))
}

func (s *Server) ws(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	// 远程界面开着就一直有这条 /ws（走到这儿已经过了 remoteGuard，是配过对的设备）：按它算「有远程连着」
	remote := auth.FromRemote(r)
	if remote {
		defer s.trackRemote(r, func() { _ = conn.Close() })()
		if s.Awake != nil {
			defer s.Awake.Hold()()
		}
	}
	sub := s.Hub.Subscribe()
	defer s.Hub.Unsubscribe(sub)
	// Other computers' sessions: one upstream per host for this connection (hosts.go)
	hctx, hcancel := context.WithCancel(r.Context())
	defer hcancel()
	hw := s.openHostWS(hctx)
	done := make(chan struct{})
	pong := make(chan struct{}, 1)
	// 读期限：客户端 20 秒一次应用层 ping，浏览器对协议层 ping（下面 25 秒一次）也会自动回 pong，收到哪个都续上。
	// 70 秒什么都没收到就是死连接（手机换网、中继那头断了）：不设的话它一直挂在「正在连接」里、一直挡着睡眠。
	const readWait = 70 * time.Second
	_ = conn.SetReadDeadline(time.Now().Add(readWait))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(readWait)) })
	go func() {
		defer close(done)
		// 读这头断了（客户端关了 / 死了）就把整条连接关掉：写的那头可能正卡在一大帧日志上（写期限 30 秒），
		// 不关的话它要等写完或超时才发现，这期间重连上来的新连接和它叠在一起，「正在连接」里一台手机列好几条（踩过）。
		defer conn.Close()
		conn.SetReadLimit(1 << 20)
		for {
			_, b, err := conn.ReadMessage()
			if err != nil {
				return
			}
			_ = conn.SetReadDeadline(time.Now().Add(readWait))
			var m struct {
				T     string           `json:"t"`
				IDs   []string         `json:"ids"`
				Since map[string]int64 `json:"since"` // 会话 id → 前端已有日志的最后序号，接得上就只补后面的
				ID    string           `json:"id"`    // draft: which session
				Draft hub.Draft        `json:"draft"` // draft: text, selection, attachment refs, writer's client id
			}
			if json.Unmarshal(b, &m) != nil {
				continue
			}
			switch m.T {
			case "watch":
				ids, since := hw.watch(m.IDs, m.Since)
				s.Hub.Watch(sub, ids, since)
			case "draft":
				// The composer text, mirrored to every device looking at this session (hub/draft.go)
				if !hw.draft(m.ID, m.Draft) {
					s.Hub.SetDraft(m.ID, m.Draft)
				}
			case "cards":
				if n := len(m.IDs); n > 0 && n <= 200 {
					s.Hub.Broadcast("cards_closed", m.IDs)
				}
			case "ping":
				// 应用层心跳：浏览器读不到协议层的 ping/pong，只能靠这个判断连接是不是「假在线」。
				select {
				case pong <- struct{}{}:
				default:
				}
			}
		}
	}()
	// 写只在这一个 goroutine 里（gorilla 不许并发写），顺带每 25 秒 ping 一次。
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	var batch []any
	flush := time.NewTimer(time.Hour)
	flush.Stop()
	// 写失败（多半是写期限到了还没写完：远程慢、一帧太大）记一笔：连接断了界面只会显示「离线」，原因在这儿查
	send := func(b []byte) bool {
		start := time.Now()
		_ = conn.SetWriteDeadline(start.Add(30 * time.Second))
		// Compress only what's worth it: each compressed message takes a deflate writer of several hundred KB (from a
		// pool the GC keeps emptying), and most messages are a streamed chunk of a few hundred bytes that deflate
		// hardly shrinks. That was 13% of the service's allocations (pprof). Big frames (a log, a session list) still go compressed.
		conn.EnableWriteCompression(len(b) >= wsCompressMin)
		if err := conn.WriteMessage(websocket.TextMessage, b); err != nil {
			if s.Log != nil {
				s.Log.Info("ws write failed", "remote", auth.FromRemote(r), "bytes", len(b), "took", time.Since(start).Round(time.Millisecond), "err", err)
			}
			return false
		}
		return true
	}
	parts := r.URL.Query().Has("parts")
	write := func(v any) bool {
		b, err := json.Marshal(v)
		if err != nil {
			return false
		}
		if !parts || len(b) <= wsPart {
			return send(b)
		}
		pieces := cutParts(b, wsPart)
		for i, p := range pieces {
			select {
			case <-done:
				return false
			default:
			}
			b, err := json.Marshal(map[string]any{"t": "part", "s": p, "end": i == len(pieces)-1})
			if err != nil || !send(b) {
				return false
			}
		}
		return true
	}
	for {
		select {
		case <-done:
			return
		case m, ok := <-sub.C():
			if !ok {
				return
			}
			// 流式片段很碎：攒 30ms 一起发，一帧一个数组。
			batch = append(batch, m)
			if len(batch) == 1 {
				flush.Reset(30 * time.Millisecond)
			}
			if len(batch) >= 256 {
				if !write(batch) {
					return
				}
				batch = nil
			}
		case m := <-hw.C():
			batch = append(batch, m)
			if len(batch) == 1 {
				flush.Reset(30 * time.Millisecond)
			}
			if len(batch) >= 256 {
				if !write(batch) {
					return
				}
				batch = nil
			}
		case <-flush.C:
			if len(batch) > 0 {
				if !write(batch) {
					return
				}
				batch = nil
			}
		case <-pong:
			if !write([]map[string]string{{"t": "pong"}}) {
				return
			}
		case <-ping.C:
			// A remote /ws is checked again on every ping, not only when it opened: the device may have been revoked
			// from another place (the CLI, an offline edit), expired, or hit the hard re-verification limit while the
			// page stayed open. Closing it makes the page reconnect into the guard (pairing / re-verification).
			if remote && s.Remote != nil {
				if id := s.Remote.Auth.Authenticate(r); id == nil || s.reauthNeeded(id) {
					return
				}
			}
			_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if conn.WriteMessage(websocket.PingMessage, nil) != nil {
				return
			}
		}
	}
}
