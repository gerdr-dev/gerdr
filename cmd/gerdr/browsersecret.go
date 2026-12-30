package main

import (
	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

type simpleCmd func(use, zh, en string, args cobra.PositionalArgs, build func(args []string) (string, chromeext.ActArgs, error)) *cobra.Command

// gerdr browser copy-secret: moving a key from one page to another without reading it (internal/chromeext/secrets.go).
func browserCopySecretCmd(simple simpleCmd) *cobra.Command {
	var a chromeext.ActArgs
	cmd := simple("copy-secret <ref>", "取页面上的密钥存成一个名字，不显示值；在别的页面用 fill <ref> '{{secret:名字}}' 填入", "Keep a secret on the page under a name without showing it; fill <ref> '{{secret:name}}' puts it in on another page",
		cobra.ExactArgs(1), func(args []string) (string, chromeext.ActArgs, error) {
			a.Target = args[0]
			return "secret_copy", a, nil
		})
	cmd.Long = i18n.S(`把密钥（API key、token、Signing Secret）从一个网页搬到另一个网页，值不进对话：Gerdr 取值、保存在内存里，你只拿到名字和长度。

  gerdr browser copy-secret e12 --as slack --for console.example.com --reveal e13
  gerdr browser open https://console.example.com/env
  gerdr browser fill e40 '{{secret:slack}}'        # 填入并核对；可以拼接：'{{secret:a}},{{secret:b}}'

保存 12 小时，Gerdr 重启就清掉，只能填到 --for 写的网站。截图不遮挡：值显示着的时候别截图。`,
		`Move a secret (API key, token, signing secret) from one web page to another, its value never in the conversation:
Gerdr takes it and keeps it in memory, you only get a name and the length.

  gerdr browser copy-secret e12 --as slack --for console.example.com --reveal e13
  gerdr browser open https://console.example.com/env
  gerdr browser fill e40 '{{secret:slack}}'        # filled in and checked; can be combined: '{{secret:a}},{{secret:b}}'

Kept for 12 hours and not across a Gerdr restart; only goes to the sites in --for. Screenshots aren't covered: don't
take one while the value is shown.`)
	cmd.Flags().StringVar(&a.Name, "as", "", i18n.S("存成什么名字", "the name to keep it under"))
	cmd.Flags().StringSliceVar(&a.For, "for", nil, i18n.S("可以填到哪些网站（主机名）", "the hosts it may be filled in on"))
	cmd.Flags().StringVar(&a.Reveal, "reveal", "", i18n.S("值显示成圆点时，先点这个「显示」按钮（ref）", "click this Show button (a ref) first, when the value is dots"))
	cmd.Flags().BoolVar(&a.ByButton, "button", false, i18n.S("<ref> 是页面自己的「复制」按钮：点它，取它复制的内容", "<ref> is the page's own Copy button: click it and take what it copies"))
	_ = cmd.MarkFlagRequired("as")
	_ = cmd.MarkFlagRequired("for")
	return cmd
}
