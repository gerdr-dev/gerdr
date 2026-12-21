package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sort"
	"strings"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

// uiSessionSummary is the UI-facing projection of hub.Summary for /api/hello?slim=1 and /api/sessions?slim=1.
// It omits server-internal persistence and panel-backend fields (lastText, skillDirs, systemFile, titleKey,
// ctxTokens/ctxWindow duplicates, notes, etc.) that the browser UI never reads.
type uiSessionSummary struct {
	ID             string            `json:"id"`
	Agent          string            `json:"agent"`
	AgentSessionID string            `json:"agentSessionId"`
	Cwd            string            `json:"cwd"`
	Workdir        string            `json:"workdir,omitempty"`
	Title          string            `json:"title,omitempty"`
	CustomTitle    bool              `json:"customTitle,omitempty"`
	TitleFixed     bool              `json:"titleFixed,omitempty"`
	CreatedAt      int64             `json:"createdAt"`
	UpdatedAt      int64             `json:"updatedAt"`
	Mode           string            `json:"mode,omitempty"`
	Config         map[string]string `json:"config,omitempty"`
	Tags           map[string]string `json:"tags,omitempty"`
	Parent         string            `json:"parent,omitempty"`
	ReportTo       string            `json:"reportTo,omitempty"`
	Project        string            `json:"project,omitempty"`
	ArtifactsDir   string            `json:"artifactsDir,omitempty"`
	Muted          bool              `json:"muted,omitempty"`
	ActivePlugins  *string           `json:"activePlugins,omitempty"`
	Status         string            `json:"status"`
	Error          string            `json:"error,omitempty"`
	Login          string            `json:"login,omitempty"`
	OptsKey        string            `json:"optsKey,omitempty"`
	ModeID         string            `json:"modeId,omitempty"`
	OptValues      map[string]any    `json:"optValues,omitempty"`
	CommandsKey    string            `json:"commandsKey,omitempty"`
	CommandsCached bool              `json:"commandsCached,omitempty"`
	Pending        int               `json:"pending"`
	LastSeq        int64             `json:"lastSeq"`
	Tasks          []acpx.Task       `json:"tasks,omitempty"`
	Turn           *hub.TurnInfo     `json:"turn,omitempty"`
	Context        *hub.ContextInfo  `json:"context,omitempty"`
	Base           string            `json:"base,omitempty"`
	Branch         string            `json:"branch,omitempty"`
	Waiting        string            `json:"waiting,omitempty"`
	WaitingSince   int64             `json:"waitingSince,omitempty"`
	WaitingKind    string            `json:"waitingKind,omitempty"`
	Quiet          bool              `json:"quiet,omitempty"`
}

func slimSummary(s hub.Summary) uiSessionSummary {
	return uiSessionSummary{
		ID:             s.ID,
		Agent:          s.Agent,
		AgentSessionID: s.AgentSessionID,
		Cwd:            s.Cwd,
		Workdir:        s.Workdir,
		Title:          s.Title,
		CustomTitle:    s.CustomTitle,
		TitleFixed:     s.TitleFixed,
		CreatedAt:      s.CreatedAt,
		UpdatedAt:      s.UpdatedAt,
		Mode:           s.Mode,
		Config:         s.Config,
		Tags:           s.Tags,
		Parent:         s.Parent,
		ReportTo:       s.ReportTo,
		Project:        s.Project,
		ArtifactsDir:   s.ArtifactsDir,
		Muted:          s.Muted,
		ActivePlugins:  s.ActivePlugins,
		Status:         s.Status,
		Error:          s.Error,
		Login:          s.Login,
		OptsKey:        s.OptsKey,
		ModeID:         s.ModeID,
		OptValues:      s.OptValues,
		CommandsKey:    s.CommandsKey,
		CommandsCached: s.CommandsCached,
		Pending:        s.Pending,
		LastSeq:        s.LastSeq,
		Tasks:          s.Tasks,
		Turn:           s.Turn,
		Context:        s.Context,
		Base:           s.Base,
		Branch:         s.Branch,
		Waiting:        s.Waiting,
		WaitingSince:   s.WaitingSince,
		WaitingKind:    s.WaitingKind,
		Quiet:          s.Quiet,
	}
}

var nonUISessionFields = map[string]bool{
	"lastText":       true,
	"skillDirs":      true,
	"systemFile":     true,
	"skillsSeen":     true,
	"contextSent":    true,
	"titleStale":     true,
	"titleKey":       true,
	"pluginTitleFor": true,
	"syncedSize":     true,
	"gerdrOnly":      true,
	"fork":           true,
	"rewound":        true,
	"cleared":        true,
	"handoff":        true,
	"skillUpdates":   true,
	"notes":          true,
	"ctxTokens":      true,
	"ctxWindow":      true,
	"ctxCached":      true,
	"byPerson":       true,
	"personSaid":     true,
	"stopReason":     true,
	"stopError":      true,
}

