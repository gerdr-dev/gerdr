package work

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Intakes: what kinds of work a panel takes from elsewhere, so one place that receives everything (the Superagent's
// secretary, wired to the person's chats and mail) can pass a thing to the panel that owns that kind of work instead
// of starting a generic agent for it. The person, 2026-12-10: a good video seen in passing goes to the secretary
// through a chat bot, and should end up analysed in the content panel's 收藏夹, not as a task. A panel owns the work
// and where its results show; the receiver only needs to know who takes what. Declared like triggers, one file per
// intake, the file name its id:
//
//	intakes/collect.json  { "name": "收藏并分析", "description": "a good work seen in passing: …", "fn": "favorites.intake" }
//
// description is what a router judges by (written like a skill's description). fn is a local function of the panel,
// run with { text, files?, from?: { panel, session?, task?, label? }, intake } and returning what it did (by
// convention { summary, session?, folder? }). A person switches one off with a copy in user/intakes/ with "off": true.
// An intake's key is "<panel key>:<id>" (default/content:collect). Passing work on is a plain function run, so it
// goes through the same path as `gerdr panel run`; nothing is cached or kept running.

// IntakesDir is a panel directory's folder of intake files.
const IntakesDir = "intakes"

// Intake is one intakes/<id>.json of one panel.
type Intake struct {
	Key         string `json:"key"`   // <panel>:<id>
	Panel       string `json:"panel"` // the panel's key (default/content)
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Fn          string `json:"fn,omitempty"`
	// Open: with fn, the panel's function that starts an empty conversation for the bot's + (returns { session }), a
	// chat like any other (model, mode, attachments) whose agent takes what the person says there. Without it the +
	// only takes a line for fn. The person, 2026-12-11: 「和 bot 对话为什么这么简陋？不应该和聊天窗口一样吗」.
	Open string `json:"open,omitempty"`
	// Main: the bot has one main conversation besides the ones per thing — its row in the list opens it (the
	// Superagent's secretary: where outside messages come in). Tagged botMain; never listed or closed with the others.
	// In the file `"main": true` (a prompt bot's: Gerdr starts it when missing) or a panel function that returns it,
	// opening it if need be ({ session } or { main }: MainFn, the secretary's "secretary.open"). bot.go MainBotChat.
	Main   bool   `json:"main,omitempty"`
	MainFn string `json:"mainFn,omitempty"`
	// Prompt instead of fn: no code, a bot. Gerdr opens a conversation for each thing handed over, with this as its
	// instructions, on Agent (a role: its own prompt, skills, MCP; "" = the default agent), working in Cwd ("" = the
	// bot's own folder, ~/Gerdr/<project>/Bot/<name>). bot.go, docs/dev/INTAKES.md.
	Prompt string `json:"prompt,omitempty"`
	Agent  string `json:"agent,omitempty"`
	Cwd    string `json:"cwd,omitempty"`
	// Settings: what the gear on the bot's row opens. "panel": the panel's own settings (the row is drawn by the panel,
	// which says how to open them: the secretary's agent, model and the like are there); "bot": Settings → Bots with it
	// in front; empty: no gear (the person, 2026-12-11: chosen per bot, the secretary set to panel, others none).
	Settings string `json:"settings,omitempty"`
	// OwnMemory: the panel keeps this bot's memory itself, so Gerdr gives its conversations none (botmemory.go). The
	// Superagent's secretary: it has the panel's long- and mid-term memory, and the person chose (2026-12-12) to leave
	// it there for now rather than have two.
	OwnMemory bool `json:"ownMemory,omitempty"`
	Off       bool `json:"off,omitempty"`
	// Own: only in the person's user/intakes/ (made in Settings → Bots or `gerdr bot new`), so theirs to edit and
	// remove; a panel's shipped intake is only switched off.
	Own bool `json:"own,omitempty"`
}

func (in *Intake) check() error {
	if strings.TrimSpace(in.Description) == "" {
		return errors.New(i18n.S("要写 description：这个收件口接哪类活（分派的人凭它判断）", "description is required: what work this intake takes (routers judge by it)"))
	}
	if (in.Fn == "") == (in.Prompt == "") {
		return errors.New(i18n.S("fn 和 prompt 要有且只有一个", "exactly one of fn and prompt"))
	}
	if err := checkSettings(in.Settings); err != nil {
		return err
	}
	if in.Prompt != "" {
		return nil
	}
	for _, f := range []string{in.Fn, in.Open, in.MainFn} {
		if f == "" {
			continue
		}
		if file, fn, ok := strings.Cut(f, "."); !ok || file == "" || fn == "" || strings.Contains(fn, ".") {
			return errors.New(i18n.S("fn / open 要写成 文件.导出名（favorites.intake）", "fn / open should look like file.export (favorites.intake)"))
		}
	}
	return nil
}

// BotSettingsPanel / BotSettingsBot: where a bot's gear goes (Intake.Settings).
const (
	BotSettingsPanel = "panel"
	BotSettingsBot   = "bot"
)

func checkSettings(v string) error {
	if v != "" && v != BotSettingsPanel && v != BotSettingsBot {
		return fmt.Errorf(i18n.S("settings 只能是 panel、bot 或不写：%q", "settings is panel, bot or left out: %q"), v)
	}
	return nil
}

// ParseIntakes reads a panel directory's intakes/ (and the person's user/intakes/ over it). A broken file is an error
// for the whole panel, as with triggers: an intake silently missing would route its work elsewhere.
func ParseIntakes(dir, panel string) ([]Intake, error) {
	files, err := overlayJSON(dir, IntakesDir)
	if err != nil {
		return nil, err
	}
	var out []Intake
	for _, id := range overlayIDs(files) {
		f := files[id]
		if !scheduleIDRe.MatchString(id) {
			return nil, fmt.Errorf(i18n.S("%s：文件名只能用字母、数字、. - _", "%s: the file name may only use letters, digits, . - _"), f.rel)
		}
		b, err := os.ReadFile(f.abs)
		if err != nil {
			return nil, err
		}
		// "main" is true or a function name: read apart from the rest
		var aux struct {
			Intake
			Main json.RawMessage `json:"main"`
		}
		if err := json.Unmarshal(b, &aux); err != nil {
			return nil, fmt.Errorf(i18n.S("%s 格式不对：%w", "%s is malformed: %w"), f.rel, err)
		}
		in := aux.Intake
		if len(aux.Main) > 0 {
			var on bool
			var fn string
			if json.Unmarshal(aux.Main, &on) == nil {
				in.Main = on
			} else if json.Unmarshal(aux.Main, &fn) == nil && strings.TrimSpace(fn) != "" {
				in.Main, in.MainFn = true, strings.TrimSpace(fn)
			} else {
				return nil, fmt.Errorf(i18n.S("%s：main 要写 true 或一个函数名", "%s: main is true or a function name"), f.rel)
			}
		}
		in.ID, in.Panel, in.Key = id, panel, panel+":"+id
		in.Settings = strings.TrimSpace(in.Settings)
		in.Name, in.Description, in.Fn, in.Open = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description), strings.TrimSpace(in.Fn), strings.TrimSpace(in.Open)
		in.Prompt, in.Agent, in.Cwd = strings.TrimSpace(in.Prompt), strings.TrimSpace(in.Agent), strings.TrimSpace(in.Cwd)
		in.Own = strings.HasPrefix(f.rel, UserDir+"/") && !shipped(dir, id)
		if in.Name == "" {
			in.Name = id
		}
		if err := in.check(); err != nil {
			return nil, fmt.Errorf("%s: %w", f.rel, err)
		}
		out = append(out, in)
	}
	return out, nil
}

