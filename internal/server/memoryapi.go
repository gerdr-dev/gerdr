package server

import (
	"net/http"
	"path/filepath"

	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/memstore"
)

// 设置 →「记忆」：三家 agent 的长期记忆（Gerdr Agent、Claude Code、Codex）and each Gerdr project's shared memory，看、改、删。
// 只认它们记忆目录里的 .md（memstore.Allowed）。
func (s *Server) memoryRoutes(mux *http.ServeMux) {
	roots := func() memstore.Roots {
		r := memstore.DefaultRoots(s.Dir)
		// Each panel's and bot's own memory (work.Runner.PanelMemory / BotMemory): listed and editable like a project's
		if s.Work != nil {
			list, _ := s.Work.AllIntakes()
			for _, in := range list {
				if d, err := s.Work.BotDir(in.Key); err == nil && !in.OwnMemory {
					r.Bots = append(r.Bots, memstore.LayerRoot{Key: in.Key, Name: in.Name, Dir: filepath.Join(d, "memory")})
				}
			}
			for _, key := range s.Work.Projects() {
				if d, err := s.Work.PanelMemoryDir(key); err == nil {
					r.Panels = append(r.Panels, memstore.LayerRoot{Key: key, Name: s.Work.PanelTitle(key), Dir: d})
				}
			}
		}
		return r
	}
	mux.HandleFunc("GET /api/memory", func(w http.ResponseWriter, r *http.Request) {
		var cwds []string
		for _, x := range s.Hub.List() {
			cwds = append(cwds, x.Cwd)
		}
		// The Gerdr projects' shared memories first: they're the ones a person keeps up by hand
		rt := roots()
		stores := memstore.ListProjects(rt, SpaceNames(s.Layout.Get()))
		stores = append(stores, memstore.ListPanels(rt, r.URL.Query().Get("panel"))...)
		stores = append(stores, memstore.ListBots(rt, r.URL.Query().Get("bot"))...)
		stores = append(stores, memstore.List(rt, cwds, native.ProjectMemorySlug)...)
		writeJSON(w, map[string]any{"stores": stores})
	})
	mux.HandleFunc("GET /api/memory/file", func(w http.ResponseWriter, r *http.Request) {
		c, err := memstore.Read(roots(), r.URL.Query().Get("path"))
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"content": c})
	})
	mux.HandleFunc("PUT /api/memory/file", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Path    string `json:"path"`
			Content string `json:"content"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if err := memstore.Write(roots(), b.Path, b.Content); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("DELETE /api/memory/file", func(w http.ResponseWriter, r *http.Request) {
		if err := memstore.Delete(roots(), r.URL.Query().Get("path")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
}
