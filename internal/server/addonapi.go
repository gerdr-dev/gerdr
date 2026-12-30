package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gerdr-dev/gerdr/internal/addons"
)

// Add-ons (internal/addons): the installed ones, their files, and the stores they come from.
//
//	GET    /api/addons                         installed add-ons, built, with their service status (?code=0 omits inline code)
//	GET    /api/addons/{id}/code.js            built UI bundle for an add-on (immutable when ?v=<hash> matches)
//	POST   /api/addons/{id}/message            to the add-on's service (g.service.send)
//	POST   /api/addons/{id}/fetch              an HTTP request made by the backend (g.fetch; addonfetch.go)
//	PUT    /api/addons/{id}/enabled            {"enabled": bool}
//	PUT    /api/addons/{id}/settings           {"values": {key: value | null}} (null = back to the default)
//	DELETE /api/addons/{id}                    uninstall (delete its folder)
//	GET    /api/addons/{id}/files/{path...}    a file of its folder (g.asset, the icon)
//	GET    /api/addon-stores                   the stores and what they offer, from the cache (no network)
//	POST   /api/addon-stores                   {"source"}: add one and download it
//	DELETE /api/addon-stores?source=           forget one
//	POST   /api/addon-stores/refresh           {"source"}: download again
//	POST   /api/addon-stores/install           {"source","id","force"}: install or update; 409 code=conflict when
//	                                           it would overwrite a folder not from a store or changed locally
//	GET    /api/addon-stores/file?source=&id=&path=   a file of an add-on in a store (its icon)
//
// Changes to the add-on directory reach the UI through the watcher ("addons" broadcast); store changes are broadcast
// here as "addon_stores" so every open window's store tab follows.
func (s *Server) addonRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/addons", s.addonList)
	mux.HandleFunc("GET /api/addons/{id}/code.js", s.addonCode)
	mux.HandleFunc("POST /api/addons/{id}/message", s.addonMessage)
	mux.HandleFunc("POST /api/addons/{id}/fetch", s.addonFetch)
	mux.HandleFunc("GET /api/addons/{id}/pending", s.addonPending)
	mux.HandleFunc("POST /api/addons/{id}/socket", s.addonSocketOpen)
	mux.HandleFunc("POST /api/addons/{id}/llm", s.addonLLM)
	mux.HandleFunc("GET /api/addons/{id}/llm/models", s.addonLLMModels)
	mux.HandleFunc("GET /api/addons/{id}/socket/{token}", s.addonSocketConnect)
	mux.HandleFunc("POST /api/addons/{id}/answer", s.addonAnswer)
	mux.HandleFunc("PUT /api/addons/{id}/enabled", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Enabled bool `json:"enabled"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if err := s.Addons.SetEnabled(r.PathValue("id"), b.Enabled); err != nil {
			httpError(w, 500, err.Error())
			return
		}
		s.addonsChanged()
		writeJSON(w, map[string]any{"ok": true})
	})
	// project: whose value a per-project setting gets (the page sends its current project); else the caller's
	// project (`gerdr addon config` from an agent: the project it works in, as for every gerdr command).
	mux.HandleFunc("PUT /api/addons/{id}/settings", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Values  map[string]any `json:"values"`
			Project string         `json:"project"`
			Caller  *Caller        `json:"caller"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if b.Project == "" && b.Caller != nil {
			b.Project = s.callerProject(*b.Caller)
		}
		if err := s.Addons.SetSettings(r.PathValue("id"), b.Project, b.Values); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		s.Hub.Broadcast("addons", nil) // right away, not at the watcher's next tick
		writeJSON(w, map[string]any{"ok": true})
	})
	// An add-on's settings as one project sees them (per-project ones: that project's values): the project given, else
	// the one a session belongs to (?session: the live voice add-on reads the long-term memory of the project of the
	// conversation it calls), else the caller's (?from / ?term: `gerdr addon config` printing what it would change).
	mux.HandleFunc("GET /api/addons/{id}/settings", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		p := q.Get("project")
		if p == "" {
			p = s.callerProject(Caller{Session: q.Get("session"), Term: q.Get("term")})
		}
		writeJSON(w, map[string]any{"project": p, "values": s.Addons.SettingsFor(r.PathValue("id"), p)})
	})
	mux.HandleFunc("DELETE /api/addons/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Addons.Uninstall(r.PathValue("id")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		s.addonsChanged()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/addons/{id}/files/{path...}", func(w http.ResponseWriter, r *http.Request) {
		p, err := s.Addons.File(r.PathValue("id"), r.PathValue("path"))
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		serveRaw(w, r, p, false, false)
	})

	mux.HandleFunc("GET /api/addon-stores", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Addons.Stores()) })
	mux.HandleFunc("POST /api/addon-stores", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Source string `json:"source"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		src, err := s.Addons.AddStore(r.Context(), b.Source)
		if src != "" {
			s.Hub.Broadcast("addon_stores", nil) // added even when the download failed: its error shows on it
		}
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"source": src})
	})
	mux.HandleFunc("DELETE /api/addon-stores", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Addons.RemoveStore(r.URL.Query().Get("source")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		s.Hub.Broadcast("addon_stores", nil)
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/addon-stores/refresh", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Source string `json:"source"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		err := s.Addons.RefreshStore(r.Context(), b.Source)
		s.Hub.Broadcast("addon_stores", nil)
		if err != nil {
			httpError(w, 502, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/addon-stores/auto", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Source string `json:"source"`
			On     bool   `json:"on"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if err := s.Addons.SetAutoUpdate(b.Source, b.On); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		s.Hub.Broadcast("addon_stores", nil)
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/addon-stores/install", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Source string `json:"source"`
			ID     string `json:"id"`
			Force  bool   `json:"force"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if err := s.Addons.InstallFromStore(b.Source, b.ID, b.Force); err != nil {
			if errors.Is(err, addons.ErrConflict) {
				writeJSONStatus(w, http.StatusConflict, map[string]any{"error": err.Error(), "code": "conflict"})
				return
			}
			httpError(w, 400, err.Error())
			return
		}
		s.addonsChanged()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/addon-stores/file", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		p, err := s.Addons.StoreFile(q.Get("source"), q.Get("id"), q.Get("path"))
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		serveRaw(w, r, p, false, false)
	})
}

