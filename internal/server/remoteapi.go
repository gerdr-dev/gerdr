package server

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	qrcode "github.com/skip2/go-qrcode"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/lan"
	"github.com/gerdr-dev/gerdr/internal/portproxy"
	"github.com/gerdr-dev/gerdr/internal/remote"
	"github.com/gerdr-dev/gerdr/internal/tailscale"
)

// 远程访问那条路（云端中继进来的请求）。设计见 docs/dev/REMOTE.md，要点三条：
//
//   - **两条路两套凭据**。本机口认 ~/.gerdr/token（mac App、`gerdr session`、agent 都靠它）；远程口
//     **一律不认它**，只认配对码 / passkey 换来的设备 cookie。令牌文件是 agent 读得到的明文，
//     被 prompt injection 读走是日常风险 —— 它要是在远程也好使，读走就等于整个互联网上的一个 shell。
//   - **没认证的远程请求只拿得到配对页**（pairpage.html，自带的一页，不是 React 界面）。界面源码、
//     esm 代理（会往磁盘里缓存任意 npm 包）、插件，一个字节都不给没配过对的人。
//   - **配对码只在本机出**（/api/remote/pair-code 远程一律 403）：它造的是一份不随创造者一起被撤销的
//     凭据，远程能出码的话，手机被人拿去一次就能留下一台你踢不掉的设备。

// RemoteHandler 盖上「从远程进来的」的章。只给隧道上那个 http.Server 用 —— 判据是**落在哪个
// 监听上**，不是源 IP 或 Host（见 auth.FromRemote）。
func RemoteHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, auth.MarkRemote(r))
	})
}

// remotePublic：没认证也能调的口 —— 配对页自己得能加载和提交。
func remotePublic(r *http.Request) bool {
	switch r.URL.Path {
	case "/api/remote/whoami", "/api/remote/pair",
		"/api/remote/passkey/login/begin", "/api/remote/passkey/login/finish",
		// 安卓 App：系统来取 assetlinks 时不带凭据；device flow 的发起和轮询是在拿凭据之前（appapi.go）
		"/.well-known/assetlinks.json", "/api/remote/cli/start", "/api/remote/cli/poll",
		// App key (appkey.go): re-verifying is exactly when a device can reach nothing else; the cookie still
		// identifies it, and the signature is what lets it back in
		"/api/remote/appkey/challenge", "/api/remote/appkey/verify":
		return true
	}
	// A file link for the system browser (filelink.go): the token in the path is the credential
	return strings.HasPrefix(r.URL.Path, "/f/")
}

// remoteGuard 代替 guard 里令牌那一段。走到这儿的请求一定来自隧道。
func (s *Server) remoteGuard(w http.ResponseWriter, r *http.Request, next http.Handler) {
	rm := s.Remote
	if rm == nil {
		http.NotFound(w, r)
		return
	}
	cfg := rm.Config()
	// The peer port (remote/peerport.go) is reached without a domain: by another Gerdr, or by the phone App under a
	// name of its own (docs/dev/MULTIHOST.md "Phones without a domain"). Both pin its self-signed certificate. So no
	// "remote access on" requirement and no Host whitelist there: the whitelist stops DNS rebinding, and a browser
	// can't get through TLS to a certificate it doesn't trust, so it can't be rebound onto this port. Everything
	// else below (pairing, device cookies, re-verification, local-only routes) holds as on the relay path.
	pinned := auth.FromPeerPort(r)
	if !pinned && !cfg.Enabled() {
		http.NotFound(w, r)
		return
	}
	// Host 白名单：DNS rebinding 的防线。隧道那头只该有一个名字（中继按 SNI 转过来的就是它）。
	// A direct address may carry a port (config.Remote.PublicHost): that exact host:port is fine too
	if !pinned && !sameHost(r.Host, cfg.Host) && !strings.EqualFold(r.Host, cfg.PublicHost()) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusMisdirectedRequest)
		_, _ = w.Write([]byte(i18n.S("Host 不对：这里只服务 ", "Wrong host: this only serves ") + cfg.PublicHost() + "\n"))
		return
	}
	// 写接口一律要自定义头（跨站页面发不出来：要 CORS 预检，而我们不答），外加 Origin 同源。
	// cookie 是浏览器自动带的，SameSite=Strict 之外再叠这两道。配对 / passkey 登录也算：
	// 跨站页面替你提交一个配对码，就能把**它的**设备配进来。
	if r.Method != http.MethodGet && r.Method != http.MethodHead && (r.Header.Get("X-Gerdr") != "1" || !originOK(r)) {
		httpError(w, http.StatusForbidden, i18n.S("跨站请求被拒", "Cross-site request refused"))
		return
	}
	p := r.URL.Path
	// 本机专用的口：令牌换 cookie、出配对码、解熔断。远程连 404 都不给区分。
	// 证书配置里有 DNS 服务商的密钥，也只在本机改；连接 / 移除远程访问同理（远程移除 = 把自己锁在门外）。
	if localOnlyPath(p) {
		httpError(w, http.StatusForbidden, i18n.S("这个操作只能在跑 Gerdr 的那台机器上做", "This can only be done on the computer running Gerdr"))
		return
	}
	if r.Method == http.MethodGet && r.URL.Query().Get("pair") != "" && !strings.HasPrefix(p, "/api/") {
		s.enterPair(w, r)
		return
	}
	if r.Method == http.MethodGet && r.URL.Query().Get("handoff") != "" && !strings.HasPrefix(p, "/api/") {
		s.enterHandoff(w, r)
		return
	}
	if remotePublic(r) {
		next.ServeHTTP(w, r)
		return
	}
	id := rm.Auth.Authenticate(r)
	need := ""
	if id == nil {
		need = "pair"
	} else if s.reauthNeeded(id) {
		need = "passkey"
	}
	if need != "" {
		// /_port/<port> is a page (a link into a port subdomain, portapi.go): the pairing page, which comes back to it
		if strings.HasPrefix(p, "/api/") || p == "/ws" || (strings.HasPrefix(p, "/_") && !strings.HasPrefix(p, portproxy.EntryPath)) || (path0Ext(p) && !strings.HasSuffix(p, ".html")) {
			// need 让前端区分「没配对」和「配过但要重新验一次」：一个要配对码，一个只要点一下 Face ID
			msg := i18n.S("这台设备还没配对", "This device isn't paired yet")
			if need == "passkey" {
				msg = i18n.S("这台设备要重新验证一次", "This device needs to be verified again")
			}
			writeJSONStatus(w, http.StatusUnauthorized, map[string]any{"error": msg, "need": need})
			return
		}
		s.servePairPage(w, r)
		return
	}
	next.ServeHTTP(w, r)
}

