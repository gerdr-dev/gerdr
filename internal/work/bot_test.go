package work

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/ext"
)

// A bot made without code: saved in the panel's user/intakes/, listed as the person's own, handed a thing it opens a
// conversation for, switched off, removed; a panel's shipped intake only switched off.
func TestBots(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewPanel("default", "c")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := r.Dir(key)
	_ = os.MkdirAll(filepath.Join(dir, IntakesDir), 0o755)
	_ = os.WriteFile(filepath.Join(dir, IntakesDir, "collect.json"), []byte(`{"description":"d","fn":"f.intake"}`), 0o644)

	if _, err := r.SaveBot(BotSpec{Panel: key, Name: "x", Description: "d"}); err == nil {
		t.Fatal("a bot without a prompt saved")
	}
	work := t.TempDir()
	b, err := r.SaveBot(BotSpec{Panel: key, Name: "English Translate", Description: "text to translate", Prompt: "Translate it.", Agent: "tr", Cwd: work})
	if err != nil {
		t.Fatal(err)
	}
	if b.Key != "default/c:english-translate" || !b.Own || b.Prompt != "Translate it." {
		t.Fatalf("saved %+v", b)
	}
	// A second of the same name gets its own id; a non-ASCII name an id of its own
	b2, _ := r.SaveBot(BotSpec{Panel: key, Name: "English Translate", Description: "d", Prompt: "p"})
	b3, _ := r.SaveBot(BotSpec{Panel: key, Name: "英文翻译", Description: "d", Prompt: "p"})
	if b2.ID != "english-translate-2" || !strings.HasPrefix(b3.ID, "bot-") {
		t.Fatalf("ids %s %s", b2.ID, b3.ID)
	}
	if _, err := r.SaveBot(BotSpec{Panel: key, ID: "collect", Name: "n", Description: "d", Prompt: "p"}); err == nil {
		t.Fatal("overwrote a shipped intake")
	}

	f := &fakeHost{}
	r.Host = f
	res, err := r.SendIntake(context.Background(), b.Key, map[string]any{"text": "hello there", "from": map[string]any{"label": "chat"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(f.started) != 1 || f.project != key {
		t.Fatalf("started %v in %s", f.started, f.project)
	}
	o := f.started[0]
	sys, _ := os.ReadFile(o.SystemFile)
	if o.Cwd != work || o.Agent != "tr" || o.Tags[BotTag] != b.Key || !strings.Contains(string(sys), "Translate it.") ||
		!strings.HasPrefix(o.Prompt, "hello there") || !strings.Contains(o.Prompt, "chat") || res.(map[string]any)["session"] != "s1" {
		t.Fatalf("started %+v → %v", o, res)
	}
	// Changing the bot rewrites what its conversations read; + opens an empty one
	if _, err := r.SaveBot(BotSpec{Panel: key, ID: b.ID, Name: b.Name, Description: "d", Prompt: "Translate it well.", Cwd: work}); err != nil {
		t.Fatal(err)
	}
	if sys, _ := os.ReadFile(o.SystemFile); !strings.Contains(string(sys), "Translate it well.") {
		t.Fatalf("system file not updated: %s", sys)
	}
	if _, err := r.OpenBot(context.Background(), b.Key); err != nil || f.started[1].Prompt != "" || f.started[1].SystemFile == "" {
		t.Fatalf("open: %v %+v", err, f.started)
	}
	if _, err := r.OpenBot(context.Background(), "default/c:collect"); err == nil {
		t.Fatal("opened a function intake")
	}
	// + again: the one nothing was said in yet comes back, not a second empty one; a closed one doesn't
	f.quiet = true
	f.list = []map[string]any{{"id": "gone", "tags": map[string]string{BotTag: b.Key, BotClosedTag: "1"}}, {"id": "e1", "status": "idle", "tags": map[string]string{BotTag: b.Key}}}
	if res, err := r.OpenBot(context.Background(), b.Key); err != nil || res.(map[string]any)["session"] != "e1" || len(f.started) != 2 {
		t.Fatalf("reuse: %v %v (%d started)", res, err, len(f.started))
	}
	f.quiet, f.list = false, nil
	// Closing one of its conversations tags it closed and stops it; not a bot's: refused
	if err := r.CloseBotChat(context.Background(), "s1"); err == nil {
		t.Fatal("closed a conversation that isn't a bot's")
	}
	f.s1Tags = map[string]string{BotTag: b.Key}
	if err := r.CloseBotChat(context.Background(), "s1"); err != nil || f.tagged[BotClosedTag] == "" || len(f.closed) != 1 || f.closed[0] != "s1" {
		t.Fatalf("close: %v tagged %v closed %v", err, f.tagged, f.closed)
	}
	// A main conversation: only for a bot made with one; started (tagged botMain) when there's none, never closed
	if _, err := r.MainBotChat(context.Background(), b.Key); err == nil {
		t.Fatal("a bot without main has a main conversation")
	}
	if _, err := r.SaveBot(BotSpec{Panel: key, ID: b.ID, Name: b.Name, Description: "d", Prompt: "p", Cwd: work, Main: true}); err != nil {
		t.Fatal(err)
	}
	f.list = []map[string]any{}
	n := len(f.started)
	if id, err := r.MainBotChat(context.Background(), b.Key); err != nil || id != "s1" || len(f.started) != n+1 || f.started[n].Tags[BotMainTag] != "1" || f.started[n].Prompt != "" {
		t.Fatalf("main: %q %v %+v", id, err, f.started)
	}
	f.list = []map[string]any{{"id": "m1", "tags": map[string]string{BotTag: b.Key, BotMainTag: "1"}}}
	if id, _ := r.MainBotChat(context.Background(), b.Key); id != "m1" || len(f.started) != n+1 {
		t.Fatalf("main again: %q", id)
	}
	f.list = nil
	f.s1Tags = map[string]string{BotTag: b.Key, BotMainTag: "1"}
	if err := r.CloseBotChat(context.Background(), "s1"); err == nil {
		t.Fatal("closed a main conversation")
	}

	if err := r.SetIntakeOff(b.Key, true); err != nil {
		t.Fatal(err)
	}
	if err := r.SetIntakeOff("default/c:collect", true); err != nil {
		t.Fatal(err)
	}
	on, _ := r.Intakes()
	all, _ := r.AllIntakes()
	if len(on) != 2 || len(all) != 4 {
		t.Fatalf("on %d all %d", len(on), len(all))
	}
	if _, err := r.SendIntake(context.Background(), b.Key, map[string]any{"text": "x"}, ""); err == nil {
		t.Fatal("a switched-off bot took work")
	}
	if err := r.RemoveBot("default/c:collect"); err == nil {
		t.Fatal("removed a shipped intake")
	}
	if err := r.RemoveBot(b.Key); err != nil {
		t.Fatal(err)
	}
	if all, _ := r.AllIntakes(); len(all) != 3 {
		t.Fatalf("after rm: %d", len(all))
	}
}

// A bot's own layer (botlayer.go): its MCP servers and switched-off names in its panel's user/bots/<id>/, for a
// panel's own intake too; checked when saved, handed to ext as a Layer, gone with the bot.
func TestBotLayer(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, _ := r.NewPanel("default", "c")
	dir, _ := r.Dir(key)
	_ = os.MkdirAll(filepath.Join(dir, IntakesDir), 0o755)
	_ = os.WriteFile(filepath.Join(dir, IntakesDir, "collect.json"), []byte(`{"description":"d","fn":"f.intake"}`), 0o644)
	b, err := r.SaveBot(BotSpec{Panel: key, Name: "jokes", Description: "d", Prompt: "p"})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.SaveBotLayer(key+":nope", BotLayer{}); err == nil {
		t.Fatal("a layer for no bot saved")
	}
	if err := r.SaveBotLayer(b.Key, BotLayer{MCP: []ext.MCPServer{{Name: "a.b", Command: "x"}}}); err == nil {
		t.Fatal("a bad MCP name saved")
	}
	if err := r.SaveBotLayer(b.Key, BotLayer{MCP: []ext.MCPServer{{Name: "j"}}}); err == nil {
		t.Fatal("an MCP server without command or URL saved")
	}
	err = r.SaveBotLayer(b.Key, BotLayer{MCP: []ext.MCPServer{{Name: "j", Command: "jokes-mcp"}}, DisabledSkills: []string{" lark-im ", "lark-im"}})
	if err != nil {
		t.Fatal(err)
	}
	if d, name, ok := r.BotMemory(b.Key); !ok || name != "jokes" || filepath.Base(d) != "memory" {
		t.Fatalf("BotMemory = %q %q %v", d, name, ok)
	}
	if d, _, ok := r.PanelMemory(key); !ok || filepath.Base(d) != "panel-memory" {
		t.Fatalf("PanelMemory = %q %v", d, ok)
	}
	if _, _, ok := r.PanelMemory("default/nope"); ok {
		t.Fatal("a memory for no panel")
	}
	// A panel keeping its bot's memory itself: none from Gerdr
	_ = os.WriteFile(filepath.Join(dir, IntakesDir, "sec.json"), []byte(`{"description":"d","fn":"f.intake","ownMemory":true}`), 0o644)
	if _, _, ok := r.BotMemory(key + ":sec"); ok {
		t.Fatal("ownMemory bot got a memory")
	}
	l := r.BotExtLayer(b.Key)
	if len(l.MCP) != 1 || !l.MCP[0].Enabled || len(l.Off.Skills) != 1 || l.Off.Skills[0] != "lark-im" {
		t.Fatalf("layer %+v", l)
	}
	// A panel's own intake has one too, kept in the person's user/
	if err := r.SaveBotLayer(key+":collect", BotLayer{DisabledMCP: []string{"okr"}}); err != nil {
		t.Fatal(err)
	}
	sk, _ := r.BotSkillsDir(key + ":collect")
	if !strings.HasPrefix(sk, filepath.Join(dir, UserDir)) {
		t.Fatalf("skills dir %s", sk)
	}
	if err := r.RemoveBot(b.Key); err != nil {
		t.Fatal(err)
	}
	if d, _ := r.BotDir(b.Key); fileExists(d) {
		t.Fatal("the bot's own folder stayed after it was removed")
	}
}

// A panel ships its bot's own skills and MCP (bots/<id>/): given after the person's own, switched off by name.
func TestShippedBotLayer(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, _ := r.NewPanel("default", "c")
	dir, _ := r.Dir(key)
	_ = os.MkdirAll(filepath.Join(dir, IntakesDir), 0o755)
	_ = os.WriteFile(filepath.Join(dir, IntakesDir, "jokes.json"), []byte(`{"description":"d","fn":"f.intake"}`), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, "bots", "jokes"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "bots", "jokes", "mcp.json"), []byte(`{"mcp":[{"name":"puns","command":"puns-mcp"},{"name":"facts","command":"facts-mcp"},{"name":"bad.name","command":"x"}]}`), 0o644)
	bot := key + ":jokes"
	if d, err := r.ShippedBotSkillsDir(bot); err != nil || d != filepath.Join(dir, "bots", "jokes", "skills") {
		t.Fatalf("ShippedBotSkillsDir = %q %v", d, err)
	}
	if l := r.BotExtLayer(bot); len(l.MCP) != 2 {
		t.Fatalf("shipped MCP = %+v", l.MCP)
	}
	// The person's own of the same name wins; one switched off is gone
	if err := r.SaveBotLayer(bot, BotLayer{MCP: []ext.MCPServer{{Name: "puns", Command: "my-puns"}}, DisabledMCP: []string{"facts"}}); err != nil {
		t.Fatal(err)
	}
	if l := r.BotExtLayer(bot); len(l.MCP) != 1 || l.MCP[0].Command != "my-puns" {
		t.Fatalf("layer MCP = %+v", l.MCP)
	}
}