// RunAddonUpdates keeps the add-ons of stores that update by themselves up to date. Only between turns: the update
// restarts the add-on's service, and a turn's model calls may go through it. Terminals don't matter, unlike for an
// update of Gerdr itself (Busy): nothing of theirs is restarted.
func (s *Server) RunAddonUpdates(ctx context.Context) {
	s.Addons.AutoUpdate(ctx, func() bool {
		b := s.busy()
		return b.Turns+b.Waiting+b.Tasks == 0
	}, func() {
		s.Hub.Broadcast("addon_stores", nil)
		s.addonsChanged()
	})
}

// addonsChanged: tell the windows and the services now rather than at the watcher's next tick, so the button
// pressed shows its result right away.
func (s *Server) addonsChanged() {
	s.Hub.Broadcast("addons", nil)
	if s.AddonSvc != nil {
		go s.AddonSvc.Sync()
	}
}

func (s *Server) addonList(w http.ResponseWriter, r *http.Request) {
	noCode := r.URL.Query().Get("code") == "0"
	type view struct {
		*addons.Addon
		HasCode bool                  `json:"hasCode,omitempty"`
		Service *addons.ServiceStatus `json:"service,omitempty"`
	}
	out := []view{}
	for _, a := range s.Addons.List() {
		item := a
		hasCode := a.Code != ""
		if noCode && hasCode {
			cp := *a
			cp.Code = ""
			item = &cp
		}
		v := view{Addon: item, HasCode: noCode && hasCode}
		if s.AddonSvc != nil {
			v.Service = s.AddonSvc.Status(a.ID)
		}
		out = append(out, v)
	}
	writeJSON(w, out)
}

func (s *Server) addonCode(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	for _, a := range s.Addons.List() {
		if a.ID != id {
			continue
		}
		if a.Code == "" || a.Disabled {
			httpError(w, 404, "add-on has no code")
			return
		}
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		if a.Hash != "" && r.URL.Query().Get("v") == a.Hash {
			w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		_, _ = w.Write([]byte(a.Code))
		return
	}
	httpError(w, 404, "no such add-on")
}

func (s *Server) addonMessage(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Data json.RawMessage `json:"data"`
	}
	if err := decode(r, &b); err != nil {
		httpError(w, 400, err.Error())
		return
	}
	if len(b.Data) == 0 {
		b.Data = json.RawMessage("null")
	}
	line, _ := json.Marshal(map[string]any{"type": "message", "data": b.Data})
	if err := s.AddonSvc.Send(r.PathValue("id"), line); err != nil {
		httpError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}
