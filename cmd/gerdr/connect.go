package main

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// connectCmd: Gerdr Connect (docs/dev/CONNECT.md): sign this computer in with Google, and pair with the account's
// other computers by an 8-digit code to drive them from anywhere, through NAT hole punching. Not in
// sysenv.SafeGerdrCLI: an agent minting a pairing code or signing the computer in to an account needs the person's
// eye, like `gerdr remote pair`.
func connectCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use: "connect",
		Short: i18n.S("Gerdr Connect：用谷歌账号登录，同一账号的电脑之间打洞直连（不用域名、不用中继）：login / status / code / pair / devices / relay / logout",
			"Gerdr Connect: sign in with Google; computers of one account reach each other by hole punching (no domain, no relay): login / status / code / pair / devices / relay / logout"),
	}
	var server string
	var noOpen bool
	login := &cobra.Command{
		Use:   "login",
		Short: i18n.S("用谷歌账号登录这台电脑（会打开浏览器）", "Sign this computer in with Google (opens the browser)"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out struct{ URL string }
			if err := c.do("POST", "/api/connect/login", map[string]any{"server": server}, &out); err != nil {
				return err
			}
			fmt.Println(i18n.S("在浏览器里用谷歌账号登录：", "Sign in with Google in the browser:"))
			fmt.Println("  " + out.URL)
			if !noOpen {
				openBrowser(out.URL)
			}
			deadline := time.Now().Add(10 * time.Minute)
			for time.Now().Before(deadline) {
				time.Sleep(time.Second)
				var st struct {
					Status struct {
						SignedIn  bool   `json:"signedIn"`
						LoggingIn bool   `json:"loggingIn"`
						LoginErr  string `json:"loginErr"`
						Email     string `json:"email"`
					} `json:"status"`
				}
				if err := c.do("GET", "/api/connect", nil, &st); err != nil {
					return err
				}
				if st.Status.LoginErr != "" {
					return errors.New(st.Status.LoginErr)
				}
				if !st.Status.LoggingIn {
					if st.Status.SignedIn {
						fmt.Printf(i18n.S("登录好了：%s\n", "Signed in: %s\n"), st.Status.Email)
						return nil
					}
					return errors.New(i18n.S("登录没完成", "the sign-in didn't finish"))
				}
			}
			return errors.New(i18n.S("等登录超时了", "timed out waiting for the sign-in"))
		},
	}
	login.Flags().StringVar(&server, "server", "", i18n.S("Connect 服务地址（默认 https://connect.gerdr.dev，或 GERDR_CONNECT_SERVER）", "the Connect server (default https://connect.gerdr.dev, or GERDR_CONNECT_SERVER)"))
	login.Flags().BoolVar(&noOpen, "no-open", false, i18n.S("只打印地址，不打开浏览器", "only print the address, don't open the browser"))
	cmd.AddCommand(login)

	cmd.AddCommand(&cobra.Command{
		Use:   "status",
		Short: i18n.S("登录了哪个账号、连没连上、账号里的设备（每台怎么走：direct 打洞直连 / relay 经中转）", "Which account, connected or not, the account's devices (how each is reached: direct / relay)"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("GET", "/api/connect", nil, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	})

	var legacy bool
	code := &cobra.Command{
		Use: "code",
		Short: i18n.S("在这台电脑上出一个 8 位配对码（5 分钟内有效、只能试一次），到另一台上 `gerdr connect pair` 输入它",
			"Show an 8-digit pairing code on this computer (5 minutes, one try), to type on the other one with `gerdr connect pair`"),
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			path := "/api/connect/code"
			if legacy {
				path += "?legacy=1"
			}
			var out struct {
				Code    string    `json:"code"`
				Expires time.Time `json:"expires"`
			}
			if err := c.do("POST", path, nil, &out); err != nil {
				return err
			}
			fmt.Printf(i18n.S("配对码：%s %s（%s 前有效）\n", "Pairing code: %s %s (valid until %s)\n"), out.Code[:len(out.Code)/2], out.Code[len(out.Code)/2:], out.Expires.Local().Format("15:04"))
			return nil
		},
	}
	code.Flags().BoolVar(&legacy, "legacy", false, i18n.S("出 6 位的码：另一台是旧版 Gerdr，只认 6 位时用", "a 6-digit code, for another device whose older Gerdr only takes 6"))
	cmd.AddCommand(code)

	var name string
	pair := &cobra.Command{
		Use: i18n.S("pair <设备 id 或名字> <配对码>", "pair <device id or name> <code>"),
		Short: i18n.S("连上账号里的另一台电脑：输入它屏幕上的配对码（那台上 `gerdr connect code`）。之后它出现在 `gerdr host list` 里",
			"Connect another computer of the account: type the code shown on it (`gerdr connect code` there). It then shows in `gerdr host list`"),
		Args: cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			dev, err := connectDevice(c, args[0])
			if err != nil {
				return err
			}
			var out map[string]any
			if err := c.do("POST", "/api/connect/pair", map[string]any{"device": dev, "code": args[1], "name": name}, &out); err != nil {
				return err
			}
			printJSON(out)
			return nil
		},
	}
	pair.Flags().StringVar(&name, "name", "", i18n.S("显示的名字（默认用那台电脑的名字）", "the name to show (default: that computer's own)"))
	cmd.AddCommand(pair)

	cmd.AddCommand(&cobra.Command{
		Use:   "devices",
		Short: i18n.S("账号里的设备：id、名字、在不在线、这台是否已经连上它（host）", "The account's devices: id, name, online, whether this computer already drives it (host)"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var st connectState
			if err := c.do("GET", "/api/connect", nil, &st); err != nil {
				return err
			}
			var out []map[string]any
			for _, d := range st.Status.Devices {
				if d.Self {
					continue
				}
				out = append(out, map[string]any{"id": d.ID, "name": d.Name, "kind": d.Kind, "online": d.Online,
					"host": st.Paired[d.ID], "path": st.Status.Paths[d.ID]})
			}
			printJSON(out)
			return nil
		},
	})

	cmd.AddCommand(&cobra.Command{
		Use:   "remove <device id or name>",
		Short: i18n.S("把一台设备从账号里删掉（它要重新登录才回来；已经配过对的照样要在那台电脑的设备列表里移除）", "Remove a device from the account (it has to sign in again; to revoke a pairing, also remove it from that computer's device list)"),
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			dev, err := connectDevice(c, args[0])
			if err != nil {
				return err
			}
			return c.do("DELETE", "/api/connect/devices/"+dev, nil, nil)
		},
	})

	var remove bool
	logout := &cobra.Command{
		Use:   "logout",
		Short: i18n.S("登出这台电脑（--remove 同时从账号里删掉它）", "Sign this computer out (--remove also deletes it from the account)"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return c.do("POST", "/api/connect/logout", map[string]any{"remove": remove}, nil)
		},
	}
	logout.Flags().BoolVar(&remove, "remove", false, i18n.S("同时从账号里删掉这台电脑", "also delete this computer from the account"))
	cmd.AddCommand(logout)
	cmd.AddCommand(connectRelayCmd())
	return cmd
}

type connectState struct {
	Status struct {
		Devices []struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			Kind   string `json:"kind"`
			Online bool   `json:"online"`
			Self   bool   `json:"self"`
		} `json:"devices"`
		Paths map[string]string `json:"paths"`
	} `json:"status"`
	Paired map[string]string `json:"paired"`
}

// connectDevice resolves a device id or name (case-insensitive) on the account.
func connectDevice(c *apiClient, arg string) (string, error) {
	var st connectState
	if err := c.do("GET", "/api/connect", nil, &st); err != nil {
		return "", err
	}
	var hits []string
	for _, d := range st.Status.Devices {
		if d.Self {
			continue
		}
		if d.ID == arg {
			return d.ID, nil
		}
		if strings.EqualFold(d.Name, arg) {
			hits = append(hits, d.ID)
		}
	}
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return "", fmt.Errorf(i18n.S("账号里没有 %q 这台设备（`gerdr connect devices` 看列表）", "no device %q on the account (see `gerdr connect devices`)"), arg)
	}
	return "", fmt.Errorf(i18n.S("有几台都叫 %q，用 id：%s", "several devices are called %q; use the id: %s"), arg, strings.Join(hits, ", "))
}