func slimSessions(list []any) []any {
	out := make([]any, len(list))
	for i, item := range list {
		switch v := item.(type) {
		case hub.Summary:
			out[i] = slimSummary(v)
		case *hub.Summary:
			if v != nil {
				out[i] = slimSummary(*v)
			}
		case map[string]any:
			cp := make(map[string]any, len(v))
			for k, val := range v {
				if !nonUISessionFields[k] {
					cp[k] = val
				}
			}
			out[i] = cp
		default:
			out[i] = item
		}
	}
	return out
}

type sessionMeta struct {
	id        string
	updatedAt int64
	status    string
	parent    string
}

func extractSessionMeta(item any) sessionMeta {
	switch v := item.(type) {
	case hub.Summary:
		return sessionMeta{id: v.ID, updatedAt: v.UpdatedAt, status: v.Status, parent: v.Parent}
	case uiSessionSummary:
		return sessionMeta{id: v.ID, updatedAt: v.UpdatedAt, status: v.Status, parent: v.Parent}
	case map[string]any:
		var m sessionMeta
		if s, ok := v["id"].(string); ok {
			m.id = s
		}
		switch u := v["updatedAt"].(type) {
		case float64:
			m.updatedAt = int64(u)
		case int64:
			m.updatedAt = u
		}
		if s, ok := v["status"].(string); ok {
			m.status = s
		}
		if s, ok := v["parent"].(string); ok {
			m.parent = s
		}
		return m
	}
	return sessionMeta{}
}

// layoutSessionIDs collects every sessionId referenced in the Code layout, any panel layout, or the unread set.
func layoutSessionIDs(layoutRaw json.RawMessage, panelLayouts map[string]json.RawMessage, unread map[string]bool) map[string]bool {
	ids := map[string]bool{}
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if sid, ok := x["sessionId"].(string); ok && sid != "" {
				ids[sid] = true
			}
			for _, child := range x {
				walk(child)
			}
		case []any:
			for _, child := range x {
				walk(child)
			}
		}
	}
	if len(layoutRaw) > 0 {
		var parsed any
		if json.Unmarshal(layoutRaw, &parsed) == nil {
			walk(parsed)
		}
	}
	for _, raw := range panelLayouts {
		if len(raw) == 0 {
			continue
		}
		var parsed any
		if json.Unmarshal(raw, &parsed) == nil {
			walk(parsed)
		}
	}
	for id, on := range unread {
		if on && id != "" {
			ids[id] = true
		}
	}
	return ids
}

// recentSessions returns the top `limit` sessions by updatedAt plus every active (non-idle) session,
// every session referenced in keepIDs (layouts / unread), and the parents of any kept child session.
func recentSessions(list []any, limit int, keepIDs map[string]bool) ([]any, bool) {
	if limit <= 0 || len(list) <= limit {
		return list, false
	}
	metas := make([]sessionMeta, len(list))
	order := make([]int, len(list))
	for i, item := range list {
		metas[i] = extractSessionMeta(item)
		order[i] = i
	}
	sort.SliceStable(order, func(i, j int) bool {
		return metas[order[i]].updatedAt > metas[order[j]].updatedAt
	})
	want := make(map[string]bool, limit+len(keepIDs))
	for i := 0; i < limit && i < len(order); i++ {
		if id := metas[order[i]].id; id != "" {
			want[id] = true
		}
	}
	for id := range keepIDs {
		want[id] = true
	}
	for _, m := range metas {
		if m.id != "" && m.status != "" && m.status != hub.StIdle {
			want[m.id] = true
		}
	}
	// Keep parent sessions of any selected child so subagent rows stay attached.
	for _, m := range metas {
		if want[m.id] && m.parent != "" {
			want[m.parent] = true
		}
	}
	out := make([]any, 0, len(want))
	for i, item := range list {
		if want[metas[i].id] {
			out = append(out, item)
		}
	}
	return out, len(out) < len(list)
}

// writeJSONETag encodes v as JSON with a content-hash ETag so repeat fetches return 304 Not Modified.
func writeJSONETag(w http.ResponseWriter, r *http.Request, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		httpError(w, 500, err.Error())
		return
	}
	sum := sha256.Sum256(b)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache")
	if inm := r.Header.Get("If-None-Match"); inm != "" {
		for _, part := range strings.Split(inm, ",") {
			p := strings.TrimSpace(part)
			if p == etag || p == "W/"+etag || p == "*" {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(b)
}
