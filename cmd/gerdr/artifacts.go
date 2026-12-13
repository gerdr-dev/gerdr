package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/artifacts"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// gerdr artifacts: the folder this conversation's artifacts go in, and its records (docs/dev/ARTIFACTS.md). Run by an
// agent inside Gerdr: the server works out which session it is (like `gerdr session`) and that session's folder.
func artifactsCmd() *cobra.Command {
	var dir, session string
	var asJSON bool
	cmd := &cobra.Command{
		Use: "artifacts",
		Short: i18n.S("任务文件夹：这个任务不进仓库、但人要看的东西和依据的资料放哪（打印文件夹），和要记下的链接 / 路径 / 文字",
			"Task folder: where this task's output that isn't committed and the material it is based on go (prints the folder), and the links / paths / text to record"),
		Long: i18n.S(`不进仓库、但人要看或要留的东西（生成的图和视频、报告、草稿、导出的数据、要发布的文案）放进任务文件夹；代码和跟代码走的文档照常提交，不放这里。
只有面板（看板）开的任务对话才有任务文件夹（每个任务一个，系统提示里写着路径）；普通的 Code 对话没有。文件夹第一次放东西时才建，人在面板里浏览、改其中的 Markdown。
不是文件的东西记一条：开的 PR / MR、任务依据的 PRD / 设计稿 / demo / 文档（link）、在仓库外建的东西（path）、一句要留下的结果（text）、文件夹里要人先看的那个文件（file：成片、终稿）。
随手整理：出了新版本用 --supersedes 换掉旧的，过时、记错、重复的用 rm 删掉，标签不清楚、链接或文件位置变了用 edit 改。文件本身用 mv / mkdir 整理，挪了被记下的文件记得 edit 它的 --path。`,
			`What the person needs to see or keep but the repository shouldn't hold (generated images and videos, reports, drafts, exported data, copy to publish) goes in the task folder; code and the docs that belong with it are committed as usual, not put here.
Only task conversations a panel (a board) started have a task folder (one per task, named in the system prompt); a plain Code conversation has none. The folder is created the first time something goes in; the person browses it on the panel and edits its Markdown there.
What isn't a file gets a record: a PR / MR you opened, the PRD / designs / demo / docs the task is based on (link), something created outside the repository (path), a short result worth keeping (text), the file in the folder to look at first among many (file: the final cut, the final draft).
Keep it tidy: replace a record with its newer version (--supersedes), delete outdated, wrong or duplicated ones (rm), fix a vague label or a moved link or file (edit). Organise the files themselves with mv / mkdir; after moving a recorded file, edit its --path.`),
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c := artifactsClient()
			out, err := c.artifactsGet(session, dir)
			if err != nil {
				return err
			}
			if asJSON {
				printJSON(out)
				return nil
			}
			fmt.Println(out.Dir)
			return nil
		},
	}
	cmd.PersistentFlags().StringVar(&dir, "dir", "", i18n.S("别的任务文件夹（绝对路径），不用这个会话的", "another task folder (absolute path) instead of this session's"))
	cmd.PersistentFlags().StringVar(&session, "session", "", i18n.S("哪个会话的（默认：跑这条命令的 agent 自己）", "whose (default: the agent running this command)"))
	cmd.PersistentFlags().BoolVar(&asJSON, "json", false, i18n.S("输出 JSON", "print JSON"))

	cmd.AddCommand(&cobra.Command{
		Use:   "ls",
		Short: i18n.S("列出记录和文件夹顶层的文件", "List the records and the files at the folder's top level"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c := artifactsClient()
			out, err := c.artifactsGet(session, dir)
			if err != nil {
				return err
			}
			var files struct {
				Entries []artifacts.Entry `json:"entries"`
			}
			if out.Exists {
				if err := c.do("GET", "/api/fs/list?path="+url.QueryEscape(out.Dir), nil, &files); err != nil {
					return err
				}
			}
			if asJSON {
				printJSON(map[string]any{"dir": out.Dir, "exists": out.Exists, "items": out.Items, "files": files.Entries})
				return nil
			}
			fmt.Println(out.Dir)
			if !out.Exists {
				fmt.Println(i18n.S("（还没有：第一次放东西时才建）", "(not there yet: created the first time something goes in)"))
				return nil
			}
			for _, it := range out.Items {
				fmt.Println(itemLine(it))
			}
			for _, e := range files.Entries {
				if e.Dir {
					fmt.Printf("  %s/\n", e.Name)
				} else {
					fmt.Printf("  %s  (%d B)\n", e.Name, e.Size)
				}
			}
			return nil
		},
	})

	var label, supersedes string
	record := func(use, short string, kind string, build func(arg string) (artifacts.Item, error)) *cobra.Command {
		c := &cobra.Command{
			Use:   use,
			Short: short,
			Args:  cobra.ExactArgs(1),
			RunE: func(_ *cobra.Command, args []string) error {
				it, err := build(args[0])
				if err != nil {
					return err
				}
				it.Kind, it.Label, it.Supersedes = kind, label, supersedes
				c := artifactsClient()
				body, err := c.artifactsTarget(dir, session)
				if err != nil {
					return err
				}
				for k, v := range map[string]any{"kind": it.Kind, "label": it.Label, "url": it.URL, "path": it.Path, "text": it.Text, "supersedes": it.Supersedes} {
					body[k] = v
				}
				var out struct {
					Dir  string         `json:"dir"`
					Item artifacts.Item `json:"item"`
				}
				if err := c.do("POST", "/api/artifacts", body, &out); err != nil {
					return err
				}
				if asJSON {
					printJSON(out)
					return nil
				}
				fmt.Printf("%s\n%s\n", out.Dir, itemLine(out.Item))
				return nil
			},
		}
		c.Flags().StringVar(&label, "label", "", i18n.S("一句说明（PR、新建的项目、测试账号…）", "a short label (PR, the new project, test account…)"))
		c.Flags().StringVar(&supersedes, "supersedes", "", i18n.S("这条换掉哪一条（新版本取代旧的，旧的那条删掉；id 见 ls）", "the record this one replaces (a newer version; the old one is deleted; id from ls)"))
		return c
	}
	cmd.AddCommand(
		record("link <url>", i18n.S("记一个链接：开的 PR / MR、流水线、发出去的帖子", "Record a link: a PR / MR you opened, a pipeline, a published post"), artifacts.KindLink,
			func(a string) (artifacts.Item, error) { return artifacts.Item{URL: a}, nil }),
		record("path <path>", i18n.S("记一个仓库外的位置：新建的项目、导出的目录", "Record a place outside the repository: a project you created, an export"), artifacts.KindPath,
			func(a string) (artifacts.Item, error) {
				p, err := filepath.Abs(expandHome(a))
				return artifacts.Item{Path: p}, err
			}),
		record("text <text>", i18n.S("记一句要留下的结果（长的写成 .md 放进文件夹再用 file 记下）", "Record a short result worth keeping (longer: write a .md in the folder and record it with file)"), artifacts.KindText,
			func(a string) (artifacts.Item, error) { return artifacts.Item{Text: a}, nil }),
		record("file <file>", i18n.S("记下文件夹里的一个文件（主要的那个：成片、终稿），和其他记录列在一起", "Record a file in the folder (the main one: the final cut, the final draft), listed with the other records"), artifacts.KindFile,
			func(a string) (artifacts.Item, error) {
				p := expandHome(a)
				if !filepath.IsAbs(p) {
					if _, err := os.Stat(p); err == nil { // relative to where the command runs, when it is there
						p, _ = filepath.Abs(p)
					}
				}
				return artifacts.Item{Path: p}, nil
			}),
	)
	// "pin" was this command's name when files showed as a separate pinned strip; kept so older habits still work.
	if f, _, err := cmd.Find([]string{"file"}); err == nil {
		f.Aliases = []string{"pin"}
	}
	cmd.AddCommand(artifactsRmCmd(&dir, &session, &asJSON), artifactsEditCmd(&dir, &session, &asJSON))
	return cmd
}

