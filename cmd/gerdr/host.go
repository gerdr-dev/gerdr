package main

import (
	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// hostCmd: the other computers this one controls (docs/dev/MULTIHOST.md), and doing things on them directly: list
// them, run a command there (exec, the ssh of it), copy files there and back (cp, the scp of it). One group so an
// agent finds all three from `gerdr host --help`. Sessions on them stay under `gerdr session` (`new --host`).
func hostCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "host",
		Short: i18n.S("这台电脑控制的其他电脑：连上（invite / add）、列出（list）、在上面跑命令（exec）、来回拷文件 / 目录（cp）", "Other computers this one controls: connect them (invite / add), list them, run a command there (exec), copy files / folders there and back (cp)"),
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: i18n.S("这台电脑控制的其他电脑（id 给 exec / cp / session new --host 用）：它们上面的会话在 session list 里带 host", "Other computers this one controls (their id goes to exec / cp / session new --host); their sessions show in session list with a host"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out []map[string]any
			if err := c.do("GET", "/api/hosts", nil, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})
	var name string
	add := &cobra.Command{
		Use: i18n.S("add <配对串>", "add <invite>"),
		Short: i18n.S("连上另一台电脑：贴它给的配对串（那台上 `gerdr host invite` 或 设置 → 远程访问 →「让另一台 Gerdr 控制这台」）。同一台再配一次会顶掉旧的、保留 id",
			"Connect another computer: paste the invite it gave (`gerdr host invite` there, or Settings → Remote access → \"Let another Gerdr control this computer\"). Pairing the same computer again replaces it and keeps its id"),
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/hosts", map[string]any{"invite": args[0], "name": name}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	}
	add.Flags().StringVar(&name, "name", "", i18n.S("显示的名字（默认用那台电脑的名字）", "the name to show (default: that computer's own)"))
	cmd.AddCommand(add)
	cmd.AddCommand(&cobra.Command{
		Use: "invite",
		Short: i18n.S("在要被控制的这台上出一个配对串（5 分钟、用一次），贴到控制它的那台的 `gerdr host add`。两台在同一个局域网或 tailnet 就行，不用开远程访问；连上后那台能在这台上做任何事",
			"On the computer to be controlled: a one-off invite (5 minutes, works once) for `gerdr host add` on the one that will control it. Both on one local network or tailnet is enough, no remote access needed; once connected, that computer can do anything here"),
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/remote/pair-code", map[string]any{"peer": true}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   i18n.S("remove <id>", "remove <id>"),
		Short: i18n.S("不再控制这台电脑（它那边的设备列表里还留着，到那台上踢掉）", "Stop controlling that computer (it stays in that computer's device list until removed there)"),
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return c.do("DELETE", "/api/hosts/"+args[0], nil, nil)
		},
	})
	cmd.AddCommand(hostExecCmd(), hostCpCmd())
	return cmd
}