// Intakes lists every panel's intakes that are on, across projects. errs: panels whose intakes/ can't be read, by
// panel key (the rest are still listed).
func (r *Runner) Intakes() (list []Intake, errs map[string]error) { return r.intakes(false) }

// AllIntakes is Intakes with the switched-off ones too (Settings → Bots shows them).
func (r *Runner) AllIntakes() (list []Intake, errs map[string]error) { return r.intakes(true) }

func (r *Runner) intakes(withOff bool) (list []Intake, errs map[string]error) {
	list = []Intake{}
	for _, key := range r.Projects() {
		dir, err := r.Dir(key)
		if err != nil {
			continue
		}
		ins, err := ParseIntakes(dir, key)
		if err != nil {
			if errs == nil {
				errs = map[string]error{}
			}
			errs[key] = err
			continue
		}
		for _, in := range ins {
			if withOff || !in.Off {
				list = append(list, in)
			}
		}
	}
	return list, errs
}

// SplitIntakeKey: "default/content:collect" → ("default/content", "collect").
func SplitIntakeKey(key string) (panel, id string, ok bool) {
	i := strings.LastIndex(key, ":")
	if i <= 0 || i == len(key)-1 {
		return "", "", false
	}
	return key[:i], key[i+1:], true
}

// Intake finds one intake by its key (an old name of a renamed panel works too).
func (r *Runner) Intake(key string) (Intake, error) {
	panel, id, ok := SplitIntakeKey(strings.TrimSpace(key))
	if !ok {
		return Intake{}, fmt.Errorf(i18n.S("收件口要写成 <面板>:<id>（default/content:collect），不是 %q", "an intake is <panel>:<id> (default/content:collect), not %q"), key)
	}
	panel = r.Canon(panel)
	dir, err := r.Dir(panel)
	if err != nil {
		return Intake{}, err
	}
	ins, err := ParseIntakes(dir, panel)
	if err != nil {
		return Intake{}, err
	}
	for _, in := range ins {
		if in.ID == id {
			if in.Off {
				return Intake{}, fmt.Errorf(i18n.S("收件口 %s 关着", "intake %s is switched off"), in.Key)
			}
			return in, nil
		}
	}
	return Intake{}, fmt.Errorf(i18n.S("没有收件口 %s（gerdr panel intakes 列出全部）", "no intake %s (gerdr panel intakes lists them all)"), key)
}

