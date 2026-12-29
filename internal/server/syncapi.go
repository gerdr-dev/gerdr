package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/artifacts"
	ev "github.com/gerdr-dev/gerdr/internal/events"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/objstore"
	"github.com/gerdr-dev/gerdr/internal/syncer"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// Folder sync with object storage (internal/syncer, docs/dev/SYNC.md): Settings → Storage, `gerdr storage` / `gerdr
// sync`, and ctx.sync, where a panel says which of its folders go.
//
//	GET    /api/sync                    {computer, storages, syncs}; secrets never leave
//	POST   /api/sync                    {op: set|place|pause|resume|now|remove, id, …}
//	POST   /api/sync/storages           add or change one (tested first); answers it
//	POST   /api/sync/storages/{id}/test
//	DELETE /api/sync/storages/{id}
//
// Every change of a sync's status is broadcast as "sync".

// SyncHooks is what the syncs need from this server; made before the server is (cmd/gerdr), so it takes a pointer.
func SyncHooks(s **Server, log *slog.Logger) syncer.Hooks {
	return syncer.Hooks{
		Log:   log,
		Trash: func(full string) error { return work.Trash(filepath.Join((*s).Dir, "sync"), full) },
		Merge: func(ctx context.Context, panel, fn string, in syncer.MergeInput) (string, bool) {
			srv := *s
			if srv.Work == nil || panel == "" {
				return "", false
			}
			ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			var input map[string]any
			b, _ := json.Marshal(in)
			_ = json.Unmarshal(b, &input)
			out, err := srv.Work.Start(panel, fn, input).Wait(ctx)
			if err != nil {
				log.Warn("sync: merge function failed; both versions kept", "panel", panel, "fn", fn, "path", in.Path, "err", err)
				return "", false
			}
			text, ok := out.(string)
			return text, ok
		},
		Wrote: func(sp syncer.Spec, full string) {
			srv := *s
			if sp.Panel == "" {
				return
			}
			// A folder of the panel's came with its identity: this computer finds it by its key from now on
			if meta := filepath.Dir(full); srv.Artifacts != nil && filepath.Base(full) == "folder.json" && filepath.Base(meta) == artifacts.Meta {
				srv.Artifacts.Adopt(filepath.Dir(meta), sp.Panel)
			}
			if srv.Work == nil || srv.Work.Changed == nil {
				return
			}
			dir, err := srv.Work.Dir(sp.Panel)
			if err != nil {
				return
			}
			if rel, err := filepath.Rel(dir, full); err == nil && filepath.IsLocal(rel) {
				srv.Work.Changed(sp.Panel, filepath.ToSlash(rel))
			}
		},
		Changed: func(st syncer.Status) {
			if h := (*s).Hub; h != nil {
				h.Broadcast("sync", st)
			}
			// The panel's page follows it as it follows its files: usePanelChange("sync")
			if w := (*s).Work; w != nil && w.Changed != nil && st.Panel != "" {
				w.Changed(st.Panel, "sync")
			}
		},
		// The panel's triggers on "gerdr/sync.attention": folders to place or to find again, conflicts come or gone
		Attention: func(st syncer.Status) {
			srv := *s
			if srv.Work == nil || st.Panel == "" {
				return
			}
			data, _ := json.Marshal(map[string]any{"unplaced": st.Unplaced, "missing": st.Missing, "conflicts": st.Conflicts})
			now := time.Now().UnixMilli()
			srv.Work.DispatchSession(st.Panel, ev.Event{ID: fmt.Sprintf("sync:%s:%d", st.ID, now), Source: work.SessionSource, Kind: "sync.attention", Key: st.Panel, Data: data, At: now})
		},
	}
}

