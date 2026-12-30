package server

import (
	"encoding/json"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/projbrowser"
)

// A Browser pane closed closes its pages, all of them (asked for: × means closed): the one it shows, the others it
// showed before, and those the agents beside it opened. Left open they were each a whole renderer nobody could find
// again, and one with sound played on with no pane to stop it from. Watched on every layout save (layout.json's OnSet,
// cmd/gerdr/main.go), whatever closed the pane (⌘W, a closed tab, another device, an agent's layout call), not at each
// way to close one. Kept open:
//   - a page another pane still shows (moved, or two panes on one page), or that is being looked at elsewhere (a window
//     of its own, a panel's column: viewing);
//   - a page whose pane only switched to another page (the pane is still there): it stays in the page list;
//   - a page of an agent whose own pane left the layout together with the Browser pane while the agent goes on (a panel
//     puts a conversation away without stopping it): nobody closed the browser. It goes once that agent is shut down.
//
// What went is remembered by pane, so ⌘⇧T opens all of it again (POST /api/browser/reopen).
//
// A Browser section showing a page (the layout's "slots", ui/src/core/sections.tsx) counts as a pane: a page moved
// from a pane into one stays open, and taking the section out closes its page.
type browserPanes struct {
	mu      sync.Mutex
	pages   map[string]seenPane     // Browser pane id → what it showed; nil until the first layout is seen
	last    map[int]string          // page → the pane that showed it last
	kept    map[int]string          // page left open for its agent (above) → the pane it was in
	closed  map[string][]closedPage // pane → its pages when it closed, oldest first
	order   []string                // the panes in closed, oldest first (keepClosed of them)
	viewing map[int]int             // page → how many views of it are open (GET /api/browser/view)
	opener  map[int]string          // page → the agent session that opened it
	chrome  map[int]string          // a page of the user's Chrome → the project of the agent that opened it (browserscope.go)
}

// seenPane: a Browser pane in the last layout: its page (0 = the address bar) and the sessions in its tab.
type seenPane struct {
	page     int
	sessions []string
}

type closedPage struct {
	browser string // projbrowser.Key
	url     string
	session string
	shown   bool // the one the pane was on
}

// keepClosed: as many as the UI remembers to undo (ui/src/lib/actions/reopen.ts).
const keepClosed = 30

// notePageOpener: session opened page (POST /api/browser/open).
func (s *Server) notePageOpener(page int, session string) {
	if session == "" {
		return
	}
	s.bpanes.mu.Lock()
	if s.bpanes.opener == nil {
		s.bpanes.opener = map[int]string{}
	}
	s.bpanes.opener[page] = session
	s.bpanes.mu.Unlock()
}

// view: a view of page opened (1) or ended (-1).
func (bp *browserPanes) view(page, n int) {
	bp.mu.Lock()
	defer bp.mu.Unlock()
	if bp.viewing == nil {
		bp.viewing = map[int]int{}
	}
	if bp.viewing[page] += n; bp.viewing[page] <= 0 {
		delete(bp.viewing, page)
	}
}

// LayoutSaved closes the pages of the Browser panes that are gone from the layout (see browserPanes).
func (s *Server) LayoutSaved(raw json.RawMessage) {
	// raw (LayoutAll) has every panel's workspaces but only Code's slots: the panels' own come from their layouts
	var more []json.RawMessage
	for _, b := range s.PanelLayouts() {
		more = append(more, b)
	}
	var tabs []chromeext.Tab
	if s.Browser != nil {
		tabs = s.Browser.Tabs()
	}
	gone, kept := s.bpanes.seen(raw, func(sess string) bool {
		if s.Hub == nil {
			return false
		}
		ss, err := s.Hub.Session(sess)
		// A session shut down (its pane closed, its task moved on) keeps its record but drives nothing: its pages
		// held a renderer each with nobody left to close them
		return err == nil && !ss.Shut()
	}, tabs, more...)
	if s.Browser == nil {
		return
	}
	if kept {
		// A closed tab's session is shut down only after its layout is saved, and no other save may come for long
		time.AfterFunc(5*time.Second, func() { s.LayoutSaved(s.LayoutAll()) })
	}
	for _, page := range gone {
		go func() {
			if err := s.Browser.Close(page, false); err == nil && s.Log != nil {
				s.Log.Info("browser page closed with its pane", "tab", page)
			}
		}()
	}
}

