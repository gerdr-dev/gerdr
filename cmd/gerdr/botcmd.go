package main

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// botCmd: `gerdr bot …`, Settings → Bots from the command line (internal/work/bot.go). A bot is an intake with a
// prompt instead of a function: everything but `send` works on the panels' files alone.
func botCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "bot",
		Short: "Bots: a fixed entry for one kind of work, made without code (Settings → Bots): list, new, edit, memory, rm, on / off, send, open, close, switch",
		Long: `A bot takes one kind of work: the secretary (or anyone) hands it a thing, and it opens a conversation of its
own for it, with the bot's prompt as instructions, run by the agent chosen for it (--agent: who runs), working in its
folder (~/Gerdr/<project>/Bot/<name> unless --cwd). Its own skills / MCP servers and what it switches off are its
layer: gerdr skill / mcp … --bot <key>; its own memory: gerdr bot memory <key>.
Its conversations are tagged bot=<key>. A bot lives in a panel, the one its work belongs to, as that panel's
user/intakes/<id>.json; the key is <panel>:<id>. Panels' own intakes (with a function) are listed too and can
only be switched off. Same files as gerdr panel intakes; the why in Gerdr's docs/dev/INTAKES.md.`,
	}
	runner := func() *work.Runner { return work.New(config.FromEnv().Dir, nil) }
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "Every bot and panel intake, switched-off ones too (JSON)",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			list, errs := runner().AllIntakes()
			for k, err := range errs {
				fmt.Fprintf(os.Stderr, "%s: %v\n", k, err)
			}
			printJSON(list)
			return nil
		},
	})
	var spec work.BotSpec
	flags := func(c *cobra.Command) {
		c.Flags().StringVar(&spec.Panel, "panel", "", "the panel it lives in (gerdr panel list: default/content)")
		c.Flags().StringVar(&spec.Name, "name", "", "its name")
		c.Flags().StringVar(&spec.Description, "description", "", "what work it takes: the secretary judges by this")
		c.Flags().StringVar(&spec.Prompt, "prompt", "", "how it works: its instructions for each thing handed over")
		c.Flags().StringVar(&spec.Agent, "agent", "", "the agent that runs its conversations (gerdr session agents); default: Gerdr's default agent")
		c.Flags().StringVar(&spec.Cwd, "cwd", "", "its working directory; default: its own folder under ~/Gerdr")
		c.Flags().StringVar(&spec.ID, "id", "", "its id (default: from the name)")
		c.Flags().BoolVar(&spec.Main, "main", false, "it has a main conversation: its row in the list opens it (gerdr bot main)")
		c.Flags().StringVar(&spec.Settings, "settings", "", "what the gear on its row opens: panel (the panel's settings), bot (Settings → Bots), \"\" none")
	}
	newCmd := &cobra.Command{
		Use:   "new",
		Short: "Make a bot: gerdr bot new --panel default/content --name 英文翻译 --description … --prompt … [--agent id]",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			in, err := runner().SaveBot(spec)
			if err != nil {
				return err
			}
			printJSON(in)
			return nil
		},
	}
	flags(newCmd)
	_ = newCmd.MarkFlagRequired("panel")
	cmd.AddCommand(newCmd)
	editCmd := &cobra.Command{
		Use:   "edit <panel>:<id>",
		Short: "Change one of your bots: only the flags given change",
		Args:  cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			r := runner()
			in, err := findIntake(r, args[0])
			if err != nil {
				return err
			}
			if !in.Own {
				return fmt.Errorf("%s comes with its panel: only gerdr bot off / on", in.Key)
			}
			cur := work.BotSpec{Panel: in.Panel, ID: in.ID, Name: in.Name, Description: in.Description, Prompt: in.Prompt, Agent: in.Agent, Cwd: in.Cwd, Off: in.Off, Main: in.Main, Settings: in.Settings}
			for name, dst := range map[string]*string{"name": &cur.Name, "description": &cur.Description, "prompt": &cur.Prompt, "agent": &cur.Agent, "cwd": &cur.Cwd, "settings": &cur.Settings} {
				if c.Flags().Changed(name) {
					*dst = map[string]string{"name": spec.Name, "description": spec.Description, "prompt": spec.Prompt, "agent": spec.Agent, "cwd": spec.Cwd, "settings": spec.Settings}[name]
				}
			}
			if c.Flags().Changed("main") {
				cur.Main = spec.Main
			}
			out, err := r.SaveBot(cur)
			if err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	}
	flags(editCmd)
	cmd.AddCommand(editCmd)
	cmd.AddCommand(&cobra.Command{
		Use:   "memory <panel>:<id>",
		Short: "Where the bot's own memory is (one fact per .md, MEMORY.md the index) and its index now",
		Long: `A bot's own memory, shared by all its conversations whatever agent runs them: its panel's
user/bots/<id>/memory, the same format as a project's (one fact per .md with frontmatter name / description / type,
MEMORY.md the index, one line per file). The index is put into each of its conversations; edit the files directly
to add, change or remove entries. A bot whose panel keeps its memory (ownMemory in its intake, the Superagent's
secretary) has none from Gerdr.`,
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			r := runner()
			in, err := findIntake(r, args[0])
			if err != nil {
				return err
			}
			dir, _, ok := r.BotMemory(in.Key)
			if !ok {
				return fmt.Errorf("%s: its panel keeps its memory itself", in.Key)
			}
			fmt.Println(dir)
			if b, err := os.ReadFile(filepath.Join(dir, "MEMORY.md")); err == nil {
				fmt.Print("\n" + string(b))
			}
			return nil
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "rm <panel>:<id>",
		Short: "Remove one of your bots (its conversations stay)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			return runner().RemoveBot(args[0])
		},
	})
	for _, op := range []string{"on", "off"} {
		cmd.AddCommand(&cobra.Command{
			Use:   op + " <panel>:<id>",
			Short: map[string]string{"on": "Switch a bot / intake back on", "off": "Switch a bot / intake off: nothing is handed to it"}[op],
			Args:  cobra.ExactArgs(1),
			RunE: func(_ *cobra.Command, args []string) error {
				return runner().SetIntakeOff(args[0], op == "off")
			},
		})
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "open <panel>:<id>",
		Short: "Open an empty conversation with a bot (its + in the panel's list; an empty one already open comes back); prints { session, folder }",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/bots/open", map[string]any{"key": args[0]}, &out); err != nil {
				return err
			}
			printJSON(out["result"])
			return nil
		},
	})
	// A bot's conversations behave as the secretary's chats: + reuses an empty one, closing takes one out of the bot's
	// group (kept), and one can go on with another agent
	cmd.AddCommand(&cobra.Command{
		Use:   "main <panel>:<id>",
		Short: "A bot's main conversation (its row in the list, when made with --main); prints { session }",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/bots/main", map[string]any{"key": args[0]}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "close <session>",
		Short: "Close one of a bot's conversations: out of the bot's group in the list, its agent stopped, the conversation kept",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return c.do("POST", "/api/bots/close", map[string]any{"session": args[0]}, nil)
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "switch <session> <agent>",
		Short: "Carry one of a bot's conversations on with another agent (a new conversation in its place, the old one closed); prints { session }",
		Args:  cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/bots/switch", map[string]any{"session": args[0], "agent": args[1]}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})
	// send = gerdr panel intake
	for _, c := range intakeCmds() {
		if c.Name() == "intake" {
			c.Use = "send <panel>:<id> <text>"
			c.Short = "Hand a bot something: it opens a conversation for it (same as gerdr panel intake)"
			cmd.AddCommand(c)
		}
	}
	return cmd
}

// findIntake: one intake by key, switched off or not.
func findIntake(r *work.Runner, key string) (work.Intake, error) {
	list, _ := r.AllIntakes()
	for _, in := range list {
		if in.Key == key {
			return in, nil
		}
	}
	return work.Intake{}, fmt.Errorf("no bot %s (gerdr bot list)", key)
}