func (s *Server) syncRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sync", func(w http.ResponseWriter, r *http.Request) {
		_, name := s.Sync.Me()
		writeJSON(w, map[string]any{"computer": name, "storages": s.Sync.Storages(), "syncs": s.Sync.List()})
	})
	mux.HandleFunc("POST /api/sync/storages", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			objstore.Storage
			Secret string `json:"secret"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		b.Storage.Secret = strings.TrimSpace(b.Secret)
		ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
		defer cancel()
		st, err := s.Sync.PutStorage(ctx, b.Storage)
		if err != nil {
			httpError(w, 400, storageError(err))
			return
		}
		writeJSON(w, st)
	})
	mux.HandleFunc("POST /api/sync/storages/{id}/test", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
		defer cancel()
		if err := s.Sync.TestStorage(ctx, r.PathValue("id")); err != nil {
			httpError(w, 400, storageError(err))
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("DELETE /api/sync/storages/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Sync.RemoveStorage(r.PathValue("id")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/sync", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			syncer.Spec
			Op      string `json:"op"`
			Deletes bool   `json:"deletes"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		var err error
		switch b.Op {
		case "set":
			for n, d := range b.Roots {
				b.Roots[n] = resolvePath(d, "")
			}
			err = s.Sync.Set(b.Spec)
		case "place":
			err = s.Sync.Place(b.ID, b.Roots)
		case "pause", "resume":
			err = s.Sync.Pause(b.ID, b.Op == "pause")
		case "now":
			err = s.Sync.Now(b.ID, b.Deletes)
		case "remove":
			err = s.Sync.Remove(b.ID)
		default:
			err = fmt.Errorf("unknown op %q", b.Op)
		}
		if err != nil {
			httpError(w, 400, storageError(err))
			return
		}
		s.Hub.Broadcast("sync", nil) // the list itself may have changed
		st, _ := s.Sync.Get(b.ID)
		writeJSON(w, st)
	})
}

// storageError says the common ones in the person's language, the server's own words after them.
func storageError(err error) string {
	var e *objstore.Error
	switch {
	case errors.Is(err, objstore.ErrNoConditions):
		return i18n.S("这个存储不支持「没被改过才写入」（If-Match / If-None-Match），多台电脑同步会互相盖掉，不能用", "This storage doesn't support conditional writes (If-Match / If-None-Match); computers syncing through it would overwrite each other, so it can't be used")
	case errors.As(err, &e):
		switch e.Code {
		case "InvalidAccessKeyId", "SignatureDoesNotMatch":
			return i18n.S("Access Key 或 Secret Key 不对：", "Wrong access key or secret key: ") + e.Error()
		case "NoSuchBucket":
			return i18n.S("没有这个存储桶：", "No such bucket: ") + e.Error()
		case "AccessDenied":
			return i18n.S("这个 Key 没有权限（要能读、写、列出、删除）：", "This key isn't allowed to (it needs read, write, list and delete): ") + e.Error()
		}
	case errors.Is(err, context.DeadlineExceeded):
		return i18n.S("连不上：等了太久没有回应", "Can't reach it: no answer")
	}
	return err.Error()
}

// panelSync is ctx.sync (work.Syncs): one sync per panel, its id the panel's key.
type panelSync struct{ m *syncer.Manager }

func (p panelSync) Info() map[string]any {
	id, name := p.m.Me()
	return map[string]any{"computer": map[string]any{"id": id, "name": name}, "storages": p.m.Storages()}
}

func (p panelSync) Get(panel string) any {
	if st, ok := p.m.Get(panel); ok {
		return st
	}
	return nil
}

func (p panelSync) Set(panel string, o work.SyncOptions) error {
	return p.m.Set(syncer.Spec{ID: panel, Panel: panel, Storage: o.Storage, Name: o.Name, Roots: o.Roots, Merge: o.Merge})
}
func (p panelSync) Place(panel string, roots map[string]string) error { return p.m.Place(panel, roots) }
func (p panelSync) Pause(panel string, on bool) error                 { return p.m.Pause(panel, on) }
func (p panelSync) Now(panel string, deletes bool) error              { return p.m.Now(panel, deletes) }
func (p panelSync) Off(panel string) error                            { return p.m.Remove(panel) }
func (p panelSync) Peek(ctx context.Context, storage, name string) (any, error) {
	return p.m.Peek(ctx, storage, name)
}
