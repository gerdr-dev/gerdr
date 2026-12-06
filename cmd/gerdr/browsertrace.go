package main

import (
	"fmt"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// gerdr browser trace start / stop: a performance trace of the page, like DevTools' Performance panel records
// (chromeext trace.go). The recording is kept by Gerdr between the two commands; stop writes the JSON and prints a
// summary an agent can read without opening it.
func browserTraceCmd(act func(string, chromeext.ActArgs) (*chromeext.ActResult, error), show func(*chromeext.ActResult) error) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "trace",
		Short: i18n.S("录性能 trace（和 DevTools 的 Performance 面板一样）：trace start → 做要测的操作 → trace stop", "Record a performance trace (what DevTools' Performance panel records): trace start → do what you want to measure → trace stop"),
		Long: i18n.S(`录页面的性能 trace，找卡顿、掉帧、强制同步布局、慢的 JavaScript。

  gerdr browser trace start --cpu 4     # 开始录；--cpu 4 把 CPU 降速 4 倍，大致相当于中端手机
  gerdr browser click e12               # 做要测的操作
  gerdr browser trace stop              # 停止，存 JSON（默认 ~/.gerdr/traces/），打印摘要

摘要有：录制时长；帧数和超过 16.7ms / 33ms 的帧；长任务（主线程上超过 50ms 的任务）；
脚本里同步触发的样式计算 / 布局（强制布局），按触发它的函数和位置汇总；按自身耗时排的 JS 函数。
细看就把 JSON 拖进 Chrome DevTools 的 Performance 面板，或者 https://ui.perfetto.dev。
一个页面同时只能录一个。只能在项目浏览器里录（--chrome 打开的用户自己的 Chrome 不行）。`,
			`Record a performance trace of the page: find jank, dropped frames, forced synchronous layout, slow JavaScript.

  gerdr browser trace start --cpu 4     # start; --cpu 4 slows the CPU down 4x, roughly a mid-tier phone
  gerdr browser click e12               # do what you want to measure
  gerdr browser trace stop              # stop, save the JSON (default ~/.gerdr/traces/), print a summary

The summary has: how long it recorded; frames, and how many took over 16.7 ms / 33 ms; long tasks (over 50 ms on the
main thread); style / layout that script forced synchronously, grouped by the function and place that forced it; JS
functions by self time. For the details, drop the JSON on Chrome DevTools' Performance panel, or https://ui.perfetto.dev.
One recording per page at a time. Only in the project's browser (not the user's own Chrome opened with --chrome).`),
	}

	var start chromeext.ActArgs
	startCmd := &cobra.Command{
		Use:   "start",
		Short: i18n.S("开始录（页面上已经在录就报错）", "Start recording (an error if the page already is)"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			res, err := act("trace_start", start)
			if err != nil {
				return err
			}
			return show(res)
		},
	}
	startCmd.Flags().Float64Var(&start.CPU, "cpu", 0, i18n.S("录制时把 CPU 降速这么多倍（4 ≈ 中端手机，6 ≈ 低端手机）；stop 时恢复", "slow the CPU down this many times while recording (4 ≈ a mid-tier phone, 6 ≈ a low-end one); undone at stop"))
	startCmd.Flags().BoolVar(&start.Reload, "reload", false, i18n.S("开始录后重新加载页面（测页面加载）", "reload the page once recording runs (to measure the page load)"))
	cmd.AddCommand(startCmd)

	var out string
	stopCmd := &cobra.Command{
		Use:   "stop",
		Short: i18n.S("停止录制，存 trace JSON（默认 ~/.gerdr/traces/），打印路径和摘要", "Stop recording, save the trace JSON (default ~/.gerdr/traces/), print its path and a summary"),
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			file, err := traceFile(out)
			if err != nil {
				return err
			}
			res, err := act("trace_stop", chromeext.ActArgs{File: file})
			if err != nil {
				return err
			}
			return show(res)
		},
	}
	stopCmd.Flags().StringVarP(&out, "output", "o", "", i18n.S("存到这个文件", "write it to this file"))
	cmd.AddCommand(stopCmd)
	return cmd
}

// traceFile: where trace stop writes, as an absolute path (Gerdr writes it, from its own working directory).
// Default under Gerdr's own dir, like screenshots: not the system temp dir, which macOS cleans within days.
func traceFile(out string) (string, error) {
	if out != "" {
		return filepath.Abs(out)
	}
	return filepath.Join(config.FromEnv().Dir, "traces", fmt.Sprintf("trace-%s.json", time.Now().Format("20060102-150405"))), nil
}