// localOnlyPath: what only the computer itself may do, never anything that came in remotely.
func localOnlyPath(p string) bool {
	return p == "/auth" || p == "/api/auth/code" || p == "/api/remote/pair-code" || p == "/api/remote/unlock" || p == "/api/remote/cert" || p == "/api/remote/cert/caa" || p == "/api/remote/dns/host" || p == "/api/remote/tailscale" ||
		p == "/api/remote/connect" || p == "/api/remote/disconnect" || p == "/api/remote/reload" || p == "/api/service" || p == "/api/restarting" || p == "/api/awake/lid-setup" || p == "/api/screen/request-access" ||
		p == "/api/remote/stepup/pending" || strings.HasPrefix(p, "/api/remote/stepup/approve/") || p == "/api/remote/peer-relay" ||
		p == "/api/connect" || strings.HasPrefix(p, "/api/connect/")
}

func path0Ext(p string) bool {
	i := strings.LastIndexByte(p, '/')
	return strings.Contains(p[i+1:], ".")
}

func sameHost(reqHost, want string) bool {
	h := reqHost
	if x, port, err := net.SplitHostPort(reqHost); err == nil {
		if port != "443" {
			return false
		}
		h = x
	}
	return strings.EqualFold(strings.TrimSuffix(h, "."), want)
}

// originOK：带了 Origin 就必须同源。浏览器在跨源请求和 WebSocket 握手上一定会带这个头。
func originOK(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && strings.EqualFold(u.Host, r.Host)
}

// enterPair：扫码进来的 `/?pair=CODE` —— 换成 cookie，然后 302 把码从地址栏里抹掉
// （浏览器历史、书签同步、截图都不再是泄露渠道）。
func (s *Server) enterPair(w http.ResponseWriter, r *http.Request) {
	rm := s.Remote
	q := r.URL.Query()
	code := q.Get("pair")
	q.Del("pair")
	// 已经有设备凭据了就什么都不做，只把 URL 洗干净 —— 否则同一个链接每打开一次就多一台设备
	if rm.Auth.Authenticate(r) == nil {
		release, ok := s.gateCheck(w, r)
		if !ok {
			return
		}
		defer release()
		ip := auth.ClientIP(r)
		if _, token, err := rm.Auth.Redeem(code, r.UserAgent(), ip); err != nil {
			rm.Gate.Fail(ip)
			q.Set("e", "code") // 配对页据此说一句「码不对或者过期了」
		} else {
			rm.Gate.Reset(ip)
			rm.Auth.IssueCookie(w, token)
		}
	}
	// 只回到根路径：把 r.URL.Path 原样回填进 Location 的话，`//evil.com?pair=x` 就是一个开放重定向
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, (&url.URL{Path: "/", RawQuery: q.Encode()}).String(), http.StatusFound)
}

