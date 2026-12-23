package work

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// ctx.browser: web pages a function works on by itself, for sites with no API: read a list, fill in a form. The same
// pages and actions as `gerdr browser` (internal/chromeext), so what an agent can do in a page a function can too.
//
//	const p = await ctx.browser.open({ url, profile?, chrome?, show?, keep?, width?, height? })
//	await p.act("click", { target: "e12" })     any `gerdr browser` action, its arguments as the CLI's → { text, image? }
//	await p.cdp("Page.captureScreenshot", {…})  any DevTools command → its result
//	await p.eval("document.title")              JavaScript in the page → its value
//	p.listen("/api/list"); await p.responses("/api/list", { min: 1, timeout: 30000 })   what the page itself fetched
//	p.url(); await p.show(); await p.close({ keep? })
//
// The browser is the project's own (docs/dev/BROWSER-PANE.md), shared with its agents and the Browser pane; profile
// names another one of the project's, with sign-ins of its own: one per account. chrome: true (or a profile's id) opens
// in the user's own Chrome through the extension, which asks them the first time a site is used.
//
// Pages close when the run ends, whatever way it ends, unless `keep` (at open, or p.keep()) leaves one for the user.

// Browser opens pages for functions; the server has the browsers.
type Browser interface {
	Open(ctx context.Context, panel, session string, o BrowserOpen) (BrowserPage, error)
	// Chrome: the user's own Chrome profiles that are connected: { id, name, email, sites, last_active }.
	Chrome() []map[string]any
	// Profiles: the names of the project's own browsers that exist (used before), beside its main one.
	Profiles(panel string) []string
}

type BrowserOpen struct {
	URL     string
	Profile string
	Chrome  string // "" = the project's browser; "*" = whichever Chrome profile the site is allowed in, else its id
	Show    bool
	Width   int
	Height  int
}

type BrowserPage interface {
	ID() int
	URL() string
	Act(ctx context.Context, action string, args json.RawMessage) (map[string]any, error)
	CDP(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, error)
	Eval(ctx context.Context, expr string) (json.RawMessage, error)
	Listen(pattern string)
	Responses(ctx context.Context, pattern string, min int, timeout time.Duration) ([]map[string]any, error)
	Show()
	Close(keep bool)
}

type openPage struct {
	p      BrowserPage
	keep   bool
	closed bool
}

func (o *openPage) close(keep bool) {
	if !o.closed {
		o.closed = true
		o.p.Close(keep)
	}
}

func (r *runner) browserObject() map[string]any {
	need := func() Browser {
		if r.r.Browser == nil {
			r.throw(errors.New("ctx.browser: not available here (needs Gerdr's server)"))
		}
		return r.r.Browser
	}
	return map[string]any{
		"open": func(o map[string]any) *promise {
			b := need()
			str := func(k string) string { s, _ := o[k].(string); return s }
			q := BrowserOpen{URL: str("url"), Profile: str("profile"), Chrome: str("chrome"), Width: intOf(o["width"], 0), Height: intOf(o["height"], 0)}
			q.Show, _ = o["show"].(bool)
			if on, _ := o["chrome"].(bool); on {
				q.Chrome = "*"
			}
			p, err := b.Open(r.ctx, r.project, callerOf(r.ctx), q)
			if err != nil {
				return r.rejected(err)
			}
			op := &openPage{p: p}
			op.keep, _ = o["keep"].(bool)
			r.pages = append(r.pages, op)
			return r.resolved(r.pageObject(op))
		},
		"chrome":   func() []map[string]any { return need().Chrome() },
		"profiles": func() []string { return need().Profiles(r.project) },
	}
}

func (r *runner) pageObject(op *openPage) jsValue {
	p := op.p
	// JSON through the engine's own parser, not Go maps: a page's answer can be megabytes
	parsed := func(b json.RawMessage, err error) *promise {
		if err != nil {
			return r.rejected(err)
		}
		if len(b) == 0 {
			b = json.RawMessage("null")
		}
		v, err := r.rt.ParseJSONString(string(b))
		if err != nil {
			return r.rejected(err)
		}
		return r.resolved(v)
	}
	raw := func(v jsValue) (json.RawMessage, error) {
		if v.IsNullish() {
			return json.RawMessage("{}"), nil
		}
		return json.Marshal(toPlain(r.toGo(v)))
	}
	// A run holds no page it closed: another may be working in that window by now
	open := func(f func() *promise) *promise {
		if op.closed {
			return r.rejected(errors.New("this page was closed: open it again"))
		}
		return f()
	}
	return r.obj(map[string]any{
		"id": p.ID(),
		"act": func(action string, args jsValue) *promise {
			return open(func() *promise {
				a, err := raw(args)
				if err != nil {
					return r.rejected(err)
				}
				res, err := p.Act(r.ctx, action, a)
				if err != nil {
					return r.rejected(err)
				}
				return r.resolved(res)
			})
		},
		"cdp": func(method string, params jsValue) *promise {
			return open(func() *promise {
				a, err := raw(params)
				if err != nil {
					return r.rejected(err)
				}
				return parsed(p.CDP(r.ctx, method, a))
			})
		},
		"eval": func(expr string) *promise {
			return open(func() *promise { return parsed(p.Eval(r.ctx, expr)) })
		},
		"url": func() string {
			if op.closed {
				r.throw(errors.New("this page was closed: open it again"))
			}
			return p.URL()
		},
		"listen": func(pattern string) {
			if pattern == "" {
				r.throw(errors.New("listen(pattern): a part of the address to keep the answers of"))
			}
			p.Listen(pattern)
		},
		"responses": func(pattern string, o map[string]any) *promise {
			return open(func() *promise {
				list, err := p.Responses(r.ctx, pattern, intOf(o["min"], 1), time.Duration(intOf(o["timeout"], 0))*time.Millisecond)
				if err != nil {
					return r.rejected(err)
				}
				// json: the text parsed, when it is JSON
				for _, x := range list {
					if s, _ := x["text"].(string); len(s) > 1 && (s[0] == '{' || s[0] == '[') {
						if v, err := r.rt.ParseJSONString(s); err == nil {
							x["json"] = v
						}
					}
				}
				arr := make([]any, len(list))
				for i, x := range list {
					arr[i] = r.obj(x)
				}
				return r.resolved(arr)
			})
		},
		"show": func() *promise {
			return open(func() *promise { p.Show(); return r.resolved(nil) })
		},
		"keep": func() { op.keep = true },
		"close": func(o map[string]any) *promise {
			keep, _ := o["keep"].(bool)
			op.close(keep)
			return r.resolved(nil)
		},
	})
}

// BrowserProfileName checks a name for one of the project's browsers: it is a directory and part of a key.
func BrowserProfileName(s string) error {
	if s == "" || len(s) > 64 {
		return fmt.Errorf("invalid browser profile %q: 1 to 64 characters", s)
	}
	for _, c := range s {
		if c != '-' && c != '_' && (c < '0' || c > '9') && (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') {
			return fmt.Errorf("invalid browser profile %q: letters, digits, - and _ only", s)
		}
	}
	return nil
}
