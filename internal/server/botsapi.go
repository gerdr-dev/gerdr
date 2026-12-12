package server

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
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
		// Two projects' installs of one panel had the same heading (Superagent, Superagent): the project tells them apart
		seen := map[string]int{}
		for _, p := range panels {
			seen[p.Title]++
		}
		for i, p := range panels {
			if proj, _, ok := strings.Cut(p.Key, "/"); ok && seen[p.Title] > 1 {
				panels[i].Title = proj + " · " + p.Title
			}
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
	// A bot's main conversation (its row in the list, when it has one: Intake.Main), started when a prompt bot has none
	// A bot's own layer (work/botlayer.go): its MCP servers and switched-off names, and its own skills
	botSkills := func(w http.ResponseWriter, key string) {
		d, err := s.Work.BotSkillsDir(key)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		// shipped: what the bot's panel ships for it (bots/<id>/skills), read-only here, after the person's own
		var shipped []ext.Skill
		if sd, err := s.Work.ShippedBotSkillsDir(key); err == nil {
			shipped = ext.ScanSkills(sd, ext.OriginBot)
		}
		writeJSON(w, map[string]any{"skills": nz(ext.ScanSkills(d, ext.OriginBot)), "shipped": nz(shipped)})
	}
	mux.HandleFunc("GET /api/bots/layer", func(w http.ResponseWriter, r *http.Request) {
		key := r.URL.Query().Get("key")
		if s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		l, err := s.Work.ReadBotLayer(key)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if l.MCP == nil {
			l.MCP = []ext.MCPServer{}
		}
		// shipped: the MCP servers its panel ships for it (bots/<id>/mcp.json), read-only here
		writeJSON(w, map[string]any{"layer": l, "shipped": nz(s.Work.ShippedBotMCP(key))})
	})
	mux.HandleFunc("PUT /api/bots/layer", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Key   string        `json:"key"`
			Layer work.BotLayer `json:"layer"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		if err := s.Work.SaveBotLayer(b.Key, b.Layer); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/bots/skills", func(w http.ResponseWriter, r *http.Request) {
		if s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		botSkills(w, r.URL.Query().Get("key"))
	})
	mux.HandleFunc("GET /api/bots/skills/{name}", func(w http.ResponseWriter, r *http.Request) {
		if s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		d, err := s.Work.BotSkillsDir(r.URL.Query().Get("key"))
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		c, err := ext.ReadSkillAt(d, r.PathValue("name"))
		if err != nil {
			httpError(w, 404, err.Error())
			return
		}
		writeJSON(w, map[string]string{"content": c})
	})
	mux.HandleFunc("PUT /api/bots/skills/{name}", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Content string `json:"content"`
		}
		key := r.URL.Query().Get("key")
		if err := decode(r, &b); err != nil || s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		d, err := s.Work.BotSkillsDir(key)
		if err == nil {
			err = ext.WriteSkillAt(d, r.PathValue("name"), b.Content)
		}
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		botSkills(w, key)
	})
	mux.HandleFunc("DELETE /api/bots/skills/{name}", func(w http.ResponseWriter, r *http.Request) {
		key := r.URL.Query().Get("key")
		if s.Work == nil {
			httpError(w, 400, "bad request")
			return
		}
		d, err := s.Work.BotSkillsDir(key)
		if err == nil {
			err = ext.DeleteSkillAt(d, r.PathValue("name"))
		}
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		botSkills(w, key)
	})
	mux.HandleFunc("POST /api/bots/main", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Key string `json:"key"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil || b.Key == "" {
			httpError(w, 400, "bad request")
			return
		}
		id, err := s.Work.MainBotChat(r.Context(), b.Key)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"session": id})
	})
	// Close one of a bot's conversations (its row's ×, ⌘W, the menu's 关闭这条对话): out of the bot's group, kept
	mux.HandleFunc("POST /api/bots/close", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Session string `json:"session"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil || b.Session == "" {
			httpError(w, 400, "bad request")
			return
		}
		if err := s.Work.CloseBotChat(r.Context(), b.Session); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// Carry one of a bot's conversations on with another agent (the menu's 更换 agent): a new conversation continuing it
	// (hub continueFrom) with its instructions and tags, in its place; the old one closed. As the secretary's chats do.
	mux.HandleFunc("POST /api/bots/switch", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Session string `json:"session"`
			Agent   string `json:"agent"`
		}
		if err := decode(r, &b); err != nil || s.Work == nil || b.Session == "" || b.Agent == "" {
			httpError(w, 400, "bad request")
			return
		}
		id, err := s.switchBotChat(r.Context(), b.Session, b.Agent)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"session": id})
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

func (s *Server) switchBotChat(ctx context.Context, id, agent string) (string, error) {
	sess, err := s.Hub.Session(id)
	if err != nil {
		return "", err
	}
	rec := sess.Record()
	key := rec.Tags[work.BotTag]
	if key == "" {
		return "", errors.New(i18n.S("这不是 bot 的对话", "This isn't a bot's conversation"))
	}
	if rec.Agent == agent {
		return "", errors.New(i18n.S("请选择另一个 agent", "Pick another agent"))
	}
	panel, _, ok := work.SplitIntakeKey(key)
	if !ok {
		return "", errors.New("bad bot key " + key)
	}
	tags := map[string]string{}
	for k, v := range rec.Tags {
		if k != work.BotClosedTag {
			tags[k] = v
		}
	}
	// The bot's own folder (~/Gerdr/<project>/Bot/<name>) is made when it's missing, as starting one does
	if rec.Cwd != "" && rec.Cwd == rec.ArtifactsDir {
		_ = os.MkdirAll(rec.Cwd, 0o755)
	}
	// Nothing said in it yet: a fresh one on the new agent, as the secretary's chats switch (nothing to carry on)
	from := ""
	if msgs, err := (workHost{s}).Conversation(id, 1); err == nil && len(msgs) > 0 {
		from = id
	}
	next, err := workHost{s}.StartSession(ctx, panel, work.StartOptions{
		Cwd: rec.Cwd, Agent: agent, SystemFile: rec.SystemFile, ArtifactsDir: rec.ArtifactsDir, Tags: tags,
		ContinueFrom: from, Workspace: "none",
	})
	if err != nil {
		return "", err
	}
	if err := s.Work.CloseBotChat(ctx, id); err != nil {
		return "", err
	}
	nid, _ := next["id"].(string)
	return nid, nil
}
