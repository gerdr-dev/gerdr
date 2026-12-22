package server

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/portproxy"
)

// Local ports through the relay: a phone opens `https://8765.<remote host>/` for what an agent started on
// 127.0.0.1:8765 here (internal/portproxy; docs/dev/REMOTE.md "Local ports through the relay").

// portProxy builds the proxy over the remote service (nil when this process doesn't run remote access).
func (s *Server) portProxy() *portproxy.Proxy {
	if s.Remote == nil {
		return nil
	}
	return s.portProxyAt(s.Remote.PortDomain)
}

func (s *Server) portProxyAt(domain func() string) *portproxy.Proxy {
	return &portproxy.Proxy{
		Domain: domain,
		// Gerdr's own ports: proxying itself would put the agent's page and Gerdr on one origin after all
		Deny: func(p int) bool {
			return p == s.Port || p == s.Remote.Config().LanPort || p == s.Remote.Config().PeerPort
		},
		Auth:   s.Remote.Auth,
		Reauth: s.reauthNeeded,
	}
}

// appPortProxies: the same for the phone App on the peer port, where the page's origin is a made-up name only the App
// can reach (remote.AppHost). A frame there has to be a subdomain of that name: one on the public domain would be
// another site, whose cookie the WebView blocks, and there may be no public domain at all. One proxy per name.
func (s *Server) appPortProxies() []*portproxy.Proxy {
	if s.Remote == nil {
		return nil
	}
	at := func(i int) *portproxy.Proxy {
		return s.portProxyAt(func() string {
			if hs := s.Remote.AppHosts(); i < len(hs) {
				return hs[i]
			}
			return ""
		})
	}
	return []*portproxy.Proxy{at(0), at(1)}
}

// portSubdomain: the proxy that serves this request, when its Host is a port subdomain of the listener it came in on.
func (s *Server) portSubdomain(r *http.Request) *portproxy.Proxy {
	if !auth.FromRemote(r) {
		return nil
	}
	ps := []*portproxy.Proxy{s.ports}
	if auth.FromPeerPort(r) {
		ps = s.appPorts
	}
	for _, p := range ps {
		if _, ok := p.Port(r.Host); ok {
			return p
		}
	}
	return nil
}

// appFrames marks, in its User-Agent, an App that routes port subdomains of a pinned server and accepts the pinned
// certificate there (android Pinned.base). An older App can't load them, so it must not be told it can.
const appFrames = "GerdrPortFrames/"

// framePorts: the proxy whose subdomains the page this request belongs to can show in a frame; nil = none. It is the
// one under the page's own name, so the frame is same-site and its cookie works.
func (s *Server) framePorts(r *http.Request) *portproxy.Proxy {
	if !auth.FromRemote(r) {
		return nil
	}
	ps := []*portproxy.Proxy{s.ports}
	if auth.FromPeerPort(r) {
		if !strings.Contains(r.UserAgent(), appFrames) {
			return nil
		}
		ps = s.appPorts
	}
	for _, p := range ps {
		if p == nil {
			continue
		}
		if d := p.Domain(); frameDomain.MatchString(d) && strings.EqualFold(d, r.Host) {
			return p
		}
	}
	return nil
}

// withPorts sends requests for a port subdomain to the proxy before guard: none of the main site's rules or
// security headers (its CSP would break the proxied page) apply there, the proxy signs people in itself. Only
// requests through the remote listeners: on this computer localhost is already the right address.
func (s *Server) withPorts(next http.Handler) http.Handler {
	if s.ports == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p := s.portSubdomain(r); p != nil {
			p.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// portEntry is the main site's door `/_port/<port>?to=/x`: a signed-in device gets a ticket and goes on to
// `https://<port>.<host>/_gerdr/auth?t=…`. Not signed in, remoteGuard shows the pairing page here, which comes back
// to this address once in (pairpage.html enter). On this computer it just goes to localhost.
func (s *Server) portEntry(w http.ResponseWriter, r *http.Request) {
	port, err := strconv.Atoi(r.PathValue("port"))
	to := portproxy.SafePath(r.URL.Query().Get("to"))
	if err != nil || s.ports == nil || !s.ports.Allowed(port) {
		httpError(w, http.StatusNotFound, i18n.S("这个端口不代理", "This port isn't proxied"))
		return
	}
	if !auth.FromRemote(r) {
		http.Redirect(w, r, fmt.Sprintf("http://localhost:%d%s", port, to), http.StatusFound)
		return
	}
	// The App's own name on the peer port has its own subdomains; anything else goes to the public ones
	ports := s.ports
	if p := s.framePorts(r); p != nil {
		ports = p
	}
	id := s.Remote.Auth.Authenticate(r)
	if id == nil || ports.URL(port, "") == "" {
		httpError(w, http.StatusNotFound, i18n.S("端口代理没开（还没有覆盖子域名的证书）", "The port proxy is off (no certificate covering the subdomains yet)"))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, ports.Back(port, ports.Mint(id.Device.ID, port), to), http.StatusFound)
}

// portLink: `POST /api/port-link {port, to}` → the subdomain address with a ticket in it. For the phone Apps, which
// open links in the system browser: that browser has no device cookie, so the redirect through /_port/ would end on
// the pairing page; the ticket (60 s, single use, this port only) signs it into that one subdomain instead.
// Through the remote listeners only; on this computer it is just localhost.
//
// `frame: true`: for a frame in this page (hello's portFrameDomain) instead of the system browser. On the peer port
// the two differ: the App's made-up name means nothing to a browser, and the public name is another site to the page.
func (s *Server) portLink(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Port int    `json:"port"`
		To   string `json:"to"`
		// Frame: shown inside this page, not opened in a browser
		Frame bool `json:"frame"`
	}
	if err := decode(r, &in); err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	to := portproxy.SafePath(in.To)
	if s.ports == nil || !s.ports.Allowed(in.Port) {
		httpError(w, http.StatusNotFound, i18n.S("这个端口不代理", "This port isn't proxied"))
		return
	}
	if !auth.FromRemote(r) {
		writeJSON(w, map[string]any{"url": fmt.Sprintf("http://localhost:%d%s", in.Port, to)})
		return
	}
	ports := s.ports
	if in.Frame {
		if ports = s.framePorts(r); ports == nil {
			httpError(w, http.StatusNotFound, i18n.S("这个连接方式不能在页面里显示本机端口", "Local ports can't be shown inside the page over this connection"))
			return
		}
	}
	id := s.Remote.Auth.Authenticate(r)
	if id == nil || ports.URL(in.Port, "") == "" {
		httpError(w, http.StatusNotFound, i18n.S("端口代理没开（还没有覆盖子域名的证书）", "The port proxy is off (no certificate covering the subdomains yet)"))
		return
	}
	writeJSON(w, map[string]any{"url": ports.Back(in.Port, ports.Mint(id.Device.ID, in.Port), to)})
}