// IntakeInput completes what is handed to an intake's function: the intake's key, and who passes it on (from.panel,
// when a panel's function does) unless the caller said.
func IntakeInput(in Intake, input map[string]any, fromPanel string) map[string]any {
	out := map[string]any{}
	for k, v := range input {
		out[k] = v
	}
	out["intake"] = in.Key
	if fromPanel != "" {
		from, _ := out["from"].(map[string]any)
		f := map[string]any{}
		for k, v := range from {
			f[k] = v
		}
		if _, ok := f["panel"]; !ok {
			f["panel"] = fromPanel
		}
		out["from"] = f
	}
	return out
}

// SendIntake passes work to an intake: runs its panel's function with the input and returns what it returned.
func (r *Runner) SendIntake(ctx context.Context, key string, input map[string]any, fromPanel string) (any, error) {
	in, err := r.Intake(key)
	if err != nil {
		return nil, err
	}
	if t, _ := input["text"].(string); strings.TrimSpace(t) == "" {
		if fs, _ := input["files"].([]any); len(fs) == 0 {
			return nil, errors.New(i18n.S("交给收件口要有 text（要它做的事、链接），或者 files", "handing to an intake needs text (what to do, the link) or files"))
		}
	}
	if in.Prompt != "" {
		return r.startBot(ctx, in, IntakeInput(in, input, fromPanel))
	}
	return r.Run(ctx, in.Panel, in.Fn, IntakeInput(in, input, fromPanel))
}

// shipped: the panel itself has intakes/<id>.json (not only the person's copy).
func shipped(dir, id string) bool {
	_, err := os.Stat(filepath.Join(dir, IntakesDir, id+".json"))
	return err == nil
}

// intakesObject is ctx.intakes: list() every panel's intakes; send(key, input) passes work to one and resolves with
// what its function returned (from.panel is this panel unless input says).
func (r *runner) intakesObject() map[string]any {
	return map[string]any{
		"list": func() any {
			list, _ := r.r.Intakes()
			return plain(list)
		},
		"send": func(key string, input jsValue) *promise {
			var in map[string]any
			if !input.IsNullish() {
				m, ok := plain(toPlain(r.toGo(input))).(map[string]any)
				if !ok {
					return r.rejected(errors.New("ctx.intakes.send's second argument must be an object: { text, files?, from? }"))
				}
				in = m
			}
			v, err := r.r.SendIntake(r.ctx, key, in, r.project)
			if err != nil {
				return r.rejected(err)
			}
			return r.resolved(v)
		},
	}
}
