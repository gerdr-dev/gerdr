package server

import (
	"encoding/json"
	"image"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/gorilla/websocket"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/chromeext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/projbrowser"
	"github.com/gerdr-dev/gerdr/internal/screen"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// /api/browser: the user's own Chrome through Gerdr's browser extension (internal/chromeext,
// docs/dev/CHROME-EXT.md), for `gerdr browser`. Same reach as /api/exec: whoever can run commands here could drive
// the extension anyway; the extension's own limits (allowed sites, its tabs only) hold either way.
func (s *Server) browserRoutes(mux *http.ServeMux) {
	br := func(w http.ResponseWriter) *chromeext.Bridge {
		if s.Browser == nil {
			httpError(w, http.StatusNotFound, i18n.S("这个 Gerdr 没开浏览器桥", "The browser bridge is off in this Gerdr"))
		}
		return s.Browser
	}
	// the native host (the gerdr program Chrome starts for the extension, chromeext.RunHost) connects here with the
	// CLI's token; a web page can't, it can't set the Authorization header on a WebSocket
	mux.HandleFunc("GET /api/browser/ext", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		ws, err := browserUpgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		b.Serve(r.Context(), ws)
	})
	mux.HandleFunc("GET /api/browser", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		// an agent's list: its project's pages only (browserscope.go)
		writeJSON(w, map[string]any{"profiles": b.Profiles(), "tabs": s.scopedTabs(b, s.browserScope(callerOf(r)))})
	})
	// open a page: in the project's own browser (the Browser pane shows it), or with chrome / profile in the user's
	// Chrome through the extension. The project is the caller's (ResolveSpace) unless given.
	mux.HandleFunc("POST /api/browser/open", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			URL     string `json:"url"`
			Chrome  bool   `json:"chrome"`
			Profile string `json:"profile"`
			Why     string `json:"why"`
			Focused bool   `json:"focused"`
			Width   int    `json:"width"`
			Height  int    `json:"height"`
			Caller
			// NoWait: return as soon as the page is open (the pane's own address bar), not after its first load
			NoWait bool `json:"noWait"`
			// Show: the agent's pane docked beside it (the real page); else it floats in a corner (pictures)
			Show bool `json:"show"`
			// New: a new page even when the caller already has one on this site (see sameSitePage)
			New bool `json:"new"`
			// Account: another of the project's browsers, with sign-ins of its own (projbrowser.Key)
			Account string `json:"account"`
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		var id int
		reused := false
		if in.Chrome || in.Profile != "" || s.ProjBrowser == nil {
			// the same rule as the project's browser (sameSitePage): agents opened a new window on the same back
			// office for every step and left them all open in the user's Chrome (user report: a row of "Admins" tabs)
			if !in.New {
				if old := sameSitePage(s.chromePagesOf(b, in.Caller.Session, in.Profile), "", in.Caller.Session, in.URL); old != 0 {
					if _, err := b.Act(r.Context(), old, "goto", chromeext.ActArgs{URL: in.URL}); err == nil {
						id, reused = old, true
						b.Reopened(old)
					}
				}
			}
			if id == 0 {
				t, err := b.Open(r.Context(), chromeext.OpenOptions{URL: in.URL, Profile: in.Profile, Why: in.Why, Focused: in.Focused, Width: in.Width, Height: in.Height})
				if err != nil {
					httpError(w, http.StatusBadGateway, err.Error())
					return
				}
				id = t.ID
				s.noteChromeScope(id, s.browserScope(in.Caller))
				s.notePageOpener(id, in.Caller.Session)
			}
		} else {
			project := s.browserProject(in.Caller)
			if in.Account != "" {
				if err := work.BrowserProfileName(in.Account); err != nil {
					httpError(w, http.StatusBadRequest, err.Error())
					return
				}
			}
			if !in.New {
				if old := sameSitePage(b.Tabs(), projbrowser.Key(project, in.Account), in.Caller.Session, in.URL); old != 0 {
					if _, err := b.Act(r.Context(), old, "goto", chromeext.ActArgs{URL: in.URL}); err == nil {
						id, reused = old, true
						b.Reopened(old)
					}
				}
			}
			if id == 0 {
				tab, err := s.ProjBrowser.Open(r.Context(), projbrowser.Key(project, in.Account), in.URL, in.Width, in.Height)
				if err != nil {
					httpError(w, http.StatusBadGateway, err.Error())
					return
				}
				id = tab
				s.notePageOpener(id, in.Caller.Session)
				b.SetSession(id, in.Caller.Session)
			}
			// the UI puts the Browser pane beside the agent that opened it (ui/src/lib/actions/browser.ts), or a
			// panel beside its conversation (ui/src/core/SessionBrowser.tsx)
			s.Hub.Broadcast("browser_open", map[string]any{"tab": id, "project": project, "session": in.Caller.Session, "show": in.Show})
		}
		// wait for the first load; a page that never settles is still open and usable
		if !in.NoWait {
			b.Act(r.Context(), id, "wait", chromeext.ActArgs{Load: true, Timeout: 30000})
		}
		for _, t := range b.Tabs() {
			if t.ID == id {
				writeJSON(w, struct {
					chromeext.Tab
					Reused bool `json:"reused,omitempty"`
				}{t, reused})
				return
			}
		}
		httpError(w, http.StatusBadGateway, i18n.S("页面刚打开就关了", "The page closed right after opening"))
	})
	// the desktop App is about to start its browser on its data directory, where projects' profiles are while it's
	// installed: the headless browser on it must let go first (internal/desktop gerdr.go releaseBrowser, internal/projbrowser)
	mux.HandleFunc("POST /api/browser/release", func(w http.ResponseWriter, r *http.Request) {
		if s.ProjBrowser != nil {
			s.ProjBrowser.Release()
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// the Browser pane: a tab's screen and input over the remote screen's stream (screenstream.go)
	mux.HandleFunc("GET /api/browser/view", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		id, _ := strconv.Atoi(r.URL.Query().Get("tab"))
		v, err := b.View(id)
		if err != nil {
			httpError(w, http.StatusNotFound, err.Error())
			return
		}
		defer v.Close()
		s.bpanes.view(id, 1)
		defer s.bpanes.view(id, -1)
		conn, err := screenUpgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		// whole JPEGs to a viewer on this computer, changed tiles over the relay (screenstream.go)
		remote := auth.FromRemote(r)
		slog.Info("browser pane stream", "tab", id, "remote", remote, "query", r.URL.RawQuery)
		defer slog.Info("browser pane stream ended", "tab", id)
		streamPictures(conn, r, browserSource{v: v, remote: remote}, !remote)
	})
	// An agent's page to the front for the user to act in (`gerdr browser show`): its pane, floating in a corner while
	// the agent worked alone, docks beside the agent (ui/src/lib/actions/browser.ts browserOpened, show)
	mux.HandleFunc("POST /api/browser/show", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			Tab int `json:"tab"`
			Caller
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		var page *chromeext.Tab
		// oldest first: without a number, the last one opened, as the actions take it; another project's pages unseen
		for _, t := range s.scopedTabs(b, s.browserScope(in.Caller)) {
			if in.Tab == 0 || t.ID == in.Tab {
				page = &t
			}
		}
		if page == nil || page.Project == "" {
			httpError(w, http.StatusNotFound, i18n.S("没有这个项目浏览器里的页面", "No such page in a project's browser"))
			return
		}
		s.Hub.Broadcast("browser_open", map[string]any{"tab": page.ID, "project": page.Project, "session": in.Caller.Session, "show": true})
		writeJSON(w, map[string]any{"ok": true, "tab": page.ID})
	})
	mux.HandleFunc("POST /api/browser/close", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			Tab  int  `json:"tab"`
			Keep bool `json:"keep"`
			Caller
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		// the last page opened (Tabs: oldest first): for an agent its own, else its project's
		id, err := s.scopedTab(b, s.browserScope(in.Caller), in.Caller.Session, in.Tab)
		if err != nil {
			httpError(w, http.StatusNotFound, err.Error())
			return
		}
		if id == 0 {
			if ts := b.Tabs(); len(ts) > 0 {
				id = ts[len(ts)-1].ID
			}
		}
		next := s.bpanes.nextPages(id, b.Tabs())
		if err := b.Close(id, in.Keep); err != nil {
			httpError(w, http.StatusBadGateway, err.Error())
			return
		}
		// An agent done with its page (from: its session; not --keep): the UI turns the panes showing it to another page
		// of theirs (next) and closes those with none
		// (ui/src/lib/actions/browser.ts browserClosed). The user's own "close page" sends no session and keeps its pane.
		if !in.Keep && in.Caller.Session != "" && id != 0 {
			s.Hub.Broadcast("browser_close", map[string]any{"tab": id, "session": in.Caller.Session, "next": next})
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/browser/reopen", s.reopenPages)
	// a page's sound off / on, for whoever it bothers (the speaker on a minimized pane's chip): {tab, muted}
	mux.HandleFunc("POST /api/browser/mute", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			Tab   int  `json:"tab"`
			Muted bool `json:"muted"`
			Caller
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		id, err := s.scopedTab(b, s.browserScope(in.Caller), in.Caller.Session, in.Tab)
		if err != nil {
			httpError(w, http.StatusNotFound, err.Error())
			return
		}
		if err := b.Mute(r.Context(), id, in.Muted); err != nil {
			httpError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// a still of a page as it is now (JPEG): the Browser pane shows it in place of the App's real page while one of the
	// UI's own menus / dialogs is over it (a page window can't be drawn under the UI's HTML)
	mux.HandleFunc("GET /api/browser/shot", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		tab, _ := strconv.Atoi(r.URL.Query().Get("tab"))
		params, _ := json.Marshal(map[string]any{"format": "jpeg", "quality": 85})
		res, err := b.Act(r.Context(), tab, "cdp", chromeext.ActArgs{Method: "Page.captureScreenshot", Params: params})
		if err != nil {
			httpError(w, http.StatusBadGateway, err.Error())
			return
		}
		var shot struct {
			Data []byte `json:"data"` // base64 in the JSON
		}
		if err := json.Unmarshal([]byte(res.Text), &shot); err != nil || len(shot.Data) == 0 {
			httpError(w, http.StatusBadGateway, "no picture")
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(shot.Data)
	})
	// a floating Browser pane's fixed page size (chromeext.SetFit): {tab, width, height, mobile}; width 0 = none
	mux.HandleFunc("POST /api/browser/fit", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			Tab    int  `json:"tab"`
			Width  int  `json:"width"`
			Height int  `json:"height"`
			Mobile bool `json:"mobile"`
			// device: "phone" / "tablet" also makes the page that device to sites (user agent, client hints)
			Device string `json:"device"`
			// pin: picked for the page (the pane's page size, not a floating box's): wins over a phone's own layout
			Pin bool `json:"pin"`
			// scale: the App's real page shrunk to fit a pane narrower than width (chromeext Fit.Scale)
			Scale float64 `json:"scale"`
			// box: the pane showing the App's real page, which an agent's size is shrunk to fit (chromeext phoneLayout.box)
			BoxW float64 `json:"boxW"`
			BoxH float64 `json:"boxH"`
			// picked: only this: the person picked a size, which ends an agent's
			Picked bool `json:"picked"`
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		if in.Picked {
			if err := b.EndAgentSize(in.Tab); err != nil {
				httpError(w, http.StatusNotFound, err.Error())
				return
			}
			writeJSON(w, map[string]any{"ok": true})
			return
		}
		var f *chromeext.Fit
		if in.Width > 0 && in.Height > 0 {
			f = &chromeext.Fit{W: min(in.Width, 4000), H: min(in.Height, 4000), Mobile: in.Mobile, Pin: in.Pin}
			if in.Scale > 0.1 && in.Scale < 1 {
				f.Scale = in.Scale
			}
			if in.Device == "phone" || in.Device == "tablet" {
				f.Device = in.Device
			}
		}
		if err := b.SetFit(in.Tab, f, in.BoxW, in.BoxH); err != nil {
			httpError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// one action in a window (chromeext.Act): {tab (0 = the one opened last), action, args}
	mux.HandleFunc("POST /api/browser/act", func(w http.ResponseWriter, r *http.Request) {
		b := br(w)
		if b == nil {
			return
		}
		var in struct {
			Tab    int               `json:"tab"`
			Action string            `json:"action"`
			Args   chromeext.ActArgs `json:"args"`
			Caller
		}
		if err := decode(r, &in); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		// an agent drives its project's pages only; without a number, the last one it opened, else its project's
		// last (browserscope.go)
		scope := s.browserScope(in.Caller)
		tab, err := s.scopedTab(b, scope, in.Caller.Session, in.Tab)
		// a trace whose page closed mid-recording: the page is out of the list, so "no page" / another page's "not
		// recording" would hide what happened (chromeext trace.go)
		if in.Action == "trace_stop" && (err != nil || !b.Tracing(tab)) {
			if why := b.LostTrace(in.Tab, in.Caller.Session, scope); why != "" {
				httpError(w, http.StatusBadGateway, why)
				return
			}
		}
		if err != nil {
			httpError(w, http.StatusNotFound, err.Error())
			return
		}
		in.Args.Owner = s.secretOwner(in.Caller)
		res, err := b.Act(r.Context(), tab, in.Action, in.Args)
		if err != nil {
			httpError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, res)
	})
}

// browserProject: the project a browser page opens in: the caller's, else the default one.
func (s *Server) browserProject(c Caller) string { return s.callerProject(c) }

// callerProject: the project a caller is in — the pane showing its session, the Work directory it runs in, the panel
// that started it (a panel's own conversation is in no pane) — else the default one.
func (s *Server) callerProject(c Caller) string {
	if c.Session != "" && c.SessionCwd == "" && s.Hub != nil {
		if self, err := s.Hub.Session(c.Session); err == nil {
			c.SessionCwd = self.Summary().Cwd
		}
	}
	if p := ResolveSpace(s.LayoutAll(), c, s.workProject()); p != "" {
		return p
	}
	if p, ok := s.panelSpace(c.Session); ok {
		return p
	}
	return DefaultSpace
}

// browserSource: a tab as the stream's picture (chromeext.View).
type browserSource struct {
	v      *chromeext.View
	remote bool // over the relay (a phone): an App page is laid out for it while the App doesn't show it
}

func (b browserSource) Grab(w int) (*image.RGBA, error)            { return b.v.Grab(w) }
func (b browserSource) Cursor() (float64, float64, bool)           { return 0, 0, false }
func (b browserSource) Do(in screen.Input) error                   { return b.v.Do(in) }
func (b browserSource) Off() string                                { return b.v.Gone() }
func (b browserSource) Changed() <-chan struct{}                   { return b.v.Changed() }
func (b browserSource) Size(w, h int)                              { b.v.SizeFrom(w, h, b.remote) }
func (b browserSource) Selection() string                          { return b.v.Selection() }
func (b browserSource) Raw(w int) ([]byte, int, int, int64, error) { return b.v.Raw(w) }
func (b browserSource) Page() *screen.Page {
	p := b.v.Page()
	return &p
}

var browserUpgrader = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "" }}

// sameSitePage: the caller's own open page in project's browser on the site (scheme + host + port) of target, the
// latest; 0 for none. An agent checking its dev server runs `open` again after each change instead of reload / goto:
// one session left 25 pages of the same localhost game open (each a whole renderer), none ever closed. So open
// takes that page to the new address; `open --new` when a second page on the site is really wanted.
//
// The user's Chrome pages carry no Session (a panel would then show them as its conversation's pages): chromePagesOf
// hands over the caller's own ones with Session filled in from who opened them (notePageOpener).
func sameSitePage(tabs []chromeext.Tab, project, session, target string) int {
	if session == "" {
		return 0
	}
	want, err := url.Parse(target)
	if err != nil || want.Host == "" {
		return 0
	}
	for i := len(tabs) - 1; i >= 0; i-- {
		t := tabs[i]
		if projbrowser.Key(t.Project, t.BrowserProfile) != project || t.Session != session || t.Gone != "" {
			continue
		}
		if u, err := url.Parse(t.URL); err == nil && u.Scheme == want.Scheme && u.Host == want.Host {
			return t.ID
		}
	}
	return 0
}

// chromePagesOf: the pages session opened in the user's Chrome (in profile, an id or the name the user gave it, when
// given), with Session set to it for sameSitePage.
func (s *Server) chromePagesOf(b *chromeext.Bridge, session, profile string) []chromeext.Tab {
	if session == "" {
		return nil
	}
	ids := map[string]bool{}
	if profile != "" {
		for _, p := range b.Profiles() {
			if p.ID == profile || (p.Name != "" && strings.EqualFold(p.Name, strings.TrimSpace(profile))) {
				ids[p.ID] = true
			}
		}
	}
	tabs := b.Tabs()
	s.bpanes.mu.Lock()
	defer s.bpanes.mu.Unlock()
	var out []chromeext.Tab
	for _, t := range tabs {
		if t.Project != "" || t.Native || s.bpanes.opener[t.ID] != session || (profile != "" && !ids[t.Profile]) {
			continue
		}
		t.Session = session
		out = append(out, t)
	}
	return out
}
