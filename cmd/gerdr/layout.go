package main

// gerdr workspace / tab / pane …: let an agent see and rearrange the layout (sort tabs into workspaces, split panes together),
// shaped after herdr's commands of the same names. The work happens on the server (internal/server/layoutapi.go), scoped to the
// caller's herdr-style session; these commands only parse flags and print the JSON it returns.

import (
	"fmt"
	"path/filepath"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/server"
)

func layoutCall(method string, p server.LayoutParams) error {
	c, err := newAPIClient()
	if err != nil {
		return err
	}
	var out any
	who := c.caller()
	if err := c.do("POST", "/api/layout/op", map[string]any{"method": method, "from": who.Session, "term": who.Term, "project": who.Project, "params": p}, &out); err != nil {
		return err
	}
	printJSON(out)
	return nil
}

// moveFlags: where `pane move` / `tab move` put things (herdr's pane move flags, plus left / up and --position).
func moveFlags(cmd *cobra.Command, p *server.LayoutParams, what string) {
	f := cmd.Flags()
	f.StringVar(&p.Tab, "tab", "", "split it into this tab (beside the whole tab, or beside --target-pane)")
	f.StringVar(&p.TargetPane, "target-pane", "", "split it beside this pane (pane id, or the conversation it shows)")
	f.StringVar(&p.Split, "split", "right", "with --tab / --target-pane: which side it goes on: right, down, left, up")
	f.Float64Var(&p.Ratio, "ratio", 0.5, "with --tab / --target-pane: its share of the split, 0.1–0.9")
	f.StringVar(&p.Workspace, "workspace", "", "make it a tab in this workspace (id, number or label)")
	f.BoolVar(&p.NewWorkspace, "new-workspace", false, "make it the first tab of a new workspace")
	f.StringVar(&p.Label, "label", "", "with --new-workspace: the workspace's label (default: the tab's)")
	f.IntVar(&p.Position, "position", 0, "with --workspace / --new-workspace: its place among the tabs / workspaces, 1 = first (default last)")
	if what == "pane" {
		f.BoolVar(&p.NewTab, "new-tab", false, "make it a tab of its own in the same workspace (or --workspace)")
		f.StringVar(&p.TabLabel, "tab-label", "", "when it becomes a tab of its own: the tab's label")
	}
}

// projectCmd: Gerdr projects (the sidebar's project list). A project holds its own workspaces, panels, skills and memory;
// most other commands take --project <id>.
func projectCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "project",
		Short: "List / create Gerdr projects, set their icons (the sidebar's projects: each has its own workspaces, panels, skills and memory)",
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List projects (JSON): id (what --project takes), name, how many workspaces; current = the one you're in",
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("project.list", server.LayoutParams{}) },
	})
	var np server.LayoutParams
	create := &cobra.Command{
		Use:   "new <name>",
		Short: "Create a project, as the sidebar's New project does (the name is also its id). Doesn't switch to it",
		Long: `Create a project, as the sidebar's New project does. The name is also its id, the one --project takes
(gerdr panel install --project <id>, gerdr skill add --project <id> …); it can't contain / \ or . and can't be
taken, case-insensitively. A project that existed before under that name gets its workspaces back; otherwise it
starts with one empty workspace (in --cwd). No window switches to it: the person picks it in the sidebar.`,
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			np.ID = a[0]
			if np.Cwd != "" {
				dir, err := filepath.Abs(expandHome(np.Cwd))
				if err != nil {
					return err
				}
				np.Cwd = dir
			}
			return layoutCall("project.new", np)
		},
	}
	create.Flags().StringVar(&np.Cwd, "cwd", "", "folder its first workspace starts in")
	cmd.AddCommand(create)
	var ip server.LayoutParams
	var iconText, iconImage string
	icon := &cobra.Command{
		Use:   "icon <project> [icon]",
		Short: "Set a project's icon on the rail (as Settings → Projects & panels does): a glyph / line icon key, --text, --image, with --color; none = its initials",
		Long: `Set the icon a project shows on the strip at the left (Settings → Projects & panels → the project's icon):

  gerdr project icon lb rocket --color teal          a built-in glyph / line icon (the keys gerdr panel icon takes)
  gerdr project icon lb --text LB --color "#2563eb"  up to 3 characters on a tile of the colour
  gerdr project icon lb --color violet               its initials on a tile of the colour
  gerdr project icon lb --image ~/logo.png           a picture (cut to a square and shrunk to 112px)
  gerdr project icon lb                              back to its plain initials

<project> is its id or name (gerdr project list). --color: a palette name (red rose orange amber green teal cyan
sky indigo violet pink slate) or #rrggbb.`,
		Args: cobra.RangeArgs(1, 2),
		RunE: func(_ *cobra.Command, a []string) error {
			ip.ID = a[0]
			ic := ""
			if len(a) == 2 {
				ic = a[1]
			}
			var err error
			if ip.Icon, err = iconFlags(ic, iconText, iconImage); err != nil {
				return err
			}
			return layoutCall("project.icon", ip)
		},
	}
	icon.Flags().StringVar(&ip.Color, "color", "", "a palette colour (red, teal…) or #rrggbb")
	icon.Flags().StringVar(&iconText, "text", "", "a text icon: up to 3 characters")
	icon.Flags().StringVar(&iconImage, "image", "", "a picture file (PNG, JPEG, GIF, WebP) as the icon")
	cmd.AddCommand(icon)
	for _, pause := range []bool{true, false} {
		method, use, short := "project.pause", "pause <project>", "Pause a project: nothing wakes its agents by itself until it's resumed (saves tokens while you're away)"
		long := `Pause a project, as its right-click menu's Pause does: nothing that would wake an agent there without a
person runs until it's resumed — its panels' schedules, triggers and streams (a board's secretary handed incoming
messages, wait_for timing out, compacting conversations), reports to a coordinator, gerdr event watch and gerdr wait
firing. They are held, not dropped, and go on resume (schedules catch up once). What a person sends still goes, and a
turn already running runs on. <project> is its id or name (gerdr project list shows "paused").`
		if !pause {
			method, use, short = "project.resume", "resume <project>", "Resume a paused project: what was held while paused goes now, schedules catch up once"
			long = ""
		}
		cmd.AddCommand(&cobra.Command{
			Use: use, Short: short, Long: long, Args: cobra.ExactArgs(1),
			RunE: func(_ *cobra.Command, a []string) error {
				return layoutCall(method, server.LayoutParams{ID: a[0]})
			},
		})
	}
	return cmd
}