// seen takes a saved layout and returns the pages to close (see browserPanes), and whether it newly kept some for a
// live agent. tabs: the pages open now. slots: more layouts whose sidebar blocks ("slots") count too (the panels' own).
func (bp *browserPanes) seen(raw json.RawMessage, alive func(session string) bool, tabs []chromeext.Tab, slots ...json.RawMessage) (gone []int, kept bool) {
	var l node
	if json.Unmarshal(raw, &l) != nil {
		return nil, false
	}
	now := map[string]seenPane{}
	shown := map[int]bool{}
	here := map[string]bool{} // sessions in a pane
	for _, sraw := range append([]json.RawMessage{raw}, slots...) {
		var sl node
		if json.Unmarshal(sraw, &sl) != nil {
			continue
		}
		for id, v := range asNode(sl["slots"]) {
			if page, _ := asNode(v)["tab"].(float64); page > 0 {
				now["slot:"+id] = seenPane{page: int(page)}
				shown[int(page)] = true
			}
		}
	}
	for _, w := range nodes(l["workspaces"]) {
		for _, t := range tabsOf(w) {
			ls := leaves(asNode(t["root"]))
			var sessions []string
			for _, p := range ls {
				if sess := str(p, "sessionId"); sess != "" {
					sessions = append(sessions, sess)
					here[sess] = true
				}
			}
			for _, p := range ls {
				if b := asNode(p["browser"]); b != nil {
					page, _ := b["tab"].(float64)
					now[str(p, "id")] = seenPane{int(page), sessions}
					shown[int(page)] = true
				}
			}
		}
	}
	bp.mu.Lock()
	defer bp.mu.Unlock()
	prev := bp.pages
	bp.pages = now
	if bp.last == nil {
		bp.last, bp.kept, bp.closed = map[int]string{}, map[int]string{}, map[string][]closedPage{}
	}
	open := map[int]bool{}
	for _, t := range tabs {
		open[t.ID] = true
	}
	for page := range bp.last {
		if !open[page] {
			delete(bp.last, page)
		}
	}
	for page := range bp.kept {
		if !open[page] || shown[page] {
			delete(bp.kept, page)
		}
	}
	for pane, p := range now {
		if p.page != 0 {
			bp.last[p.page] = pane
		}
	}
	// panes that show a session's pages still: that session's others are in their list
	listed := map[string]bool{}
	for _, p := range now {
		for _, sess := range p.sessions {
			listed[sess] = true
		}
	}
	shut := func(pane string, t chromeext.Tab, was bool) {
		gone = append(gone, t.ID)
		delete(bp.opener, t.ID)
		delete(bp.last, t.ID)
		delete(bp.kept, t.ID)
		if t.Project == "" || t.Gone != "" {
			return
		}
		if bp.closed[pane] == nil {
			bp.order = append(bp.order, pane)
			if len(bp.order) > keepClosed {
				delete(bp.closed, bp.order[0])
				bp.order = bp.order[1:]
			}
		}
		bp.closed[pane] = append(bp.closed[pane], closedPage{projbrowser.Key(t.Project, t.BrowserProfile), t.URL, t.Session, was})
	}
	for _, t := range tabs { // oldest first
		if shown[t.ID] {
			continue
		}
		if pane, ok := bp.kept[t.ID]; ok {
			if !alive(bp.sessionOf(t)) && bp.viewing[t.ID] == 0 {
				shut(pane, t, false)
			}
			continue
		}
		for pane, p := range prev {
			if _, still := now[pane]; still {
				continue
			}
			sess := bp.sessionOf(t)
			if p.page != t.ID {
				// not the one it was on: one it showed before, or one of its tab's agents that no other pane lists
				mine := bp.last[t.ID] == pane || (t.Project != "" && sess != "" && slices.Contains(p.sessions, sess) && !listed[sess])
				if !mine || bp.viewing[t.ID] > 0 {
					continue
				}
			}
			if slices.Contains(p.sessions, sess) && !here[sess] && alive(sess) {
				bp.kept[t.ID] = pane
				kept = true
			} else {
				shut(pane, t, p.page == t.ID)
			}
			break
		}
	}
	return gone, kept
}

func (bp *browserPanes) sessionOf(t chromeext.Tab) string {
	if t.Session != "" {
		return t.Session
	}
	return bp.opener[t.ID]
}

// nextPages: page is about to be closed by its agent: for each pane showing it, another page that pane has (the newest),
// so the pane turns to it. The pane closing instead would close them all.
func (bp *browserPanes) nextPages(page int, tabs []chromeext.Tab) map[string]int {
	bp.mu.Lock()
	defer bp.mu.Unlock()
	shown := map[int]bool{}
	for _, p := range bp.pages {
		shown[p.page] = true
	}
	out := map[string]int{}
	for pane, p := range bp.pages {
		if p.page != page {
			continue
		}
		for _, t := range tabs {
			if t.ID == page || t.Gone != "" || t.Project == "" || shown[t.ID] {
				continue
			}
			if sess := bp.sessionOf(t); bp.last[t.ID] == pane || (sess != "" && slices.Contains(p.sessions, sess)) {
				out[pane] = t.ID
			}
		}
	}
	return out
}

// reopenPages opens the pages again that closed with a pane (⌘⇧T: ui/src/lib/actions/browser.ts reopenBrowserPage),
// each still its agent's. {pane} → {tab: the one the pane was on, 0 = none came back}
func (s *Server) reopenPages(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Pane string `json:"pane"`
	}
	if err := decode(r, &in); err != nil {
		httpError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.Browser == nil || s.ProjBrowser == nil {
		httpError(w, http.StatusNotFound, i18n.S("这个 Gerdr 没开浏览器桥", "The browser bridge is off in this Gerdr"))
		return
	}
	bp := &s.bpanes
	bp.mu.Lock()
	pages := bp.closed[in.Pane]
	delete(bp.closed, in.Pane)
	bp.order = slices.DeleteFunc(bp.order, func(p string) bool { return p == in.Pane })
	bp.mu.Unlock()
	tab := 0
	onShown := false
	for _, p := range pages {
		if p.url == "" || p.url == "about:blank" {
			continue
		}
		id, err := s.ProjBrowser.Open(r.Context(), p.browser, p.url, 0, 0)
		if err != nil {
			if s.Log != nil {
				s.Log.Warn("browser page not reopened", "err", err)
			}
			continue
		}
		s.notePageOpener(id, p.session)
		if p.session != "" {
			s.Browser.SetSession(id, p.session)
		}
		bp.mu.Lock()
		if bp.last == nil {
			bp.last, bp.kept, bp.closed = map[int]string{}, map[int]string{}, map[string][]closedPage{}
		}
		bp.last[id] = in.Pane
		bp.mu.Unlock()
		if !onShown {
			tab, onShown = id, p.shown
		}
	}
	writeJSON(w, map[string]any{"tab": tab})
}
