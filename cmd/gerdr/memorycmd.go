package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/ext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/memlayer"
	"github.com/gerdr-dev/gerdr/internal/repomem"
)

// gerdr memory: the person's memory in its three layers (internal/memlayer): global, a Gerdr project's, a repository's
// notes (internal/repomem). Files only, no server: an agent runs it in its own directory, and the repository is the
// one that directory belongs to (a worktree's is its main repository).
func memoryCmd() *cobra.Command {
	var repo, scope, project, typ string
	var asJSON bool
	which := func() (string, error) {
		d := repo
		if d == "" {
			wd, err := os.Getwd()
			if err != nil {
				return "", err
			}
			d = wd
		}
		if strings.HasPrefix(d, "~/") {
			if h, err := os.UserHomeDir(); err == nil {
				d = filepath.Join(h, d[2:])
			}
		}
		abs, err := filepath.Abs(d)
		if err != nil {
			return "", err
		}
		return repomem.Root(abs), nil
	}
	root := func() string { return config.FromEnv().Dir }
	cmd := &cobra.Command{
		Use: "memory",
		Short: i18n.S("记忆：全局 / 项目 / 仓库三层，所有 Agent 共用，按这条事实在哪儿成立选一层",
			"Memory: three layers (global / project / repository), shared by every agent; pick the one a fact holds in"),
		Long: i18n.S(`记忆分三层，所有 Agent、所有对话共用（Agent 自带的记忆在 Gerdr 里是关着的）：
  global   关于人本身、到处都成立的（~/.gerdr/memory），每个对话都有它的索引
  project  一个 Gerdr 项目里跨仓库成立的（~/.gerdr/projects/<id>/memory），这个项目的对话都有它的索引
  repo     一个仓库的规矩（走不走 MR、谁来合、发布找谁批；~/.gerdr/repo-memory），在这个仓库（或它的 worktree）里干活的对话都有全文
global / project 一条一个 .md（frontmatter name / description / type），MEMORY.md 是索引；repo 一行一条。
只记人说过或确认过、代码和 git 里没有的事。不带子命令：打印当前目录所属仓库的记忆和文件路径。`,
			`Three layers, shared by every agent and conversation (the agents' own memories are off in Gerdr):
  global   about the person, holds everywhere (~/.gerdr/memory); every conversation gets its index
  project  holds across a Gerdr project's repositories (~/.gerdr/projects/<id>/memory); its conversations get the index
  repo     a repository's rules (MR or not, who merges, who approves a release; ~/.gerdr/repo-memory); every
           conversation working in it (or a worktree of it) gets them whole
Global / project: one fact per .md (frontmatter name / description / type), MEMORY.md the index; repo: a line each.
Only what the person said or confirmed and the code and git don't record. Without a subcommand: prints the notes of
the repository the current directory belongs to, and their file.`),
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			r, err := which()
			if err != nil {
				return err
			}
			n := repomem.Read(root(), r)
			if asJSON {
				printJSON(n)
				return nil
			}
			fmt.Printf("%s\n%s\n\n", n.Repo, n.Path)
			if n.Text == "" {
				fmt.Println(i18n.S("（还没有记忆）", "(no notes yet)"))
			} else {
				fmt.Println(n.Text)
			}
			return nil
		},
	}
	cmd.PersistentFlags().StringVar(&repo, "repo", "", i18n.S("哪个仓库（路径；默认：当前目录所属的仓库）", "which repository (a path; default: the one the current directory belongs to)"))
	cmd.PersistentFlags().BoolVar(&asJSON, "json", false, i18n.S("输出 JSON", "print JSON"))

	add := &cobra.Command{
		Use:   "add <fact>",
		Short: i18n.S("记一条（一句话，人说过或确认过的；已经记着的不重复记）：--scope global|project|repo，默认 repo", "Add a fact (one sentence the person said or confirmed; one already there isn't added again): --scope global|project|repo, repo by default"),
		Args:  cobra.MinimumNArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			fact := strings.Join(strings.Fields(strings.Join(args, " ")), " ")
			if fact == "" {
				return errors.New(i18n.S("要记的内容是空的", "nothing to add"))
			}
			if scope == "global" || scope == "project" {
				dir := memlayer.GlobalDir(root())
				if scope == "project" {
					if project == "" {
						return errors.New(i18n.S("--scope project 要带 --project <项目 id>（提示词的 Memory 一节里写着）", "--scope project needs --project <project id> (your prompt's Memory section names it)"))
					}
					d, err := ext.New(root()).ProjectMemoryDir(project)
					if err != nil {
						return err
					}
					dir = d
				}
				path, added, err := memlayer.Add(dir, fact, typ)
				if err != nil {
					return err
				}
				if asJSON {
					printJSON(map[string]any{"scope": scope, "path": path, "added": added})
				} else if !added {
					fmt.Println(i18n.S("已经记着这一条了：", "Already noted: ") + path)
				} else {
					fmt.Println(i18n.S("记下了：", "Noted: ") + path)
				}
				return nil
			}
			if scope != "repo" {
				return fmt.Errorf("--scope %q: global, project or repo", scope)
			}
			r, err := which()
			if err != nil {
				return err
			}
			n, added, err := repomem.Add(root(), r, fact+"（"+time.Now().Format("2006-01-02")+"）")
			if err != nil {
				return err
			}
			if asJSON {
				printJSON(map[string]any{"repo": n.Repo, "path": n.Path, "added": added})
				return nil
			}
			if !added {
				fmt.Println(i18n.S("已经记着这一条了：", "Already noted: ") + n.Path)
				return nil
			}
			fmt.Println(i18n.S("记下了：", "Noted: ") + n.Path)
			return nil
		},
	}
	add.Flags().StringVar(&scope, "scope", "repo", i18n.S("哪一层：global（关于人、到处成立）、project（一个 Gerdr 项目里）、repo（一个仓库）", "which layer: global (about the person, everywhere), project (a Gerdr project), repo (a repository)"))
	add.Flags().StringVar(&project, "project", "", i18n.S("--scope project 时：Gerdr 项目 id", "with --scope project: the Gerdr project's id"))
	add.Flags().StringVar(&typ, "type", "", i18n.S("global / project 条目的类型：user | feedback（默认）| project | reference", "global / project entries' type: user | feedback (default) | project | reference"))
	cmd.AddCommand(add)
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: i18n.S("列出有记忆的仓库和文件", "List the repositories with notes, and their files"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			l := repomem.List(root())
			if asJSON {
				printJSON(l)
				return nil
			}
			for _, n := range l {
				fmt.Printf("%s\t%d\t%s\n", n.Repo, strings.Count(n.Text, "\n")+1, n.Path)
			}
			return nil
		},
	})
	return cmd
}