// enterHandoff: another browser on the phone opening a link the App minted (auth/handoff.go). The token becomes a
// device cookie for this browser, then the URL is washed and Settings → Remote access opens (where the person was
// going: adding a passkey). A browser already signed in keeps its own device and the link is left unused.
func (s *Server) enterHandoff(w http.ResponseWriter, r *http.Request) {
	rm := s.Remote
	q := url.Values{"settings": {"remote"}}
	if rm.Auth.Authenticate(r) == nil {
		release, ok := s.gateCheck(w, r)
		if !ok {
			return
		}
		defer release()
		ip := auth.ClientIP(r)
		if _, token, err := rm.Auth.RedeemHandoff(r.URL.Query().Get("handoff"), r.UserAgent(), ip); err != nil {
			rm.Gate.Fail(ip)
			q = url.Values{"e": {"handoff"}}
		} else {
			rm.Gate.Reset(ip)
			rm.Auth.IssueCookie(w, token)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, (&url.URL{Path: "/", RawQuery: q.Encode()}).String(), http.StatusFound)
}

// gateCheck 在每次猜凭据之前过一下闸：熔断 / 封锁中直接 429；同一个 IP 已经有一次在验、或者全局在验的满了，
// 也 429（并发请求绕过退避的那个洞，见 auth.Gate.Enter）；否则先睡一会儿（拖慢在线猜解）。
// 放行时返回 release，验完（成功失败都一样）要调。
func (s *Server) gateCheck(w http.ResponseWriter, r *http.Request) (release func(), ok bool) {
	g := s.Remote.Gate
	loc := i18n.ForRequest(r) // mostly shown on the pairing page
	locked := func() bool {
		if !g.Locked() {
			return false
		}
		writeJSONStatus(w, http.StatusTooManyRequests, map[string]any{"error": loc.S("失败次数太多，已暂停接受新设备。在跑 Gerdr 的机器上执行 gerdr remote unlock", "Too many failed attempts; new devices are paused. Run gerdr remote unlock on the computer running Gerdr")})
		return true
	}
	busy := func() {
		w.Header().Set("Retry-After", "2")
		writeJSONStatus(w, http.StatusTooManyRequests, map[string]any{"error": loc.S("太快了，等一下再试", "Too fast; wait a moment and try again")})
	}
	if locked() {
		return nil, false
	}
	ip := auth.ClientIP(r)
	if !g.Enter(ip) {
		busy()
		return nil, false
	}
	delay, blocked, retry := g.Check(ip)
	if blocked {
		g.Leave(ip)
		w.Header().Set("Retry-After", itoa(int(retry.Seconds())+1))
		writeJSONStatus(w, http.StatusTooManyRequests, map[string]any{"error": fmt.Sprintf(loc.S("试错太多次了，%s 后再试", "Too many wrong tries; try again in %s"), retry.Round(time.Minute).String())})
		return nil, false
	}
	if delay > 0 {
		time.Sleep(delay)
	}
	// 睡的这一会儿别人可能已经把全局熔断打跳了
	if locked() {
		g.Leave(ip)
		return nil, false
	}
	if !g.Slot() {
		g.Leave(ip)
		busy()
		return nil, false
	}
	return func() { g.Unslot(); g.Leave(ip) }, true
}

//go:embed pairpage.html
var pairPage string

// The page in each language: a text stands in it as {{中文||English}}. In the reader's, not this computer's: whoever
// sees this page has no other way to pick one.
var pairPages = func() map[i18n.Locale]string {
	text := regexp.MustCompile(`\{\{([^{}]*)\|\|([^{}]*)\}\}`)
	return map[i18n.Locale]string{i18n.ZH: text.ReplaceAllString(pairPage, "$1"), i18n.EN: text.ReplaceAllString(pairPage, "$2")}
}()

func (s *Server) servePairPage(w http.ResponseWriter, r *http.Request) {
	nonce := newNonce()
	w.Header().Set("Content-Security-Policy", cspWith("'nonce-"+nonce+"'"))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(strings.ReplaceAll(pairPages[i18n.ForRequest(r)], "{{NONCE}}", nonce)))
}

/* ------------------------------------------------------------------ /api/remote/* */