// iconFlags turns an icon command's [icon] / --text / --image into the one icon value (server/icon.go); at most one.
func iconFlags(icon, text, image string) (string, error) {
	n := 0
	for _, v := range []string{icon, text, image} {
		if v != "" {
			n++
		}
	}
	if n > 1 {
		return "", fmt.Errorf("give one of [icon], --text and --image")
	}
	switch {
	case text != "":
		return server.TextIcon + text, nil
	case image != "":
		return server.IconFromImage(expandHome(image))
	}
	return icon, nil
}

func workspaceCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "workspace", Short: "List / create / rename / reorder / close workspaces in Gerdr (JSON, your session only)"}
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List workspaces, in sidebar order",
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("workspace.list", server.LayoutParams{}) },
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "get <workspace>",
		Short: "Show a workspace and its tabs (workspace = id, number or label)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("workspace.get", server.LayoutParams{ID: a[0]})
		},
	})
	// No "tab create": an empty tab exists only while someone looks at it (ui layout.dropIdleBlanks), so one made
	// out of sight would be gone at the next change on screen. Open a conversation instead (gerdr session new).
	cmd.AddCommand(&cobra.Command{
		Use:   "rename <workspace> <label>",
		Short: "Rename a workspace",
		Args:  cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("workspace.rename", server.LayoutParams{ID: a[0], Label: a[1]})
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "cwd <workspace> <folder>",
		Short: "Change the folder a workspace's new tabs start in (after its project folder moved; its conversations: gerdr session cwd)",
		Args:  cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, a []string) error {
			dir, err := filepath.Abs(expandHome(a[1]))
			if err != nil {
				return err
			}
			return layoutCall("workspace.cwd", server.LayoutParams{ID: a[0], Cwd: dir})
		},
	})
	var mp server.LayoutParams
	move := &cobra.Command{
		Use:   "move <workspace> --position N",
		Short: "Move a workspace to another place in the sidebar",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			mp.ID = a[0]
			return layoutCall("workspace.move", mp)
		},
	}
	move.Flags().IntVar(&mp.Position, "position", 0, "1 = first")
	cmd.AddCommand(move)
	cmd.AddCommand(&cobra.Command{
		Use:   "close <workspace>",
		Short: "Remove an empty workspace (refuses one that still shows a conversation or a terminal)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("workspace.close", server.LayoutParams{ID: a[0]})
		},
	})
	return cmd
}

func tabCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "tab", Short: "List / create / rename / move / close tabs in Gerdr (JSON, your session only)"}
	var lp server.LayoutParams
	list := &cobra.Command{
		Use:   "list",
		Short: "List tabs (split: row(a, b) = a left of b, col(a, b) = a above b)",
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("tab.list", lp) },
	}
	list.Flags().StringVar(&lp.Workspace, "workspace", "", "only this workspace's")
	cmd.AddCommand(list)
	cmd.AddCommand(&cobra.Command{
		Use:   "get <tab>",
		Short: "Show a tab and its panes (tab = id or label)",
		Args:  cobra.ExactArgs(1),
		RunE:  func(_ *cobra.Command, a []string) error { return layoutCall("tab.get", server.LayoutParams{ID: a[0]}) },
	})
	var cp server.LayoutParams
	create := &cobra.Command{
		Use:   "create",
		Short: "Create an empty tab (default: in your own workspace). Doesn't switch to it",
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("tab.create", cp) },
	}
	create.Flags().StringVar(&cp.Workspace, "workspace", "", "which workspace")
	create.Flags().StringVar(&cp.Label, "label", "", "its label")
	create.Flags().StringVar(&cp.Cwd, "cwd", "", "folder for the empty pane (default: the workspace's)")
	create.Flags().IntVar(&cp.Position, "position", 0, "its place among the tabs, 1 = first (default last)")
	cmd.AddCommand(create)
	cmd.AddCommand(&cobra.Command{
		Use:   "rename <tab> <label>",
		Short: `Rename a tab ("" = back to the default label, its folder)`,
		Args:  cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("tab.rename", server.LayoutParams{ID: a[0], Label: a[1]})
		},
	})
	var mp server.LayoutParams
	move := &cobra.Command{
		Use:   "move <tab>",
		Short: "Move a whole tab (splits and all): to a workspace / place (--workspace, --position, --new-workspace), or merge it into another tab (--tab / --target-pane)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			mp.ID = a[0]
			return layoutCall("tab.move", mp)
		},
	}
	moveFlags(move, &mp, "tab")
	cmd.AddCommand(move)
	cmd.AddCommand(&cobra.Command{
		Use:   "close <tab>",
		Short: "Remove an empty tab (refuses one that still shows a conversation or a terminal)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("tab.close", server.LayoutParams{ID: a[0]})
		},
	})
	return cmd
}

func paneCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "pane",
		Short: "List / inspect / move / swap panes in Gerdr (JSON, your session only)",
		Long:  "A pane can be named by its pane id or by the conversation it shows (session id, 4+ character id prefix, or title).",
	}
	var lp server.LayoutParams
	list := &cobra.Command{
		Use:   "list",
		Short: i18n.S("列出项目里所有分屏的位置和内容，包括面板的当前页面（可能上百个）。只看你旁边的用 gerdr pane layout", "List every pane of the project, its location and what it shows, including the current page of each panel (can be over a hundred). For what is beside you, gerdr pane layout"),
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("pane.list", lp) },
	}
	list.Flags().StringVar(&lp.Workspace, "workspace", "", "only this workspace's")
	cmd.AddCommand(list)
	cmd.AddCommand(&cobra.Command{
		Use:   "current",
		Short: "Your own pane",
		RunE:  func(_ *cobra.Command, _ []string) error { return layoutCall("pane.current", server.LayoutParams{}) },
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "get <pane>",
		Short: "Show a pane",
		Args:  cobra.ExactArgs(1),
		RunE:  func(_ *cobra.Command, a []string) error { return layoutCall("pane.get", server.LayoutParams{ID: a[0]}) },
	})
	var rp server.LayoutParams
	read := &cobra.Command{
		Use:   "read [pane]",
		Short: "A terminal pane's recent output as plain text (default: the terminal next to you in your tab)",
		Long: "Prints what the terminal shows, colors and cursor tricks removed: e.g. the output of a command the user ran there\n" +
			"from the chat's \"run in terminal\". Full-screen programs (vim, less) aren't captured while they're open.",
		Args: cobra.MaximumNArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			if len(a) == 1 {
				rp.ID = a[0]
			}
			if rp.Lines == 0 {
				rp.Lines = -1 // all; 0 on the wire means the default
			}
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			who := c.caller()
			var out struct {
				Text string `json:"text"`
			}
			if err := c.do("POST", "/api/layout/op", map[string]any{"method": "pane.read", "from": who.Session, "term": who.Term, "project": who.Project, "params": rp}, &out); err != nil {
				return err
			}
			fmt.Println(out.Text)
			return nil
		},
	}
	read.Flags().IntVar(&rp.Lines, "lines", 100, "how many of the last lines (0 = all that's kept)")
	cmd.AddCommand(read)
	var tp server.LayoutParams
	send := &cobra.Command{
		Use:   "send [pane] <text>",
		Short: "Type into a terminal pane and press Enter (default: the terminal next to you in your tab); works on another computer's terminal too",
		Long: "Types the text into the terminal as if the user did, then Enter (--no-enter: not). Nothing waits for the command:\n" +
			"follow with `gerdr pane read` to see what it printed. For a one-off command on another computer, gerdr host exec gives\n" +
			"its output and exit code directly; this is for what lives in a terminal the user watches (a dev server, a REPL, tail -f).",
		Args: cobra.RangeArgs(1, 2),
		RunE: func(_ *cobra.Command, a []string) error {
			tp.ID, tp.Text = "", a[len(a)-1]
			if len(a) == 2 {
				tp.ID = a[0]
			}
			return layoutCall("pane.send", tp)
		},
	}
	send.Flags().BoolVar(&tp.NoEnter, "no-enter", false, "don't press Enter after the text (e.g. to answer a prompt key by key)")
	cmd.AddCommand(send)
	var yp server.LayoutParams
	layout := &cobra.Command{
		Use:   "layout [pane]",
		Short: i18n.S("查看你所在标签页的分屏（默认）、各自的位置和内容。self 标记当前会话，panel 给出面板标识、当前路径和可选标题", "Show your own tab (the default): its splits, pane contents and rects (fractions of the tab). self marks your conversation. panel gives the key, current path and optional title"),
		Args:  cobra.MaximumNArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			if len(a) == 1 {
				yp.ID = a[0]
			}
			return layoutCall("pane.layout", yp)
		},
	}
	layout.Flags().StringVar(&yp.Tab, "tab", "", "this tab instead of a pane's")
	cmd.AddCommand(layout)
	var mp server.LayoutParams
	move := &cobra.Command{
		Use:   "move <pane>",
		Short: "Move a pane: split it into a tab (--tab / --target-pane, --split), or make it a tab of its own (--new-tab, --workspace, --new-workspace)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			mp.ID = a[0]
			return layoutCall("pane.move", mp)
		},
	}
	moveFlags(move, &mp, "pane")
	cmd.AddCommand(move)
	var sp server.LayoutParams
	swap := &cobra.Command{
		Use:   "swap <pane> --target-pane <pane>",
		Short: "Swap two panes' places (also across tabs)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			sp.ID = a[0]
			return layoutCall("pane.swap", sp)
		},
	}
	swap.Flags().StringVar(&sp.TargetPane, "target-pane", "", "the other pane")
	cmd.AddCommand(swap)
	var fit string
	float := &cobra.Command{
		Use: "float <pane>",
		Short: "Float a Browser pane over the others in its tab (picture-in-picture; the user drags / resizes it). Needs another pane left in the split. " +
			"Its page is laid out at a fixed size whatever the box's (--fit pc 1280x800, pad 820x1180, mobile 390x844; default pc), shown as its stream (clicks and keys go through it); " +
			"--fit on a floating pane changes it",
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("pane.float", server.LayoutParams{ID: a[0], Fit: fit})
		},
	}
	float.Flags().StringVar(&fit, "fit", "", "the page's size while floating: pc, pad or mobile")
	cmd.AddCommand(float)
	cmd.AddCommand(&cobra.Command{
		Use: "fit <pane> auto|pc|pad|mobile",
		Short: "A Browser pane's page size, on every device that shows it (the pane's ⋯ menu). auto: the pane's own size " +
			"(a phone gets its phone layout); pc 1280x800, pad 820x1180, mobile 390x844: the page laid out at that size and shown scaled " +
			"to the pane, pad / mobile also as that device to sites (the page reloads). On a floating pane it sets the floating size",
		Args: cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("pane.fit", server.LayoutParams{ID: a[0], Fit: a[1]})
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use: "minimize <pane>",
		Short: "Fold a Browser pane to a small chip in its tab's corner (floated first when docked; its page keeps running, " +
			"its picture stops). Needs another pane left in the split. restore puts it back where it was (docked, or floating), dock always in the split",
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("pane.minimize", server.LayoutParams{ID: a[0]})
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "restore <pane>",
		Short: "Open a minimized Browser pane again where it was: back in the split if it was docked, else floating",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("pane.restore", server.LayoutParams{ID: a[0]})
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "dock <pane>",
		Short: "Put a floating pane back in its place in the split",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			return layoutCall("pane.dock", server.LayoutParams{ID: a[0]})
		},
	})
	return cmd
}
