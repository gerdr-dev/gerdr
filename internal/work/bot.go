package work

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Bots: intakes with a prompt instead of a function, made without code (Settings → Bots, `gerdr bot new`). The
// person, 2026-12-10: a bot is a quick entry for one kind of work — easy to find, no conversation to name, its own
// skills and MCP — and they wanted to make one in the UI. Its tools come from the agent role it runs on (a role
// carries its own prompt, skills and MCP servers), its instructions from the prompt; each thing handed over opens a
// conversation of its own in the bot's folder, tagged bot=<key>, so the bot's conversations are found together.
// A bot lives in a panel (its user/intakes/<id>.json), the panel whose work it is; only the person's own ones there
// are edited or removed here, a panel's shipped intakes are only switched off.

// BotTag is the tag on the conversations a bot opens: its intake's key.
const BotTag = "bot"

// BotSpec is what the person fills in for a bot.
type BotSpec struct {
	Panel       string `json:"panel"`
	ID          string `json:"id,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
	Agent       string `json:"agent,omitempty"`
	Cwd         string `json:"cwd,omitempty"`
	Off         bool   `json:"off,omitempty"`
	Main        bool   `json:"main,omitempty"`
	Settings    string `json:"settings,omitempty"`
}

// botID: an id for a new bot from its name (letters / digits kept, the rest a dash), else bot-<time>.
func botID(name string) string {
	var b strings.Builder
	for _, c := range strings.ToLower(name) {
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9':
			b.WriteRune(c)
		case b.Len() > 0 && !strings.HasSuffix(b.String(), "-"):
			b.WriteByte('-')
		}
	}
	id := strings.Trim(b.String(), "-")
	if len(id) < 2 {
		id = "bot-" + strconv.FormatInt(time.Now().UnixMilli(), 36)
	}
	return id
}

// SaveBot creates the bot, or changes it when spec.ID names one of the person's own. Returns it as listed.
func (r *Runner) SaveBot(spec BotSpec) (Intake, error) {
	spec.Panel = r.Canon(strings.TrimSpace(spec.Panel))
	spec.Name, spec.Description, spec.Prompt = strings.TrimSpace(spec.Name), strings.TrimSpace(spec.Description), strings.TrimSpace(spec.Prompt)
	spec.Agent, spec.Cwd, spec.ID = strings.TrimSpace(spec.Agent), strings.TrimSpace(spec.Cwd), strings.TrimSpace(spec.ID)
	if spec.Name == "" {
		return Intake{}, errors.New(i18n.S("给 bot 起个名字", "the bot needs a name"))
	}
	if spec.Description == "" {
		return Intake{}, errors.New(i18n.S("写一句它接什么活：秘书凭这句话判断交不交给它", "say what work it takes: the secretary judges by it"))
	}
	if spec.Prompt == "" {
		return Intake{}, errors.New(i18n.S("写上它怎么干活（prompt）", "say how it works (the prompt)"))
	}
	spec.Settings = strings.TrimSpace(spec.Settings)
	if err := checkSettings(spec.Settings); err != nil {
		return Intake{}, err
	}
	if spec.Panel == "" {
		return Intake{}, errors.New(i18n.S("选一个面板：bot 放在它的活归属的面板里", "pick a panel: a bot lives in the panel its work belongs to"))
	}
	dir, err := r.Dir(spec.Panel)
	if err != nil {
		return Intake{}, err
	}
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return Intake{}, fmt.Errorf(i18n.S("没有面板 %s", "no panel %s"), spec.Panel)
	}
	if spec.ID == "" {
		base := botID(spec.Name)
		taken := func(id string) bool {
			return fileExists(filepath.Join(dir, IntakesDir, id+".json")) || fileExists(filepath.Join(dir, UserDir, IntakesDir, id+".json"))
		}
		spec.ID = base
		for i := 2; taken(spec.ID); i++ {
			spec.ID = fmt.Sprintf("%s-%d", base, i)
		}
	} else if shipped(dir, spec.ID) {
		return Intake{}, fmt.Errorf(i18n.S("%s 是面板自带的收件口，不能在这里改", "%s is the panel's own intake and can't be changed here"), spec.ID)
	}
	if !scheduleIDRe.MatchString(spec.ID) {
		return Intake{}, fmt.Errorf(i18n.S("id 只能用字母、数字、. - _：%q", "an id may only use letters, digits, . - _: %q"), spec.ID)
	}
	if spec.Cwd != "" {
		spec.Cwd = expandHome(spec.Cwd)
		if fi, err := os.Stat(spec.Cwd); err != nil || !fi.IsDir() {
			return Intake{}, fmt.Errorf(i18n.S("工作目录不存在：%s", "no such working directory: %s"), spec.Cwd)
		}
	}
	file := map[string]any{"name": spec.Name, "description": spec.Description, "prompt": spec.Prompt}
	if spec.Agent != "" {
		file["agent"] = spec.Agent
	}
	if spec.Cwd != "" {
		file["cwd"] = spec.Cwd
	}
	if spec.Off {
		file["off"] = true
	}
	if spec.Main {
		file["main"] = true
	}
	if spec.Settings != "" {
		file["settings"] = spec.Settings
	}
	b, _ := json.MarshalIndent(file, "", "  ")
	ensureUserDir(dir)
	p := filepath.Join(dir, UserDir, IntakesDir, spec.ID+".json")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return Intake{}, err
	}
	if err := os.WriteFile(p, append(b, '\n'), 0o644); err != nil {
		return Intake{}, err
	}
	ins, err := ParseIntakes(dir, spec.Panel)
	if err != nil {
		return Intake{}, err
	}
	for _, in := range ins {
		if in.ID == spec.ID {
			// Conversations it already has read its instructions from this file when their agent starts again
			if fileExists(filepath.Join(dir, UserDir, "bots", in.ID+".md")) {
				if _, err := r.botSystemFile(in); err != nil {
					return Intake{}, err
				}
			}
			return in, nil
		}
	}
	return Intake{}, errors.New("saved bot not found")
}

// RemoveBot deletes one of the person's own bots (its conversations stay).
func (r *Runner) RemoveBot(key string) error {
	panel, id, ok := SplitIntakeKey(key)
	if !ok {
		return fmt.Errorf(i18n.S("bot 要写成 <面板>:<id>，不是 %q", "a bot is <panel>:<id>, not %q"), key)
	}
	dir, err := r.Dir(r.Canon(panel))
	if err != nil {
		return err
	}
	if shipped(dir, id) {
		return fmt.Errorf(i18n.S("%s 是面板自带的，只能关掉，不能删", "%s comes with the panel: switch it off instead"), key)
	}
	err = os.Remove(filepath.Join(dir, UserDir, IntakesDir, id+".json"))
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf(i18n.S("没有 bot %s", "no bot %s"), key)
	}
	if err == nil {
		// Its own skills and MCP (botlayer.go) go with it; a later bot of the same name starts clean
		_ = os.RemoveAll(filepath.Join(dir, UserDir, "bots", id))
	}
	return err
}

// SetIntakeOff switches any intake on or off for the person: their copy in user/intakes/ gets "off".
func (r *Runner) SetIntakeOff(key string, off bool) error {
	panel, id, ok := SplitIntakeKey(key)
	if !ok {
		return fmt.Errorf("bad intake key %q", key)
	}
	panel = r.Canon(panel)
	dir, err := r.Dir(panel)
	if err != nil {
		return err
	}
	user := filepath.Join(dir, UserDir, IntakesDir, id+".json")
	src := user
	if !fileExists(src) {
		src = filepath.Join(dir, IntakesDir, id+".json")
	}
	b, err := os.ReadFile(src)
	if err != nil {
		return fmt.Errorf(i18n.S("没有收件口 %s", "no intake %s"), key)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return err
	}
	if off {
		m["off"] = true
	} else {
		delete(m, "off")
	}
	out, _ := json.MarshalIndent(m, "", "  ")
	ensureUserDir(dir)
	if err := os.MkdirAll(filepath.Dir(user), 0o755); err != nil {
		return err
	}
	return os.WriteFile(user, append(out, '\n'), 0o644)
}

// startBot: a bot's intake — a conversation of its own for the thing handed over.
func (r *Runner) startBot(ctx context.Context, in Intake, input map[string]any) (any, error) {
	if r.Host == nil {
		return nil, errors.New("bots need Gerdr's server (no session host here)")
	}
	cwd, artifacts := in.Cwd, ""
	if cwd == "" {
		f, err := r.Host.ArtifactsFolder(in.Panel, "bot-"+in.ID, in.Name, "Bot")
		if err != nil {
			return nil, err
		}
		cwd, _ = f["path"].(string)
		if cwd == "" {
			return nil, errors.New("no folder for the bot")
		}
		if err := os.MkdirAll(cwd, 0o755); err != nil {
			return nil, err
		}
		artifacts = cwd
	}
	text, _ := input["text"].(string)
	text = strings.TrimSpace(text)
	var files []string
	if fs, ok := input["files"].([]any); ok {
		for _, f := range fs {
			if m, ok := f.(map[string]any); ok {
				if p, _ := m["path"].(string); p != "" {
					files = append(files, p)
				}
			}
		}
	}
	// The bot's prompt is its conversations' system text (a file re-read whenever the agent starts), not part of the
	// first message: changing the bot in Settings changes how its conversations go on, and a conversation opened from
	// its + starts empty, the person's first message being the thing handed over.
	sys, err := r.botSystemFile(in)
	if err != nil {
		return nil, err
	}
	var msg strings.Builder
	msg.WriteString(text)
	if from := fromLine(input["from"]); from != "" {
		msg.WriteString(i18n.S("\n\n（从哪来："+from+"）", "\n\n(from: "+from+")"))
	}
	title := text
	if title == "" && len(files) > 0 {
		title = filepath.Base(files[0])
	}
	if utf8.RuneCountInString(title) > 30 {
		title = string([]rune(title)[:30]) + "…"
	}
	if input["main"] == true {
		title = in.Name // the bot's own conversation goes by its name
	}
	// Started as the bot's panel's own conversation (the panel key, not just its project): it gets that panel's skills
	// with its role's, and shows in that panel's conversations, where the bot lives.
	s, err := r.Host.StartSession(ctx, in.Panel, StartOptions{
		Cwd:          cwd,
		Prompt:       strings.TrimSpace(msg.String()),
		Agent:        in.Agent,
		SystemFile:   sys,
		Title:        title,
		Tags:         botTags(in.Key, input["main"] == true),
		Attachments:  files,
		ArtifactsDir: artifacts,
		// Not placed in Code's layout: the panel's list shows it, and opening it there puts it in the panel's own panes
		// (placed in Code's, the list's + opened it in a pane the panel's screen doesn't show)
		Workspace: "none",
	})
	if err != nil {
		return nil, err
	}
	id, _ := s["id"].(string)
	return map[string]any{
		"summary": fmt.Sprintf(i18n.S("交给了 bot「%s」，开了一段对话", "handed to the bot %s, in a conversation of its own"), in.Name),
		"session": id,
		"folder":  cwd,
	}, nil
}

// botSystemFile writes the bot's instructions where its conversations read them: the panel's user/bots/<id>.md.
func (r *Runner) botSystemFile(in Intake) (string, error) {
	dir, err := r.Dir(in.Panel)
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, UserDir, "bots", in.ID+".md")
	text := fmt.Sprintf(i18n.S(
		"你是 bot「%s」，只接这一类活：%s\n用户（或替他分派的秘书）发来的每条消息，都是交给你的一件事，照下面的做法做。\n\n%s\n",
		"You are the bot %s, taking one kind of work: %s\nEach message from the person (or the secretary routing for them) is a thing handed to you: do it as below.\n\n%s\n"),
		in.Name, in.Description, in.Prompt)
	ensureUserDir(dir)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		return "", err
	}
	return p, nil
}

// OpenBot opens an empty conversation with a bot (its group's + in a panel's list): the person says the thing. A prompt
// bot's is Gerdr's to start; a function bot's is its panel's open function.
func (r *Runner) OpenBot(ctx context.Context, key string) (any, error) {
	in, err := r.Intake(key)
	if err != nil {
		return nil, err
	}
	// One nothing was said in yet comes first, as the secretary's + does (the person, 2026-12-11: bots and the
	// secretary are one thing, 「一样的代码，一样的结果」): pressing + twice doesn't leave two empty conversations
	if id := r.emptyBotChat(key); id != "" {
		return map[string]any{"session": id}, nil
	}
	if in.Prompt != "" {
		return r.startBot(ctx, in, map[string]any{})
	}
	if in.Open != "" {
		return r.Run(ctx, in.Panel, in.Open, map[string]any{"intake": in.Key})
	}
	return nil, fmt.Errorf(i18n.S("%s 由面板的函数接活，交给它一段话：gerdr bot send", "%s takes work through its panel's function: hand it something with gerdr bot send"), key)
}

// fromLine: where a thing came from, in words, for the bot's first message.
func fromLine(v any) string {
	m, _ := v.(map[string]any)
	var parts []string
	for _, k := range []string{"label", "task", "panel"} {
		if s, _ := m[k].(string); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, " · ")
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, strings.TrimPrefix(p, "~"))
		}
	}
	return p
}

// BotClosedTag marks a bot's conversation closed (its row's ×, ⌘W, 关闭这条对话): out of the bot's group, its agent
// stopped, the conversation kept. The secretary's chats work so (its chats.json closedAt), and bots are one with it.
const BotClosedTag = "botClosed"

// BotMainTag marks a bot's main conversation (Intake.Main): its row opens it; not among its listed conversations,
// not reused by + and not closed for the bot by its pane's ×.
const BotMainTag = "botMain"

// botChats: bot key's conversations that aren't closed, most recently active first.
func (r *Runner) botChats(key string) []map[string]any {
	if r.Host == nil {
		return nil
	}
	var out []map[string]any
	for _, s := range r.Host.Sessions("", map[string]string{BotTag: key}) {
		if tagOf(s, BotClosedTag) == "" && tagOf(s, BotMainTag) == "" {
			out = append(out, s)
		}
	}
	return out
}

func tagOf(s map[string]any, k string) string {
	switch t := s["tags"].(type) {
	case map[string]string:
		return t[k]
	case map[string]any:
		v, _ := t[k].(string)
		return v
	}
	return ""
}

// emptyBotChat: an open conversation of the bot nothing was said in yet, "" when there's none.
func (r *Runner) emptyBotChat(key string) string {
	for _, s := range r.botChats(key) {
		id, _ := s["id"].(string)
		if st, _ := s["status"].(string); id == "" || st == "running" || st == "waiting" {
			continue
		}
		if msgs, err := r.Host.Conversation(id, 1); err == nil && len(msgs) == 0 {
			return id
		}
	}
	return ""
}

// CloseBotChat closes one of a bot's conversations: tagged closed (out of its group) and its agent stopped.
func (r *Runner) CloseBotChat(ctx context.Context, id string) error {
	if r.Host == nil {
		return errors.New("bots need Gerdr's server (no session host here)")
	}
	s, err := r.Host.Session(id)
	if err != nil {
		return err
	}
	if tagOf(s, BotTag) == "" {
		return fmt.Errorf(i18n.S("%s 不是 bot 的对话", "%s isn't a bot's conversation"), id)
	}
	if tagOf(s, BotMainTag) != "" {
		return fmt.Errorf(i18n.S("%s 是 bot 的主对话，不能关", "%s is the bot's main conversation and isn't closed"), id)
	}
	if _, err := r.Host.Tag(id, map[string]string{BotClosedTag: fmt.Sprint(time.Now().UnixMilli())}); err != nil {
		return err
	}
	return r.Host.Close(ctx, id)
}

// MainBotChat: the bot's main conversation (Intake.Main), its id. A prompt bot's is started when there is none
// (empty, its prompt as system text, tagged botMain); a function bot's panel tags its own, so none yet is an error.
func (r *Runner) MainBotChat(ctx context.Context, key string) (string, error) {
	in, err := r.Intake(key)
	if err != nil {
		return "", err
	}
	if !in.Main {
		return "", fmt.Errorf(i18n.S("bot %s 没有主对话", "the bot %s has no main conversation"), key)
	}
	if r.Host == nil {
		return "", errors.New("bots need Gerdr's server (no session host here)")
	}
	for _, s := range r.Host.Sessions("", map[string]string{BotTag: key, BotMainTag: "1"}) {
		if id, _ := s["id"].(string); id != "" {
			return id, nil
		}
	}
	if in.MainFn != "" {
		out, err := r.Run(ctx, in.Panel, in.MainFn, map[string]any{"intake": in.Key})
		if err != nil {
			return "", err
		}
		m, _ := out.(map[string]any)
		for _, k := range []string{"session", "main"} {
			if id, _ := m[k].(string); id != "" {
				return id, nil
			}
		}
		return "", fmt.Errorf("%s returned no session", in.MainFn)
	}
	if in.Prompt == "" {
		return "", fmt.Errorf(i18n.S("bot %s 的主对话还没开（由它的面板开）", "the bot %s's main conversation isn't there yet (its panel starts it)"), key)
	}
	res, err := r.startBot(ctx, in, map[string]any{"main": true})
	if err != nil {
		return "", err
	}
	id, _ := res.(map[string]any)["session"].(string)
	return id, nil
}

func botTags(key string, main bool) map[string]string {
	t := map[string]string{BotTag: key}
	if main {
		t[BotMainTag] = "1"
	}
	return t
}