func (s *Server) remoteRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/remote/whoami", s.remoteWhoami)
	mux.HandleFunc("POST /api/remote/pair", s.remotePair)
	mux.HandleFunc("GET /api/remote/status", func(w http.ResponseWriter, r *http.Request) {
		st := s.Remote.Status()
		out := map[string]any{"status": st, "remote": auth.FromRemote(r)}
		if !auth.FromRemote(r) {
			out["peerRelay"] = s.Remote.PeerRelay()
		}
		writeJSON(w, out)
	})
	// The peer port through a dialhome relay, no domain (remote/peerrelay.go). Local only (localOnlyPath).
	mux.HandleFunc("POST /api/remote/peer-relay", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			RelayURL string `json:"relayURL"`
			Host     string `json:"host"`
			Invite   string `json:"invite"`
			Addr     string `json:"addr"` // the relay's TLS port, when not <relay host>:443
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if err := s.Remote.ConnectPeerRelay(ctx, b.RelayURL, b.Host, b.Invite, b.Addr); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, s.Remote.PeerRelay())
	})
	mux.HandleFunc("DELETE /api/remote/peer-relay", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Remote.DisconnectPeerRelay(); err != nil {
			httpError(w, 500, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// A one-time link that signs another browser on this phone in as this device (auth/handoff.go): the iOS App
	// opens Safari with it to add a passkey there. Remote side only, for a signed-in device (the guard checked).
	mux.HandleFunc("POST /api/remote/handoff", func(w http.ResponseWriter, r *http.Request) {
		rm := s.Remote
		id := rm.Auth.Authenticate(r)
		if !auth.FromRemote(r) || id == nil {
			httpError(w, http.StatusConflict, i18n.S("只有远程打开的设备能用", "Only a device opened remotely can use this"))
			return
		}
		tok, err := rm.Auth.MintHandoff(id.Device.ID)
		if err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, map[string]any{"url": rm.URL() + "/?handoff=" + tok})
	})
	// 出配对码：本机专用（remoteGuard 在远程那一侧已经拦了）。
	mux.HandleFunc("POST /api/remote/pair-code", func(w http.ResponseWriter, r *http.Request) {
		rm := s.Remote
		var b struct {
			Peer bool `json:"peer"` // for another Gerdr to control this one (docs/dev/MULTIHOST.md)
			// TTLMinutes: the device it pairs is only lent, for this long (auth.MintCodeFor); 0 = a device like any other
			TTLMinutes int `json:"ttlMinutes"`
			// Replace: a code this dialog minted before (another validity was picked): voided
			Replace string `json:"replace"`
			// Drop: only void Replace, mint nothing (the dialog was closed: its code stops working at once, and
			// discovery stops answering)
			Drop bool `json:"drop"`
		}
		_ = decode(r, &b)
		if b.Replace != "" {
			rm.Auth.DropCode(b.Replace)
		}
		if b.Drop {
			writeJSON(w, map[string]any{"ok": true})
			return
		}
		ttl := time.Duration(max(b.TTLMinutes, 0)) * time.Minute
		if b.Peer {
			// Needs no remote access: the console comes in on the peer port (remote/peerport.go), pinning its
			// certificate from this invite
			inv, err := rm.PeerInviteInfo()
			if err != nil {
				httpError(w, http.StatusConflict, err.Error())
				return
			}
			// Typeable too: a console that found this computer under "Nearby computers" proves it knows the code
			// (remote/discover.go)
			code, exp := rm.Auth.MintPeerCodeFor(inv.FP)
			// One string to paste into the console's "Add a computer": addresses, certificate and code together
			// lanOnly: nothing in the invite reaches this computer from another network (no relay, no tailnet
			// address, no remote access address), so the dialog says the copied string only works on this network
			lanOnly := inv.Relay == "" && inv.Remote == "" && len(lan.TailnetAddrs()) == 0 && len(rm.Config().PeerAddrs) == 0
			writeJSON(w, map[string]any{"code": code, "expires": exp, "url": inv.String(code), "addrs": inv.Addrs, "name": inv.Name, "remote": inv.Remote, "relay": inv.Relay, "lanOnly": lanOnly})
			return
		}
		qr := func(u string) string {
			if png, err := qrcode.Encode(u, qrcode.Medium, 320); err == nil {
				return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
			}
			return ""
		}
		// The phone App's link (the peer port, no domain needed: docs/dev/MULTIHOST.md "Phones without a domain").
		// Without remote access it is the only way in, so it becomes url / qr too.
		inv, ierr := rm.PeerInviteInfo()
		if !rm.Config().Enabled() {
			if ierr != nil {
				httpError(w, http.StatusConflict, ierr.Error())
				return
			}
			code, exp := rm.Auth.MintCodeFor(ttl)
			app := inv.AppLink(code)
			// lanOnly: no Connect, relay, or tailnet address in the link, so a phone reaches it only on this network
			lanOnly := inv.Connect == "" && inv.Relay == "" && len(lan.TailnetAddrs()) == 0 && len(rm.Config().PeerAddrs) == 0
			writeJSON(w, map[string]any{"code": code, "expires": exp, "url": app, "qr": qr(app), "appOnly": true, "appUrl": app, "lanOnly": lanOnly})
			return
		}
		// With a domain the App takes the domain's link too: it reaches the computer from anywhere through it (and
		// goes over the LAN at home on its own), where the peer port link only works where its addresses do. Measured:
		// a phone on mobile data scanning the peer port link of a computer with a domain but no relay couldn't connect.
		code, exp := rm.Auth.MintCodeFor(ttl)
		u := rm.PairURL(code)
		writeJSON(w, map[string]any{"code": code, "expires": exp, "url": u, "qr": qr(u), "appUrl": u, "appQr": qr(u)})
	})
	// 证书来源（DNS 服务商 + 凭据，或者两个文件）：读的时候凭据只给名字；改了不用重启，远程那条路当场重来。
	mux.HandleFunc("GET /api/remote/cert", func(w http.ResponseWriter, r *http.Request) {
		c, err := s.Remote.CertConfig()
		if err != nil {
			httpError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, c)
	})
	mux.HandleFunc("POST /api/remote/cert", func(w http.ResponseWriter, r *http.Request) {
		var in remote.CertInput
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := s.Remote.SaveCert(in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// CAA through the DNS provider's API: GET checks whether the record is missing (the settings page only nags
	// then), POST adds it. Local only: both spend the stored DNS credentials.
	caa := func(apply bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			missing, err := s.Remote.CAA(r.Context(), apply)
			if err != nil {
				httpError(w, http.StatusBadRequest, err.Error())
				return
			}
			writeJSON(w, map[string]any{"missing": missing})
		}
	}
	mux.HandleFunc("GET /api/remote/cert/caa", caa(false))
	mux.HandleFunc("POST /api/remote/cert/caa", caa(true))
	// The host's A record pointing at the relay: GET compares, POST writes it through the DNS provider. Local only,
	// like CAA (it spends the DNS credentials, and the remote side reaching the page already proves it resolves).
	hostRecord := func(apply bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			h, err := s.Remote.HostRecord(r.Context(), apply)
			if err != nil {
				httpError(w, http.StatusBadRequest, err.Error())
				return
			}
			writeJSON(w, h)
		}
	}
	mux.HandleFunc("GET /api/remote/dns/host", hostRecord(false))
	mux.HandleFunc("POST /api/remote/dns/host", hostRecord(true))
	// Whether this machine can use Tailscale for remote access (its tailnet name, or why not): the connect form
	// offers it first when it can. Local only like connect itself.
	tsInfo := func(w http.ResponseWriter, r *http.Request) {
		bin, socket := s.Remote.TailscaleManual()
		writeJSON(w, map[string]any{"info": tailscale.Detect(r.Context()), "bin": bin, "socket": socket})
	}
	mux.HandleFunc("GET /api/remote/tailscale", tsInfo)
	// The CLI path / tailscaled socket set by hand (empty = find them), then the same answer as GET
	mux.HandleFunc("POST /api/remote/tailscale", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Bin, Socket string }
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := s.Remote.SetTailscaleManual(in.Bin, in.Socket); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		tsInfo(w, r)
	})
	// 连接 / 移除 / 重读配置：都只在本机（remoteGuard 拦了远程那一侧），改完当场生效、不用重启。
	mux.HandleFunc("POST /api/remote/connect", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			RelayURL, Host, Invite string
			// Direct: direct access on the LAN port instead of the relay; URLPort is the port in the address
			Direct  bool
			URLPort int
			// Tailscale: direct access on this machine's tailnet name with Tailscale's certificate (Host is ignored)
			Tailscale bool
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		connect := func() error { return s.Remote.Connect(ctx, in.RelayURL, in.Host, in.Invite) }
		if in.Direct {
			connect = func() error { return s.Remote.ConnectDirect(in.Host, in.URLPort) }
		}
		if in.Tailscale {
			connect = func() error { _, err := s.Remote.ConnectTailscale(ctx); return err }
		}
		if err := connect(); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/remote/disconnect", func(w http.ResponseWriter, r *http.Request) {
		n, keys, err := s.Remote.Disconnect()
		if err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, map[string]any{"revoked": n, "passkeys": keys})
	})
	mux.HandleFunc("POST /api/remote/reload", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Remote.Reload(); err != nil {
			httpError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/remote/unlock", func(w http.ResponseWriter, r *http.Request) {
		s.Remote.Gate.Unlock()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/remote/logout", func(w http.ResponseWriter, r *http.Request) {
		// 退出就是撤销这台设备，不留半截凭据。本机那一侧没有设备可退。
		if id := s.Remote.Auth.Authenticate(r); id != nil && auth.FromRemote(r) {
			s.Remote.Auth.Revoke(id.Device.ID)
			s.Remote.Auth.ClearCookie(w)
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/remote/connections", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, s.remoteConns.list())
	})
	mux.HandleFunc("GET /api/remote/devices", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"devices": s.Remote.Auth.Devices(), "me": s.myDevice(r)})
	})
	mux.HandleFunc("DELETE /api/remote/devices", func(w http.ResponseWriter, r *http.Request) {
		// passkey 一起清：只清设备的话，任何一把还留着的 passkey 都能立刻换回一份新凭据
		// （passkey 登录那条口按设计不要求认证）—— 见 auth.RevokeEverything。
		n, keys := auth.RevokeEverything(s.Remote.Auth, s.Remote.Passkeys)
		s.kickDevice("") // their open pages too, not only their next request
		if auth.FromRemote(r) {
			s.Remote.Auth.ClearCookie(w) // 包括自己
		}
		writeJSON(w, map[string]any{"revoked": n, "passkeys": keys})
	})
	mux.HandleFunc("DELETE /api/remote/devices/{id}", func(w http.ResponseWriter, r *http.Request) {
		// Its passkeys go with it (auth.RevokeDevice): one left behind would sign it straight back in
		label, keys, ok := auth.RevokeDevice(s.Remote.Auth, s.Remote.Passkeys, r.PathValue("id"))
		if !ok {
			httpError(w, 404, i18n.S("没有这台设备", "No such device"))
			return
		}
		s.kickDevice(r.PathValue("id"))
		if s.myDevice(r) == r.PathValue("id") {
			s.Remote.Auth.ClearCookie(w)
		}
		writeJSON(w, map[string]any{"revoked": 1, "label": label, "passkeys": keys})
	})
	// Make a device re-verify on its next request without kicking it (auth.RequireReverify). Allowed from remote
	// like revoke, which it is a milder form of.
	mux.HandleFunc("POST /api/remote/devices/{id}/reverify", func(w http.ResponseWriter, r *http.Request) {
		label, ok := s.Remote.Auth.RequireReverify(r.PathValue("id"))
		if !ok {
			httpError(w, 404, i18n.S("没有这台设备", "No such device"))
			return
		}
		s.kickDevice(r.PathValue("id")) // so the prompt comes now, not at its next request
		// appKey: the device can re-verify with its own Face ID / fingerprint key even with no passkey registered
		appKey := false
		for _, d := range s.Remote.Auth.Devices() {
			if d.ID == r.PathValue("id") {
				appKey = d.AppKey != nil
			}
		}
		writeJSON(w, map[string]any{"label": label, "passkeys": s.Remote.Passkeys.Count(), "appKey": appKey})
	})
	// The person's own name for a device (auth.Device.Note); empty clears it.
	mux.HandleFunc("PUT /api/remote/devices/{id}/note", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Note string }
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		label, ok := s.Remote.Auth.SetNote(r.PathValue("id"), in.Note)
		if !ok {
			httpError(w, 404, i18n.S("没有这台设备", "No such device"))
			return
		}
		writeJSON(w, map[string]any{"label": label})
	})
	mux.HandleFunc("GET /api/remote/passkeys", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"passkeys": s.Remote.Passkeys.List(), "available": s.passkeyOK(r), "url": s.Remote.URL()})
	})
	mux.HandleFunc("DELETE /api/remote/passkeys/{id}", func(w http.ResponseWriter, r *http.Request) {
		label, ok := s.Remote.Passkeys.Delete(r.PathValue("id"))
		if !ok {
			httpError(w, 404, i18n.S("没有这把 passkey", "No such passkey"))
			return
		}
		writeJSON(w, map[string]any{"deleted": 1, "label": label})
	})
	mux.HandleFunc("POST /api/remote/passkey/{action}/{step}", s.remotePasskey)

	// 到电脑上批准（auth/approve.go）：远程设备发起 / 查状态；本机列出 / 批准（本机专用，remoteGuard 拦着远程）。
	mux.HandleFunc("POST /api/remote/stepup/request", func(w http.ResponseWriter, r *http.Request) {
		id := s.Remote.Auth.Authenticate(r)
		if id == nil || !auth.FromRemote(r) {
			httpError(w, http.StatusUnauthorized, i18n.S("这台设备还没配对", "This device isn't paired yet"))
			return
		}
		a := s.Remote.Approvals.Request(id.Device.ID, id.Label)
		// 推给开着的界面：本机那边弹通知 / toast（sync.ts 的 "stepup"），不然人不知道要回电脑前点
		if s.Hub != nil {
			s.Hub.Broadcast("stepup", map[string]any{"label": id.Label, "code": a.Code})
		}
		writeJSON(w, map[string]any{"id": a.ID, "code": a.Code, "expires": a.Expires})
	})
	mux.HandleFunc("GET /api/remote/stepup/request/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := s.Remote.Auth.Authenticate(r)
		if id == nil {
			httpError(w, http.StatusUnauthorized, i18n.S("这台设备还没配对", "This device isn't paired yet"))
			return
		}
		writeJSON(w, map[string]any{"state": s.Remote.Approvals.State(r.PathValue("id"), id.Device.ID)})
	})
	mux.HandleFunc("GET /api/remote/stepup/pending", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"requests": s.Remote.Approvals.Pending()})
	})
	mux.HandleFunc("POST /api/remote/stepup/approve/{id}", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			OK bool `json:"ok"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		dev, found := s.Remote.Approvals.Decide(r.PathValue("id"), b.OK)
		if !found {
			httpError(w, http.StatusNotFound, i18n.S("这个请求已经过期了", "This request has expired"))
			return
		}
		if b.OK {
			s.Remote.Auth.GrantStepUp(dev)
		}
		writeJSON(w, map[string]any{"ok": true})
	})
}

func (s *Server) myDevice(r *http.Request) string {
	if !auth.FromRemote(r) {
		return ""
	}
	if id := s.Remote.Auth.Authenticate(r); id != nil {
		return id.Device.ID
	}
	return ""
}

func (s *Server) remoteWhoami(w http.ResponseWriter, r *http.Request) {
	rm := s.Remote
	out := map[string]any{
		"remote":   auth.FromRemote(r),
		"passkeys": rm.Passkeys.Count(),
		// 配对页据此决定要不要显示「用 passkey 登录」。**按当前 origin 算**，见 passkeyOK
		"passkeyAvailable": s.passkeyOK(r),
		// On the peer port without a domain (the App's pinned server, docs/dev/MULTIHOST.md "Phones without a
		// domain"): nothing opens this name outside the App, so the pairing page offers no "open in the browser"
		"pinned":      auth.FromPeerPort(r),
		"ttlDays":     int(rm.Config().DeviceTTL / (24 * time.Hour)),
		"pairMinutes": int(rm.Config().PairTTL / time.Minute), // 配对码进来的设备活几分钟（配对页上说清楚）
	}
	if !auth.FromRemote(r) {
		out["authed"] = true // 走到这儿说明令牌那道已经过了
		writeJSON(w, out)
		return
	}
	id := rm.Auth.Authenticate(r)
	out["authed"] = id != nil && !s.reauthNeeded(id)
	if id != nil {
		out["label"], out["deviceId"] = id.Label, id.Device.ID
		// The App can re-verify this device with Face ID (appkey.go): the pairing page offers that before the browser
		out["appKey"] = id.Device.AppKey != nil
		// Its own passkeys (Passkeys.CountFor): with none and no App key it has no factor, so the UI offers one once
		// after pairing (KeepDevice.tsx); factors are optional, so it's an offer, not a requirement
		out["ownPasskeys"] = rm.Passkeys.CountFor(id.Device.ID)
		// The App may register its key right now (fresh presence: auth.SetAppKey's rule; a temporary device then
		// becomes permanent), so
		// the page asks the shell to (`enroll`) after a pairing instead of waiting for a browser approval
		out["appKeyFresh"] = !id.Device.Peer && auth.AppKeyFresh(id.Device, time.Now())
		// A temporary device (pairing code): the UI asks once whether to keep it (bind a passkey / Face ID) or
		// let it lapse at expires — the person may only want it for this one job
		if id.Device.Temp {
			out["temp"], out["expires"] = true, id.Device.Expires
			// Lent (a validity was picked when adding it): nothing to keep, the UI doesn't offer to
			out["fixed"] = id.Device.Fixed
		}
		if s.reauthNeeded(id) {
			out["need"] = "passkey"
		}
		// 每次开页面顺手把 cookie 的 Max-Age 续上（浏览器那边最长只认 400 天）
		if c, err := r.Cookie(auth.CookieName); err == nil {
			rm.Auth.IssueCookie(w, c.Value)
		}
	}
	writeJSON(w, out)
}

// remotePair：手输配对码（扫不了码的设备，或者二维码过期了）。只在远程那一侧有意义。
func (s *Server) remotePair(w http.ResponseWriter, r *http.Request) {
	rm := s.Remote
	if !auth.FromRemote(r) {
		httpError(w, http.StatusConflict, i18n.S("本机不用配对", "No pairing needed on this computer"))
		return
	}
	var b struct {
		Code string
		Peer bool   `json:"peer"` // a console pairing with a peer code (docs/dev/MULTIHOST.md)
		Name string `json:"name"` // the console's name, for the device list
		// Nonce / Proof: a console that typed the code proves it instead of sending it (auth.RedeemPeerProof)
		Nonce string `json:"nonce"`
		Proof string `json:"proof"`
	}
	if err := decode(r, &b); err != nil {
		httpError(w, 400, err.Error())
		return
	}
	release, ok := s.gateCheck(w, r)
	if !ok {
		return
	}
	defer release()
	ip := auth.ClientIP(r)
	if b.Peer {
		redeem := func() (*auth.Device, string, error) { return rm.Auth.RedeemPeer(b.Code, b.Name, ip) }
		if b.Proof != "" {
			redeem = func() (*auth.Device, string, error) { return rm.Auth.RedeemPeerProof(b.Nonce, b.Proof, b.Name, ip) }
		}
		dev, token, err := redeem()
		if err != nil {
			rm.Gate.Fail(ip)
			httpError(w, http.StatusUnauthorized, err.Error())
			return
		}
		rm.Gate.Reset(ip)
		// In the body: the caller is a Gerdr backend, not a browser, and stores it in its peers.json
		// name: this computer's own, for the console to call it by when the invite didn't say (a typed "<address>
		// <code>" line carries none)
		host, _ := os.Hostname()
		writeJSON(w, map[string]any{"ok": true, "label": dev.Label, "token": token, "cookie": auth.CookieName, "name": strings.TrimSuffix(host, ".local")})
		return
	}
	dev, token, err := rm.Auth.Redeem(b.Code, r.UserAgent(), ip)
	if err != nil { // only ever auth.ErrBadCode, here in the language of the page it shows on
		rm.Gate.Fail(ip)
		httpError(w, http.StatusUnauthorized, i18n.ForRequest(r).S("配对码不对或者已经过期了", "Wrong or expired pairing code"))
		return
	}
	rm.Gate.Reset(ip)
	rm.Auth.IssueCookie(w, token)
	writeJSON(w, map[string]any{"ok": true, "label": dev.Label})
}

/* ------------------------------------------------------------------ passkey */

// passkeyOK 这个请求所在的 origin 上能不能做 passkey。**按请求算**：本机口（http://127.0.0.1）
// 和远程口（https://主机名）是两个 origin，WebAuthn 只认 RPID 那一个。见 auth.UsableOn。
func (s *Server) passkeyOK(r *http.Request) bool {
	return auth.FromRemote(r) && s.Remote.Passkeys.Available() && auth.UsableOn(s.Remote.Config().Host, r.Host)
}

// stepUpWindow：再注册一把 passkey 之前，那次生物验证的新鲜度要求。
const stepUpWindow = auth.StepUpWindow

func (s *Server) reauthNeeded(id *auth.Ident) bool {
	if id != nil && !id.Active && id.Device != nil && s.remoteConns.has(id.Device.ID) {
		c := *id
		c.Active = true // its UI is open somewhere right now: in use, though its last request may be a while ago
		id = &c
	}
	// Only a device's own factors count: passkeys and Face ID are optional (config.Remote.PairTTL), so a device
	// that never added one isn't asked for one every day because some other device registered a passkey. Before,
	// any passkey anywhere made every device without one drop out after ReauthAfter.
	own := 0
	if id != nil && id.Device != nil {
		own = s.Remote.Passkeys.CountFor(id.Device.ID)
	}
	return auth.ReauthNeeded(id, s.Remote.Config().ReauthAfter, own, time.Now())
}

func (s *Server) remotePasskey(w http.ResponseWriter, r *http.Request) {
	rm := s.Remote
	action, step := r.PathValue("action"), r.PathValue("step")
	if !s.passkeyOK(r) {
		// 本机口上直接拒，别让 WebAuthn 库在后面报一个看不懂的 origin 错
		where := i18n.S("用远程地址打开", "open it at the remote address")
		if u := rm.URL(); u != "" {
			where = fmt.Sprintf(i18n.S("换 %s 打开", "open %s instead"), u)
		}
		httpError(w, http.StatusConflict, i18n.S("这个地址上用不了 passkey（它绑在远程访问的域名上）：", "Passkeys don't work at this address (they're bound to the remote access domain): ")+where)
		return
	}
	switch action + "/" + step {
	case "register/begin", "register/finish":
		id := rm.Auth.Authenticate(r)
		if id == nil {
			httpError(w, http.StatusUnauthorized, i18n.S("这台设备还没配对", "This device isn't paired yet"))
			return
		}
		// begin 和 finish **两处都要挡**：光挡 begin 的话，自己拼一个 finish 请求就绕过去了。
		// 用 403 + reason=stepup 不用 401：401 会把整个界面弹回登录屏，这儿只是「再验一下指纹」。
		if auth.StepUpNeeded(id, stepUpWindow, rm.Passkeys.Count(), time.Now()) {
			writeJSONStatus(w, http.StatusForbidden, map[string]any{"error": i18n.S("再加一把 passkey 之前，先用已有的那把验一次", "Verify with your existing passkey before adding another"), "reason": "stepup"})
			return
		}
		if step == "begin" {
			opts, ceremony, err := rm.Passkeys.BeginRegister()
			if err != nil {
				httpError(w, 400, err.Error())
				return
			}
			writeJSON(w, map[string]any{"options": opts, "ceremony": ceremony})
			return
		}
		k, err := rm.Passkeys.FinishRegister(r.URL.Query().Get("c"), r.UserAgent(), id.Device.ID, r)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		// 刚做过生物验证，顺手给当前设备续上 —— 否则注册完这一刻就会被要求重验
		rm.Auth.MarkVerified(id.Device.ID)
		writeJSON(w, map[string]any{"ok": true, "id": k.ID, "label": k.Label})

	case "login/begin":
		release, ok := s.gateCheck(w, r)
		if !ok {
			return
		}
		release() // begin 只是发个挑战，不验东西：过一下闸（封锁中就别给）就放
		opts, ceremony, err := rm.Passkeys.BeginLogin()
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"options": opts, "ceremony": ceremony})

	case "login/finish":
		release, ok := s.gateCheck(w, r)
		if !ok {
			return
		}
		defer release()
		ip := auth.ClientIP(r)
		k, err := rm.Passkeys.FinishLogin(r.URL.Query().Get("c"), r)
		if err != nil {
			rm.Gate.Fail(ip)
			httpError(w, http.StatusUnauthorized, err.Error())
			return
		}
		rm.Gate.Reset(ip)
		// 已经是配过对的设备：只是刷新「上次验证」时间，不新建设备
		// Either way the passkey now belongs to this device too (Passkeys.Link): revoking the device takes it along
		if id := rm.Auth.Authenticate(r); id != nil {
			rm.Auth.MarkVerified(id.Device.ID)
			rm.Passkeys.Link(k.ID, id.Device.ID)
			writeJSON(w, map[string]any{"ok": true, "label": id.Label, "passkey": k.Label})
			return
		}
		// 新设备：passkey 直接换一份设备凭据，不用回机器前拿配对码
		dev, token := rm.Auth.NewDevice(r.UserAgent(), ip, "passkey")
		rm.Auth.MarkVerified(dev.ID)
		rm.Passkeys.Link(k.ID, dev.ID)
		rm.Auth.IssueCookie(w, token)
		writeJSON(w, map[string]any{"ok": true, "label": dev.Label, "passkey": k.Label})

	default:
		httpError(w, 404, i18n.S("没有这个接口", "No such endpoint"))
	}
}

func writeJSONStatus(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
