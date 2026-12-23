package server

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/chromeext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/projbrowser"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// workBrowser is ctx.browser for panels' functions (work.Browser): the bridge and the projects' browsers that
// `gerdr browser` uses (browserapi.go).
type workBrowser struct{ s *Server }

var _ work.Browser = workBrowser{}

// panelPages is the Tab.Session of a page a panel's function opened with no conversation calling it (a button on the
// panel's page, a schedule): the panel's browser column shows its conversations' pages, and these with them
// (core/SessionBrowser.tsx). No session id has a colon and a slash.
func panelPages(panel string) string { return "panel:" + keyOr(panel) }

func (h workBrowser) Open(ctx context.Context, panel, session string, o work.BrowserOpen) (work.BrowserPage, error) {
	s := h.s
	b := s.Browser
	if b == nil {
		return nil, errors.New(i18n.S("这个 Gerdr 没开浏览器桥", "The browser bridge is off in this Gerdr"))
	}
	if session == "" {
		session = panelPages(panel)
	}
	project := spaceOr(panel)
	var id int
	if o.Chrome != "" {
		profile := o.Chrome
		if profile == "*" {
			profile = ""
		}
		t, err := b.Open(ctx, chromeext.OpenOptions{URL: o.URL, Profile: profile, Focused: o.Show, Width: o.Width, Height: o.Height})
		if err != nil {
			return nil, err
		}
		id = t.ID
		s.noteChromeScope(id, project)
	} else {
		if s.ProjBrowser == nil {
			return nil, errors.New(i18n.S("这台电脑上没有项目浏览器", "No project browser on this computer"))
		}
		if o.Profile != "" {
			if err := work.BrowserProfileName(o.Profile); err != nil {
				return nil, err
			}
		}
		// Blank first: listen() then hears the page's own first requests, which a page loading by now would have made
		var err error
		if id, err = s.ProjBrowser.Open(ctx, projbrowser.Key(project, o.Profile), "about:blank", o.Width, o.Height); err != nil {
			return nil, err
		}
		b.SetSession(id, session)
	}
	c, err := b.Capture(id)
	if err != nil {
		_ = b.Close(id, false)
		return nil, err
	}
	p := &workPage{s: s, id: id, project: project, session: session, own: o.Chrome == "", capture: c}
	if o.Show {
		p.Show()
	}
	if o.URL != "" && p.own {
		args, _ := json.Marshal(map[string]any{"url": o.URL})
		if _, err := p.Act(ctx, "goto", args); err != nil {
			p.Close(false)
			return nil, err
		}
	}
	return p, nil
}

func (h workBrowser) Chrome() []map[string]any {
	out := []map[string]any{}
	if h.s.Browser == nil {
		return out
	}
	b, _ := json.Marshal(h.s.Browser.Profiles())
	_ = json.Unmarshal(b, &out)
	return out
}

func (h workBrowser) Profiles(panel string) []string {
	out := []string{}
	if h.s.ProjBrowser == nil {
		return out
	}
	return append(out, h.s.ProjBrowser.Profiles(spaceOr(panel))...)
}

type workPage struct {
	s       *Server
	id      int
	project string
	session string
	own     bool // in the project's browser, not the user's Chrome
	capture *chromeext.Capture
}

func (p *workPage) ID() int { return p.id }

func (p *workPage) URL() string {
	for _, t := range p.s.Browser.Tabs() {
		if t.ID == p.id {
			return t.URL
		}
	}
	return ""
}

func (p *workPage) Act(ctx context.Context, action string, args json.RawMessage) (map[string]any, error) {
	var a chromeext.ActArgs
	if len(args) > 0 {
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, err
		}
	}
	res, err := p.s.Browser.Act(ctx, p.id, action, a)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"text": res.Text}
	if res.Image != "" {
		out["image"], out["mime"] = res.Image, res.MIME
	}
	return out, nil
}

func (p *workPage) CDP(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, error) {
	return p.s.Browser.CDP(ctx, p.id, method, params)
}

func (p *workPage) Eval(ctx context.Context, expr string) (json.RawMessage, error) {
	return p.s.Browser.Eval(ctx, p.id, expr)
}

func (p *workPage) Listen(pattern string) { p.capture.Listen(pattern) }

func (p *workPage) Responses(ctx context.Context, pattern string, min int, timeout time.Duration) ([]map[string]any, error) {
	list, err := p.capture.Responses(ctx, pattern, min, timeout)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, len(list))
	for i, r := range list {
		out[i] = map[string]any{"url": r.URL, "status": r.Status, "text": r.Text}
	}
	return out, nil
}

// Show brings the page before the user, in the Browser pane beside the panel (its browser column, or a pane where the
// panel shows Code). The user's own Chrome has a window of its own.
func (p *workPage) Show() {
	if p.own {
		p.s.Hub.Broadcast("browser_open", map[string]any{"tab": p.id, "project": p.project, "session": p.session, "show": true})
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _ = p.s.Browser.CDP(ctx, p.id, "Page.bringToFront", nil)
}

func (p *workPage) Close(keep bool) {
	p.capture.Close()
	if keep && p.own {
		return // it stays in the project's browser as any page there
	}
	_ = p.s.Browser.Close(p.id, keep)
	if p.own {
		p.s.Hub.Broadcast("browser_close", map[string]any{"tab": p.id, "session": p.session})
	}
}

var linkRE = regexp.MustCompile(`\[([^\]\n]*)\]\((https?://[^\s)]+)\)|https?://[^\s<>"')\]]+`)

// citedLinks: the pages an answer refers to, by the links written in it, each once.
func citedLinks(text string) []map[string]any {
	out := []map[string]any{}
	seen := map[string]bool{}
	for _, m := range linkRE.FindAllStringSubmatch(text, -1) {
		u, title := m[2], m[1]
		if u == "" {
			u, title = strings.TrimRight(m[0], ".,;:!?。，；：！？）"), ""
		}
		if !seen[u] {
			seen[u] = true
			out = append(out, map[string]any{"url": u, "title": title})
		}
	}
	return out
}

// askLLM is ctx.llm (work.AskLLM).
func (s *Server) askLLM(ctx context.Context, _ string, q work.LLMQuestion) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Minute)
	defer cancel()
	model := q.Model
	if model == "" && !q.Fast {
		model = "default"
	}
	res, agent, err := s.Hub.Ask(ctx, q.Agent, s.defaultAgent(), acpx.CompleteRequest{Prompt: q.Prompt, System: q.System, Model: model, WebSearch: q.WebSearch})
	if err != nil {
		return nil, err
	}
	searches := []map[string]any{}
	for _, x := range res.Searches {
		searches = append(searches, map[string]any{"type": x.Type, "queries": x.Queries, "url": x.URL, "sources": x.Sources})
	}
	return map[string]any{"text": res.Text, "sources": citedLinks(res.Text), "searches": searches, "model": res.Model, "tokens": res.Tokens, "agent": agent}, nil
}
