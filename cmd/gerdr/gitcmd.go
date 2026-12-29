package main

import (
	"encoding/json"
	"fmt"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/portablegit"
)

// gerdr git: Git (and its bash) for a Windows computer without one. Works without Gerdr running.
func gitCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "git",
		Short: i18n.S("Windows 上给没装 Git 的电脑准备一份（带 bash）：status / install", "Git with its bash for a Windows computer without one: status / install"),
		Long: i18n.S("Agent 的命令在 Windows 上用 Git for Windows 带的 bash 跑，没有时退回 PowerShell，常常报错。\ninstall 下载便携版 Git（约 70 MB）放进 Gerdr 的数据目录，不用管理员权限，不改系统设置；已经有 bash 就什么都不做。",
			"On Windows agents' commands run in the bash that comes with Git for Windows; without it they fall back to PowerShell and often fail.\ninstall downloads portable Git (about 70 MB) into Gerdr's data directory: no administrator, no system settings changed; it does nothing when there is a bash already."),
	}
	cmd.AddCommand(&cobra.Command{
		Use: "status", Short: i18n.S("有没有 bash、在哪", "whether there is a bash, and where"), Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			return json.NewEncoder(os.Stdout).Encode(portablegit.Status())
		},
	}, &cobra.Command{
		Use: "install", Short: i18n.S("下载便携版 Git，装好马上能用，不用重启", "download portable Git; used at once, no restart"), Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			done := make(chan error, 1)
			go func() { done <- portablegit.Install(c.Context()) }()
			tick := time.NewTicker(5 * time.Second)
			defer tick.Stop()
			for {
				select {
				case err := <-done:
					if err != nil {
						return err
					}
					fmt.Println(portablegit.Status().Bash)
					return nil
				case <-tick.C:
					if s := portablegit.Status(); s.Stage != "" {
						fmt.Fprintf(os.Stderr, "%s %d/%d MB\n", s.Stage, s.Done>>20, s.Total>>20)
					}
				}
			}
		},
	})
	return cmd
}
