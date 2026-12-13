package main

import (
	"io"
	"os"
	"os/exec"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/spf13/cobra"
)

func pluginExecCmd() *cobra.Command {
	return &cobra.Command{Use: "plugin-exec", Hidden: true, DisableFlagParsing: true, Args: cobra.MinimumNArgs(2), RunE: func(_ *cobra.Command, a []string) error {
		cmd := exec.Command(a[1], a[2:]...)
		cmd.Dir = a[0]
		cmd.Stdin = os.Stdin
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}}
}
func pluginCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "plugin", Short: "Manage Agent Plugins (skills, MCP servers and personal memory). Use session new --plugin NAME to enable one."}
	var project, description string
	cmd.PersistentFlags().StringVar(&project, "project", "default", "Gerdr project for private plugin memory")
	manager := func() *ext.Manager { return ext.New(config.FromEnv().Dir) }
	cmd.AddCommand(&cobra.Command{Use: "list", Short: "List installed Agent Plugins", Args: cobra.NoArgs, Run: func(_ *cobra.Command, _ []string) { printJSON(manager().Plugins(project)) }})
	create := &cobra.Command{Use: "new NAME", Short: "Create a local Agent Plugin", Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, a []string) error {
		p, e := manager().CreatePlugin(a[0], description)
		if e == nil {
			printJSON(p)
		}
		return e
	}}
	create.Flags().StringVar(&description, "description", "", "What it does")
	var importID string
	importSkill := &cobra.Command{
		Use:     "import-skill URL",
		Short:   "Import a trusted GitHub, skills.sh or HTTPS SKILL.md link as a disabled Agent Plugin",
		Example: "  gerdr plugin import-skill https://github.com/OWNER/REPO/tree/main/skills/music",
		Args:    cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			p, err := manager().ImportSkillPlugin(cmd.Context(), args[0], importID)
			if err == nil {
				printJSON(p)
			}
			return err
		},
	}
	importSkill.Flags().StringVar(&importID, "name", "", "Plugin ID (defaults to the skill name)")
	cmd.AddCommand(create, importSkill, &cobra.Command{Use: "install DIR", Short: "Install a trusted local Agent Plugins v1 directory", Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, a []string) error {
		p, e := manager().InstallPlugin(a[0])
		if e == nil {
			printJSON(p)
		}
		return e
	}},
		&cobra.Command{Use: "remove NAME", Short: "Archive the package, retaining personal memory", Args: cobra.ExactArgs(1), RunE: func(_ *cobra.Command, a []string) error { return manager().ArchivePlugin(a[0]) }})
	for _, part := range []string{"memory", "skill", "mcp"} {
		var write bool
		use := part + " NAME"
		n := 1
		if part == "skill" {
			use += " SKILL"
			n++
		}
		c := &cobra.Command{Use: use, Short: "Read or replace the plugin's " + part + " file", Args: cobra.ExactArgs(n), RunE: func(_ *cobra.Command, a []string) error {
			var in *string
			if write {
				b, e := io.ReadAll(os.Stdin)
				if e != nil {
					return e
				}
				v := string(b)
				in = &v
			}
			skill := ""
			if n == 2 {
				skill = a[1]
			}
			v, e := manager().PluginFile(project, a[0], part, skill, in)
			if e == nil && !write {
				_, e = os.Stdout.WriteString(v)
			}
			return e
		}}
		c.Flags().BoolVar(&write, "write", false, "Replace with stdin")
		cmd.AddCommand(c)
	}
	return cmd
}
