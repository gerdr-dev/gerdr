package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// connectRelayCmd: the person's own relay for Gerdr Connect (internal/remote/connectrelay.go). The token / password
// comes on stdin, never as an argument: arguments end up in shell history and agents' transcripts.
func connectRelayCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use: "relay",
		Short: i18n.S("转发线路：打不通直连时数据从哪转（Cloudflare 的 TURN 密钥，或其他 TURN 服务）。只在被连的那台电脑上设，手机不用配。不带参数 = 看现在设的",
			"A relay of your own for when a direct path fails (a Cloudflare TURN key, or a TURN server you run). Set it on the computer being connected to; phones need nothing. No argument: what is set"),
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			var st struct {
				Status struct {
					Relay map[string]any `json:"relay"`
					Saved map[string]any `json:"savedRelays"`
				} `json:"status"`
			}
			if err := c.do("GET", "/api/connect", nil, &st); err != nil {
				return err
			}
			printJSON(map[string]any{"relay": st.Status.Relay, "saved": st.Status.Saved})
			return nil
		},
	}
	var force bool
	put := func(body map[string]any) error {
		in, err := os.Stdin.Stat()
		if err == nil && in.Mode()&os.ModeCharDevice != 0 {
			fmt.Fprintln(os.Stderr, i18n.S("粘贴 API Token 或密码，回车，再按 Ctrl-D：", "Paste the API token or password, Enter, then Ctrl-D:"))
		}
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 64<<10))
		if err != nil {
			return err
		}
		secret := strings.TrimRight(string(b), "\r\n")
		if secret == "" {
			return errors.New(i18n.S("标准输入里没有 API Token / 密码", "no API token / password on stdin"))
		}
		if body["kind"] == "cloudflare" {
			body["token"] = secret
		} else {
			body["password"] = secret
		}
		body["force"] = force
		c, err := newAPIClient()
		if err != nil {
			return err
		}
		return relayCall(c, "PUT", "/api/connect/relay", body)
	}
	cf := &cobra.Command{
		Use: "cloudflare <key-id>",
		Short: i18n.S("用 Cloudflare 的 TURN 密钥（后台 Realtime → TURN Server 里建）；API Token 从标准输入读。先测试，通了才保存",
			"Use a Cloudflare TURN key (made in the dashboard under Realtime → TURN Server); its API token is read from stdin. Tested first, kept only when it works"),
		Example: "  gerdr connect relay cloudflare <key-id> < token.txt",
		Args:    cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			return put(map[string]any{"kind": "cloudflare", "keyId": args[0]})
		},
	}
	turn := &cobra.Command{
		Use: "turn <host:port | turn:… | turns:…> <user>",
		Short: i18n.S("用自建的 TURN 服务器（coturn 等，固定用户名和密码）；密码从标准输入读。先测试，通了才保存",
			"Use a TURN server you run (coturn and the like, a fixed user name and password); the password is read from stdin. Tested first, kept only when it works"),
		Example: "  gerdr connect relay turn turn.example.com:3478 me < password.txt",
		Args:    cobra.ExactArgs(2),
		RunE: func(_ *cobra.Command, args []string) error {
			return put(map[string]any{"kind": "turn", "url": args[0], "username": args[1]})
		},
	}
	for _, c := range []*cobra.Command{cf, turn} {
		c.Flags().BoolVar(&force, "force", false, i18n.S("测试没通过也保存", "keep it even when the test fails"))
	}
	cmd.AddCommand(cf, turn)
	cmd.AddCommand(&cobra.Command{
		Use:   "test",
		Short: i18n.S("测试现在设的转发线路", "Try the relay that is set"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return relayCall(c, "POST", "/api/connect/relay/test", nil)
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:   "off",
		Short: i18n.S("只用公共线路；填过的留着，gerdr connect relay use 切回来", "Use the public relay alone; what was entered is kept, gerdr connect relay use brings it back"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return c.do("DELETE", "/api/connect/relay", nil, nil)
		},
	})
	kinds := []string{"cloudflare", "turn"}
	cmd.AddCommand(&cobra.Command{
		Use:       "use cloudflare|turn",
		Short:     i18n.S("切到以前填过的那个，不用再给 Token / 密码", "Switch to the one entered before, without giving its token / password again"),
		Args:      cobra.MatchAll(cobra.ExactArgs(1), cobra.OnlyValidArgs),
		ValidArgs: kinds,
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return relayCall(c, "PUT", "/api/connect/relay", map[string]any{"kind": args[0]})
		},
	})
	cmd.AddCommand(&cobra.Command{
		Use:       "forget cloudflare|turn",
		Short:     i18n.S("删掉填过的密钥 / 密码", "Delete the key / password that was entered"),
		Args:      cobra.MatchAll(cobra.ExactArgs(1), cobra.OnlyValidArgs),
		ValidArgs: kinds,
		RunE: func(_ *cobra.Command, args []string) error {
			c, err := newAPIClient()
			if err != nil {
				return err
			}
			return c.do("DELETE", "/api/connect/relay?forget="+args[0], nil, nil)
		},
	})
	return cmd
}

func relayCall(c *apiClient, method, path string, body any) error {
	var out struct {
		Test *struct {
			Relay    string `json:"relay"`
			MS       int64  `json:"ms"`
			Receives bool   `json:"receives"`
		} `json:"test"`
	}
	if err := c.do(method, path, body, &out); err != nil {
		return err
	}
	switch {
	case out.Test == nil:
		fmt.Println(i18n.S("已保存，但测试没通过（gerdr connect relay test 看原因）", "Saved, but the test failed (gerdr connect relay test says why)"))
	case out.Test.Receives:
		fmt.Printf(i18n.S("中转可用：%s，%d 毫秒\n", "The relay works: %s, %d ms\n"), out.Test.Relay, out.Test.MS)
	default:
		fmt.Printf(i18n.S("登录成功（%s，%d 毫秒），但没收到转回来的测试数据。自建的检查一下中转用的 UDP 端口有没有放开\n",
			"Signed in to it (%s, %d ms), but the test data didn't come back. If you run it yourself, check that its relay UDP ports are open\n"), out.Test.Relay, out.Test.MS)
	}
	return nil
}
