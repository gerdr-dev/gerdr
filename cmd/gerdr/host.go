package main

import (
	"errors"
	"fmt"
	"strings"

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
	var name, code string
	add := &cobra.Command{
		Use: i18n.S("add <配对串> | add <附近电脑的名字或地址> --code <配对码>", "add <invite> | add <nearby computer's name, or its address> --code <code>"),
		Short: i18n.S("连上另一台电脑：贴它给的配对串（那台上 `gerdr host invite` 或 设置 → 远程访问 →「让另一台 Gerdr 控制这台」）。同一台再配一次会顶掉旧的、保留 id",
			"Connect another computer: paste the invite it gave (`gerdr host invite` there, or Settings → Remote access → \"Let another Gerdr control this computer\"). Pairing the same computer again replaces it and keeps its id"),
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if code != "" && !strings.Contains(args[0], "://") {
				// A computer from `host nearby`, by its name (or the start of its fingerprint)
				var list []map[string]any
				if err := c.do("GET", "/api/hosts/nearby", nil, &list); err != nil {
					return err
				}
				var hit map[string]any
				for _, n := range list {
					if strings.EqualFold(fmt.Sprint(n["name"]), args[0]) || strings.HasPrefix(fmt.Sprint(n["fp"]), strings.ToLower(args[0])) {
						hit = n
					}
				}
				req := map[string]any{"nearby": hit, "code": code, "name": name}
				if hit == nil {
					// Not among the nearby ones (discovery may not get through this network): an address typed by hand
					req = map[string]any{"address": args[0], "code": code, "name": name}
				}
				if err := c.do("POST", "/api/hosts", req, &out); err != nil {
					return err
				}
				printJSON(out)
				return nil
			}
			if err := c.do("POST", "/api/hosts", map[string]any{"invite": args[0], "name": name}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	}
	add.Flags().StringVar(&name, "name", "", i18n.S("显示的名字（默认用那台电脑的名字）", "the name to show (default: that computer's own)"))
	add.Flags().StringVar(&code, "code", "", i18n.S("那台电脑屏幕上的 8 位配对码（配 `host nearby` 里的名字或它的地址用，比如 add 192.168.1.5 --code …）", "the 8-character code on that computer's screen (with a name from `host nearby` or its address, e.g. add 192.168.1.5 --code …)"))
	cmd.AddCommand(add)
	cmd.AddCommand(&cobra.Command{
		Use:   "nearby",
		Short: i18n.S("同一个局域网里正在等配对的电脑（那台上有没过期的 `host invite`）；配对用 `host add <名字> --code <码>`", "Computers on the local network waiting to be paired (a live `host invite` there); pair with `host add <name> --code <code>`"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out []map[string]any
			if err := c.do("GET", "/api/hosts/nearby", nil, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})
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
	var off bool
	var relayAddr string
	rl := &cobra.Command{
		Use: i18n.S("relay <中继地址> <名字> <邀请码> | relay --off | relay", "relay <relay-url> <name> <invite-code> | relay --off | relay"),
		Short: i18n.S("在要被控制的这台上：经 dialhome 中继让别的 Gerdr 在外网也连得到，不用域名、不用证书（名字随便起，中继后台出邀请码时填同一个）。不带参数看状态",
			"On the computer to be controlled: let other Gerdrs reach it from anywhere through a dialhome relay, no domain, no certificate (any name; give the same one when making the invite on the relay). No arguments: show the state"),
		Args: cobra.RangeArgs(0, 3),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			switch {
			case off:
				return c.do("DELETE", "/api/remote/peer-relay", nil, nil)
			case len(args) == 3:
				var out map[string]any
				if err := c.do("POST", "/api/remote/peer-relay", map[string]any{"relayURL": args[0], "host": args[1], "invite": args[2], "addr": relayAddr}, &out); err != nil {
					return err
				}
				printJSON(out)
				return nil
			case len(args) == 0:
				var out map[string]any
				if err := c.do("GET", "/api/remote/status", nil, &out); err != nil {
					return err
				}
				printJSON(out["peerRelay"])
				return nil
			}
			return errors.New(i18n.S("要三个参数：中继地址、名字、邀请码", "needs three arguments: relay address, name, invite code"))
		},
	}
	rl.Flags().BoolVar(&off, "off", false, i18n.S("断开中继", "disconnect from the relay"))
	rl.Flags().StringVar(&relayAddr, "addr", "", i18n.S("中继收 TLS 连接的地址，不是 <中继域名>:443 时给（比如中继在代理后面、别的端口上）：relay.example.com:8443",
		"where the relay takes TLS connections, when not <relay host>:443 (a relay behind a proxy on another port): relay.example.com:8443"))
	cmd.AddCommand(rl)
	cmd.AddCommand(hostExecCmd(), hostCpCmd())
	return cmd
}