// target is the body fields naming the folder: --dir, --session, or the agent running the command.
func (c *apiClient) artifactsTarget(dir, session string) (map[string]any, error) {
	body := map[string]any{"dir": expandHome(dir), "session": session}
	if dir == "" && session == "" {
		id := c.selfID()
		if id == "" {
			return nil, errors.New(i18n.S("不知道是哪个会话：在 Gerdr 里的 agent 里跑，或者给 --dir / --session", "Can't tell which session: run it from an agent in Gerdr, or give --dir / --session"))
		}
		body["session"] = id
	}
	return body, nil
}

func artifactsRmCmd(dir, session *string, asJSON *bool) *cobra.Command {
	return &cobra.Command{
		Use:     "rm <id>...",
		Aliases: []string{"retire"},
		Short:   i18n.S("删掉记录（过时的、记错的、重复的；id 见 ls）", "Delete records (outdated, wrong, duplicated; ids from ls)"),
		Args:    cobra.MinimumNArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c := artifactsClient()
			body, err := c.artifactsTarget(*dir, *session)
			if err != nil {
				return err
			}
			body["ids"] = args
			var out map[string]any
			if err := c.do("POST", "/api/artifacts/remove", body, &out); err != nil {
				return err
			}
			if *asJSON {
				printJSON(out)
				return nil
			}
			fmt.Println(i18n.S("已删除", "Deleted"), strings.Join(args, " "))
			return nil
		},
	}
}

