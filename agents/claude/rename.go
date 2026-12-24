package claude

import (
	"context"
	"encoding/json"
	"os"

	"github.com/gerdr-dev/gerdr/acpx"
)

// rename answers acpx.MethodRename. A running claude is asked (rename_session): it holds the name in memory and writes
// it again later, over a line added behind its back. With none running, the two lines it would write are appended to
// the transcript, where its next process and its /resume list read them.
func (a *Agent) rename(ctx context.Context, p acpx.RenameRequest) error {
	id := string(p.SessionId)
	if s, err := a.session(p.SessionId); err == nil {
		s.mu.Lock()
		pr := s.live()
		id = s.id // p's may be the one from before a /clear
		s.mu.Unlock()
		if pr != nil {
			_, err := pr.control(ctx, map[string]any{"subtype": "rename_session", "title": p.Title})
			return err
		}
	}
	path, err := findTranscript(a.projectsDir(), id, p.Cwd)
	if err != nil {
		return err // nothing said yet
	}
	return appendTitle(path, id, p.Title)
}

func appendTitle(path, id, title string) error {
	var b []byte
	for _, l := range []any{
		struct {
			Type  string `json:"type"`
			Title string `json:"customTitle"`
			ID    string `json:"sessionId"`
		}{"custom-title", title, id},
		struct {
			Type string `json:"type"`
			Name string `json:"agentName"`
			ID   string `json:"sessionId"`
		}{"agent-name", title, id},
	} {
		j, err := json.Marshal(l)
		if err != nil {
			return err
		}
		b = append(append(b, j...), '\n')
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600) // no O_CREATE: only a transcript claude started
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}
