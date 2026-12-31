package server

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/internal/hub"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/secretbox"
)

// Secrets agents use without reading them (internal/secretbox, docs/dev/SECRETS.md). Kept in the Bridge, whose browser
// actions copy them from pages and fill them in; these routes are the other two ends:
//
//	GET  /api/sessions/{id}/secrets?ref=   → {answer?: {saved, empty}}: whether a card was filled in
//	POST /api/sessions/{id}/secrets {ref, for, values: [{name, value}], tell} → {saved, empty}: the card's save. Under
//	     the session's path, so a conversation on another computer keeps them there. {allow: [name]} in place of values:
//	     ones already held may go to for as well (`gerdr secret allow`)
//	GET  /api/secrets?from=…               → {list}: names, never values
//	POST /api/secrets/use {names, command} → {values}: for `gerdr secret run`, which starts the command
//	POST /api/secrets/remove {name}

// secretOwner: whose secrets a caller's are. The conversation's, not the project's: two workers of one panel each call
// theirs "token", and one would get the other's.
func (s *Server) secretOwner(c Caller) string {
	if c.Session != "" {
		return c.Session
	}
	return "project:" + s.browserScope(c)
}

func (s *Server) secretRoutes(mux *http.ServeMux) {
	if s.Browser == nil {
		return
	}
	box := s.Browser.Secrets
	mux.HandleFunc("GET /api/sessions/{id}/secrets", s.sessionOp(func(r *http.Request, sess *hub.Session) (any, error) {
		if a, ok := box.Answered(sess.ID(), r.URL.Query().Get("ref")); ok {
			return map[string]any{"answer": a}, nil
		}
		return map[string]any{}, nil
	}))
	mux.HandleFunc("POST /api/sessions/{id}/secrets", s.sessionOp(func(r *http.Request, sess *hub.Session) (any, error) {
		var b struct {
			Ref    string   `json:"ref"`
			For    []string `json:"for"`
			Values []struct {
				Name  string `json:"name"`
				Value string `json:"value"`
			} `json:"values"`
			Allow []string `json:"allow"`
			// Tell the conversation (a card of `gerdr secret ask`); a panel's card tells its own worker
			Tell bool `json:"tell"`
		}
		if err := decode(r, &b); err != nil {
			return nil, err
		}
		uses, err := secretbox.Uses(b.For)
		if err != nil {
			return nil, err
		}
		ans := secretbox.Answer{Saved: []string{}, Empty: []string{}}
		for _, v := range b.Values {
			if err := secretbox.CheckName(v.Name); err != nil {
				return nil, err
			}
		}
		if len(b.Allow) > 0 {
			if err := box.Allow(sess.ID(), b.Allow, uses); err != nil {
				return nil, err
			}
			ans.Saved = append(ans.Saved, b.Allow...)
		}
		for _, v := range b.Values {
			val := strings.TrimSpace(v.Value)
			if val == "" {
				ans.Empty = append(ans.Empty, v.Name)
				continue
			}
			if err := box.Keep(sess.ID(), v.Name, val, uses); err != nil {
				return nil, err
			}
			ans.Saved = append(ans.Saved, v.Name)
		}
		if len(ans.Saved) == 0 {
			return nil, fmt.Errorf("%s", i18n.S("一个都没填", "Nothing was filled in"))
		}
		if b.Tell {
			text := fmt.Sprintf("The user filled in the secrets you asked for with gerdr secret ask. Saved: %s.", strings.Join(ans.Saved, ", "))
			if len(ans.Empty) > 0 {
				text += " Left empty: " + strings.Join(ans.Empty, ", ") + "."
			}
			fold := i18n.S("密钥已保存：", "Secrets saved: ") + strings.Join(ans.Saved, ", ")
			if len(b.Allow) > 0 {
				text = fmt.Sprintf("The user agreed to what you asked for with gerdr secret allow: %s may now also go to %s.", strings.Join(b.Allow, ", "), strings.Join(uses, ", "))
				fold = i18n.S("同意了密钥的新用途：", "Agreed to a secret's new use: ") + strings.Join(b.Allow, ", ")
			}
			text += " You can't see the values; use them by name (gerdr secret run, or {{secret:name}} in gerdr browser fill). Carry on."
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
			defer cancel()
			if _, err := sess.SendWith(ctx, []acp.ContentBlock{acp.TextBlock(text)}, hub.SendOpts{Fold: fold}); err != nil {
				return nil, err
			}
		}
		if b.Ref != "" {
			box.SetAnswer(sess.ID(), b.Ref, ans)
		}
		return ans, nil
	}))
	mux.HandleFunc("GET /api/secrets", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"list": box.List(s.secretOwner(callerOf(r)))})
	})
	mux.HandleFunc("POST /api/secrets/use", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Names   []string `json:"names"`
			Command string   `json:"command"`
			Caller
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		out := map[string]string{}
		for _, n := range b.Names {
			v, err := box.Get(s.secretOwner(b.Caller), n, secretbox.Command(b.Command))
			if err != nil {
				httpError(w, 400, err.Error())
				return
			}
			out[n] = v
		}
		writeJSON(w, map[string]any{"values": out})
	})
	mux.HandleFunc("POST /api/secrets/remove", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Name string `json:"name"`
			Caller
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if !box.Remove(s.secretOwner(b.Caller), b.Name) {
			httpError(w, 404, fmt.Sprintf(i18n.S("没有叫 %q 的密钥", "No secret called %q"), b.Name))
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
}
