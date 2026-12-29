package work

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

// Syncs is ctx.sync: this panel's folders kept the same as a copy in object storage, and so on every computer with the
// panel (internal/syncer, docs/dev/SYNC.md). The server has it (server/syncapi.go). One sync per panel.
type Syncs interface {
	Info() map[string]any // {computer: {id, name}, storages}
	Get(panel string) any // syncer.Status; nil = none
	Set(panel string, o SyncOptions) error
	Place(panel string, roots map[string]string) error
	Pause(panel string, on bool) error
	Now(panel string, deletes bool) error
	Off(panel string) error
	Peek(ctx context.Context, storage, name string) (any, error)
}

// SyncOptions is ctx.sync.set's argument.
type SyncOptions struct {
	Storage string            `json:"storage"`
	Name    string            `json:"name"`
	Roots   map[string]string `json:"roots"`
	Merge   string            `json:"merge"`
}

// Trash puts a file or folder into the system Trash, or where there is none into .trash/ in root.
func Trash(root, full string) error { return trash(root, full) }

func (r *runner) syncObject() map[string]any {
	y := r.r.Syncs
	must := func(err error) {
		if err != nil {
			r.throw(fmt.Errorf("ctx.sync: %w", err))
		}
	}
	need := func() {
		if y == nil {
			must(errors.New("not available here (needs Gerdr's server)"))
		}
	}
	plainOf := func(v any) any {
		b, err := json.Marshal(v)
		must(err)
		var out any
		must(json.Unmarshal(b, &out))
		return out
	}
	key := PanelKey(SplitKey(r.project))
	return map[string]any{
		"info": func() any { need(); return plainOf(y.Info()) },
		"get":  func() any { need(); return plainOf(y.Get(key)) },
		"set": func(arg jsValue) any {
			need()
			var o SyncOptions
			must(r.opts(arg, &o))
			for n, d := range o.Roots {
				p, err := expandPath(d)
				must(err)
				o.Roots[n] = p
			}
			must(y.Set(key, o))
			return plainOf(y.Get(key))
		},
		"place": func(arg jsValue) any {
			need()
			var roots map[string]string
			must(r.opts(arg, &roots))
			must(y.Place(key, roots))
			return plainOf(y.Get(key))
		},
		"pause": func(on bool) { need(); must(y.Pause(key, on)) },
		"now": func(arg jsValue) {
			need()
			var o struct {
				Deletes bool `json:"deletes"`
			}
			must(r.opts(arg, &o))
			must(y.Now(key, o.Deletes))
		},
		"off": func() { need(); must(y.Off(key)) },
		"peek": func(arg jsValue) any {
			need()
			var o struct{ Storage, Name string }
			must(r.opts(arg, &o))
			v, err := y.Peek(r.ctx, o.Storage, o.Name)
			must(err)
			return plainOf(v)
		},
	}
}
