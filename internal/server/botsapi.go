package server

import (
	"context"
	"net/http"
	"time"

	"github.com/gerdr-dev/gerdr/internal/work"
)

// Settings → Bots: every panel's intakes (internal/work/intake.go), making / changing / removing the person's own
// prompt bots (work/bot.go), switching any intake off, and handing one something to try it. docs/dev/INTAKES.md.
func (s *Server) botRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/bots", func(w http.ResponseWriter, r *http.Request) {
		if s.Work == nil {
			writeJSON(w, map[string]any{"list": []any{}, "panels": []any{}})
			return
		}
		list, errs := s.Work.AllIntakes()
		bad := map[string]string{}
		for k, err := range errs {
			bad[k] = err.Error()
		}
		type panel struct {
			Key   string `json:"key"`
			Title string `json:"title"`
		}
		panels := []panel{}
		for _, key := range s.Work.Projects() {
			title := key
			if c, err := s.Work.UIConfig(key); err == nil {
				if t, _ := c["title"].(string); t != "" {
					title = t
				}
			}
			panels = append(panels, panel{key, title})
		}
		writeJSON(w, map[string]any{"list": list, "panels": panels, "errors": bad})
	})
	mux.HandleFunc("POST /api/bots", func(w http.ResponseWriter, r *http.Request) {
		var b work.BotSpec
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		in, err := s.Work.SaveBot(b)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"bot": in})
	})
	mux.HandleFunc("DELETE /api/bots", func(w http.ResponseWriter, r *http.Request) {
		if s.Work == nil {
			httpError(w, 400, "no panels")
			return
		}
		if err := s.Work.RemoveBot(r.URL.Query().Get("key")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/bots/off", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Key string `json:"key"`
			Off bool   `json:"off"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		if err := s.Work.SetIntakeOff(b.Key, b.Off); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// An empty conversation with a bot (a prompt bot, or a function bot with an open function): its group's + in a panel's list
	mux.HandleFunc("POST /api/bots/open", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Key string `json:"key"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		res, err := s.Work.OpenBot(r.Context(), b.Key)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"result": res})
	})
	// Hand a bot or any intake something (the page's 试一下 box; `gerdr panel intake` / `gerdr bot send` for a prompt bot,
	// which needs the server to open its conversation).
	mux.HandleFunc("POST /api/bots/send", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Key   string         `json:"key"`
			Text  string         `json:"text"`
			Files []any          `json:"files,omitempty"`
			From  map[string]any `json:"from,omitempty"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		if b.From == nil {
			b.From = map[string]any{"label": "Settings → Bots"}
		}
		input := map[string]any{"text": b.Text, "from": b.From}
		if len(b.Files) > 0 {
			input["files"] = b.Files
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		res, err := s.Work.SendIntake(ctx, b.Key, input, "")
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"result": res})
	})
}
