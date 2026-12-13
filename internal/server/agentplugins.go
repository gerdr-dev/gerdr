package server

import (
	"net/http"
	"slices"

	"github.com/gerdr-dev/gerdr/internal/ext"
)

func (s *Server) agentPluginRoutes(mux *http.ServeMux) {
	m := ext.New(s.Dir)
	mux.HandleFunc("GET /api/agent-plugins", func(w http.ResponseWriter, r *http.Request) {
		list := m.Plugins("default")
		if r.URL.Query().Has("defaults") && s.Config != nil {
			// Sessions started on a paired computer use that computer's default project.
			ids := ext.ReadPluginDefaults(s.Config.Get()).For("default", "")
			for i := range list {
				list[i].DefaultEnabled = slices.Contains(ids, list[i].Name)
			}
		}
		writeJSON(w, list)
	})
	mux.HandleFunc("POST /api/agent-plugins/import-skill", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ URL, Name string }
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		p, err := m.ImportSkillPlugin(r.Context(), b.URL, b.Name)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, p)
	})
	mux.HandleFunc("POST /api/agent-plugins", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ Name, Description, Path string }
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		var p ext.Plugin
		var err error
		if b.Path != "" {
			p, err = m.InstallPlugin(b.Path)
		} else {
			p, err = m.CreatePlugin(b.Name, b.Description)
		}
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, p)
	})
	mux.HandleFunc("DELETE /api/agent-plugins/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := m.ArchivePlugin(r.PathValue("id")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, true)
	})
	for _, method := range []string{"GET", "PUT"} {
		mux.HandleFunc(method+" /api/agent-plugins/{id}/file", func(w http.ResponseWriter, r *http.Request) {
			var b struct{ Content *string }
			if r.Method == "PUT" {
				if err := decode(r, &b); err != nil {
					httpError(w, 400, err.Error())
					return
				}
			}
			q := r.URL.Query()
			out, err := m.PluginFile(q.Get("project"), r.PathValue("id"), q.Get("part"), q.Get("skill"), b.Content)
			if err != nil {
				httpError(w, 400, err.Error())
				return
			}
			writeJSON(w, map[string]string{"content": out})
		})
	}
}
