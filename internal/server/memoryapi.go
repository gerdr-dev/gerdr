package server

import (
	"net/http"

	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/memstore"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// disambiguate adds the project's name to the panels' names that more than one project uses: every project can
// install the same Superagent board, and Settings → Memory listed two 面板「Superagent」 with no way to tell them apart.
// A name used once stays as it is.
func disambiguate(roots []memstore.LayerRoot, projectNames map[string]string) {
	count := map[string]int{}
	for _, r := range roots {
		count[r.Name]++
	}
	for i, r := range roots {
		if count[r.Name] < 2 {
			continue
		}
		p, _ := work.SplitKey(r.Key)
		name := projectNames[p]
		if name == "" {
			name = p
		}
		roots[i].Name = r.Name + " · " + name
	}
}

// 设置 →「记忆」：三家 agent 的长期记忆（Gerdr Agent、Claude Code、Codex）and each Gerdr project's shared memory，看、改、删。
// 只认它们记忆目录里的 .md（memstore.Allowed）。
func (s *Server) memoryRoutes(mux *http.ServeMux) {
	roots := func() memstore.Roots {
		r := memstore.DefaultRoots(s.Dir)
		// Each panel's own memory (work.Runner.PanelMemory): listed and editable like a project's
		if s.Work != nil {
			for _, key := range s.Work.Projects() {
				if d, err := s.Work.PanelMemoryDir(key); err == nil {
					r.Panels = append(r.Panels, memstore.LayerRoot{Key: key, Name: s.Work.PanelTitle(key), Dir: d})
				}
			}
			names := SpaceNames(s.Layout.Get())
			disambiguate(r.Panels, names)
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