func artifactsEditCmd(dir, session *string, asJSON *bool) *cobra.Command {
	var label, link, path, text string
	c := &cobra.Command{
		Use:   "edit <id>",
		Short: i18n.S("改一条记录（原地，id 不变）：换标签、改链接、文件挪了位置", "Change a record in place (same id): a better label, a corrected link, a file that moved"),
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cl := artifactsClient()
			body, err := cl.artifactsTarget(*dir, *session)
			if err != nil {
				return err
			}
			body["id"] = args[0]
			n := 0
			for flag, v := range map[string]string{"label": label, "url": link, "path": path, "text": text} {
				if cmd.Flags().Changed(flag) {
					if flag == "path" {
						v = expandHome(v)
						if !filepath.IsAbs(v) {
							if _, err := os.Stat(v); err == nil { // relative to where the command runs, when it is there
								v, _ = filepath.Abs(v)
							}
						}
					}
					body[flag] = v
					n++
				}
			}
			if n == 0 {
				return errors.New(i18n.S("要改什么：--label / --url / --path / --text", "Nothing to change: --label / --url / --path / --text"))
			}
			var out struct {
				Dir  string         `json:"dir"`
				Item artifacts.Item `json:"item"`
			}
			if err := cl.do("POST", "/api/artifacts/edit", body, &out); err != nil {
				return err
			}
			if *asJSON {
				printJSON(out)
				return nil
			}
			fmt.Println(itemLine(out.Item))
			return nil
		},
	}
	c.Flags().StringVar(&label, "label", "", i18n.S("新标签", "new label"))
	c.Flags().StringVar(&link, "url", "", i18n.S("新链接（link）", "new URL (link)"))
	c.Flags().StringVar(&path, "path", "", i18n.S("新位置（path：绝对路径；file：文件夹里的文件）", "new place (path: absolute; file: a file in the folder)"))
	c.Flags().StringVar(&text, "text", "", i18n.S("新文字（text）", "new text (text)"))
	return c
}

type artifactsInfo struct {
	Dir    string           `json:"dir"`
	Exists bool             `json:"exists"`
	ID     string           `json:"id,omitempty"`
	Items  []artifacts.Item `json:"items"`
}

func artifactsClient() *apiClient {
	c, err := newAPIClient()
	if err != nil {
		fail(err)
	}
	return c
}

func (c *apiClient) artifactsGet(session, dir string) (artifactsInfo, error) {
	var out artifactsInfo
	q := url.Values{}
	switch {
	case dir != "":
		q.Set("dir", expandHome(dir))
	case session != "":
		q.Set("session", session)
	default:
		id := c.selfID()
		if id == "" {
			return out, errors.New(i18n.S("不知道是哪个会话：在 Gerdr 里的 agent 里跑，或者给 --dir / --session", "Can't tell which session: run it from an agent in Gerdr, or give --dir / --session"))
		}
		q.Set("session", id)
	}
	err := c.do("GET", "/api/artifacts?"+q.Encode(), nil, &out)
	return out, err
}

func itemLine(it artifacts.Item) string {
	what := it.URL + it.Path + it.Text
	if it.Label != "" {
		what = it.Label + ": " + what
	}
	return fmt.Sprintf("- [%s] %s  %s  #%s", it.Kind, strings.ReplaceAll(what, "\n", " "), time.UnixMilli(it.At).Format("01-02 15:04"), it.ID)
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, strings.TrimPrefix(p, "~"))
	}
	return p
}
