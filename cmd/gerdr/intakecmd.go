package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// intakeCmds: `gerdr panel intakes` / `gerdr panel intake` — what work each panel takes from elsewhere
// (intakes/<id>.json, internal/work/intake.go) and passing work to one. Listing reads the panels' files, so it works
// without the server; passing on runs the intake's function the way `gerdr panel run` does.
func intakeCmds() []*cobra.Command {
	list := &cobra.Command{
		Use:   "intakes",
		Short: "Every panel's intakes (intakes/<id>.json): what work each panel takes from elsewhere, as JSON (key, panel, name, description, fn)",
		Long: `Every panel's intakes, in every project: the kinds of work a panel takes from elsewhere, so whoever receives
everything (the Superagent's secretary, an agent asked to pass something on) hands it to the panel that owns that
work instead of doing it in a generic conversation. Pass work to one with gerdr panel intake <key> "<text>".

A panel declares one in intakes/<id>.json:
  { "name": "收藏并分析", "description": "what it takes, for a router to judge by", "fn": "favorites.intake" }
fn gets { text, files?, from?: { panel, session?, task?, label? }, intake } and returns what it did, by convention
{ summary, session?, folder? }. The person switches one off with a copy in user/intakes/<id>.json with "off": true.`,
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			list, errs := work.New(config.FromEnv().Dir, nil).Intakes()
			for k, err := range errs {
				fmt.Fprintf(os.Stderr, "%s: %v\n", k, err)
			}
			printJSON(list)
			return nil
		},
	}
	var files []string
	var task, label string
	send := &cobra.Command{
		Use:   "intake <panel>:<id> <text>",
		Short: "Pass work to a panel's intake (gerdr panel intakes lists them): runs its function with the text, prints what it did",
		Long: `Pass work to a panel's intake, e.g.
  gerdr panel intake default/content:collect "收藏并分析 https://…" --from-task t12
The intake's function runs with { text, files, from: { session, task, label, panel }, intake } and its result (JSON)
is printed; progress goes to stderr. --file attaches a file (repeat it); paths are made absolute.`,
		Args: cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, args []string) error {
			in, err := work.New(config.FromEnv().Dir, nil).Intake(args[0])
			if err != nil {
				return err
			}
			text := strings.TrimSpace(args[1])
			if text == "" && len(files) == 0 {
				return fmt.Errorf("%s", i18n.S("要写交给它的事（文本），或者带 --file", "say what to hand over (the text), or pass --file"))
			}
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			from := map[string]any{}
			if s := c.selfID(); s != "" {
				from["session"] = s
			}
			if task != "" {
				from["task"] = task
			}
			if label != "" {
				from["label"] = label
			}
			// Run from a panel's ctx.exec: that panel passes it on
			if p := os.Getenv(work.PanelEnv); p != "" {
				from["panel"] = p
			}
			input := map[string]any{"text": text}
			if len(from) > 0 {
				input["from"] = from
			}
			if len(files) > 0 {
				fs := []any{}
				for _, f := range files {
					abs, err := filepath.Abs(f)
					if err != nil {
						return err
					}
					if _, err := os.Stat(abs); err != nil {
						return err
					}
					fs = append(fs, map[string]any{"path": abs, "name": filepath.Base(abs)})
				}
				input["files"] = fs
			}
			if in.Prompt != "" {
				// A bot: the server opens its conversation
				var out map[string]any
				body := map[string]any{"key": in.Key, "text": text, "from": input["from"], "files": input["files"]}
				if err := c.do("POST", "/api/bots/send", body, &out); err != nil {
					return err
				}
				printJSON(out["result"])
				return nil
			}
			return c.workRun(in.Panel, in.Fn, work.IntakeInput(in, input, ""))
		},
	}
	send.Flags().StringArrayVar(&files, "file", nil, "a file to hand over with it (repeatable)")
	send.Flags().StringVar(&task, "from-task", "", "the task this comes from (tN), for the intake to note")
	send.Flags().StringVar(&label, "from", "", "where it came from, in words (飞书 张三), for the intake to note")
	return []*cobra.Command{list, send}
}

// panelMemoryCmd: `gerdr panel memory [<panel>]` — where a panel's own memory is and its index (work.Runner.PanelMemory).
func panelMemoryCmd(which func() string) *cobra.Command {
	return &cobra.Command{
		Use:   "memory [<project>/<panel>]",
		Short: "Where the panel's own memory is (one fact per .md, MEMORY.md the index) and its index now",
		Long: `A panel's own memory: user/panel-memory in the panel, the same format as a project's (one fact per .md with
frontmatter name / description / type, MEMORY.md the index, one line per file). Its index is put into every
conversation the panel starts and the helpers they start: the middle of three layers by whose conversations —
project (all of the project's), panel, bot (gerdr bot memory). How the work through this panel is done goes here;
another panel of the same project may work differently. Edit the files directly. Default panel: --project, else the
one this command runs for.`,
		Args: cobra.MaximumNArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			key := which()
			if len(args) == 1 {
				key = args[0]
			}
			dir, _, ok := work.New(config.FromEnv().Dir, nil).PanelMemory(key)
			if !ok {
				return fmt.Errorf(i18n.S("没有面板 %s", "no panel %s"), key)
			}
			fmt.Println(dir)
			if b, err := os.ReadFile(filepath.Join(dir, "MEMORY.md")); err == nil {
				fmt.Print("\n" + string(b))
			}
			return nil
		},
	}
}
