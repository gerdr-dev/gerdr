package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/sysenv"
)

type agyUsageTarget struct {
	bin string
	env []string
}

// runAgyUsage invokes `agy usage --json` (replaceable in tests).
var runAgyUsage = execAgyUsage

// agyUsageTarget returns the installed agy binary and any configured agent env if Antigravity is available.
// Prefers a non-hidden user agent running `agy` (including an edited `agy` preset or an external ACP role like
// `command: ["agy", "acp"]`), otherwise falls back to `agy` on PATH unless the `agy` preset was explicitly hidden.
func (h *Hub) agyUsageTarget() (agyUsageTarget, bool) {
	hiddenPreset := false
	for _, a := range h.extra() {
		if a.ID == "agy" && a.Base == "" {
			if a.Hidden {
				hiddenPreset = true
				continue
			}
			prog := "agy"
			if len(a.Command) > 0 && a.Command[0] != "" {
				prog = a.Command[0]
			}
			if bin, err := findPresetBin(prog); err == nil {
				return agyUsageTarget{bin: bin, env: a.envList()}, true
			}
			return agyUsageTarget{}, false
		}
	}
	for _, a := range h.extra() {
		if a.Hidden || !runsAgy(a) {
			continue
		}
		if bin, err := findPresetBin(a.Command[0]); err == nil {
			return agyUsageTarget{bin: bin, env: a.envList()}, true
		}
	}
	if hiddenPreset {
		return agyUsageTarget{}, false
	}
	if bin, err := findPresetBin("agy"); err == nil {
		return agyUsageTarget{bin: bin}, true
	}
	return agyUsageTarget{}, false
}

func runsAgy(d AgentDef) bool {
	if d.Base != "" || len(d.Command) == 0 {
		return false
	}
	name := strings.ToLower(filepath.Base(d.Command[0]))
	return name == "agy" || name == "agy.exe"
}

// agyUsage reads Antigravity account quota via `agy usage --json`. `agy acp` does not expose a quota RPC, while
// `agy usage --json` returns the structured remaining fractions and reset times per model group.
func (h *Hub) agyUsage(ctx context.Context) (acpx.UsageResponse, error) {
	target, ok := h.agyUsageTarget()
	if !ok {
		return acpx.UsageResponse{}, errors.New("agy not found")
	}
	raw, err := runAgyUsage(ctx, target.bin, target.env)
	if err != nil {
		return acpx.UsageResponse{}, err
	}
	return parseAgyUsage(raw)
}

func execAgyUsage(ctx context.Context, bin string, env []string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, bin, "usage", "--json")
	cmd.Dir = os.TempDir()
	cmd.Env = sysenv.ChildEnv(env...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, errors.New(i18n.S("Antigravity 查额度超时：检查网络或代理设置", "Antigravity timed out reading the quota (check the network / proxy)"))
		}
		if msg := agyErrorMessage(stdout.Bytes(), stderr.Bytes()); msg != "" {
			return nil, errors.New(msg)
		}
		return nil, fmt.Errorf("agy usage: %w", err)
	}
	return stdout.Bytes(), nil
}

type agyUsageOutput struct {
	Status   string `json:"status"`
	Response string `json:"response"`
	Error    string `json:"error"`
	Command  *struct {
		Name string `json:"name"`
		Data *struct {
			Groups []agyUsageGroup `json:"groups"`
		} `json:"data"`
	} `json:"command"`
}

type agyUsageGroup struct {
	Name    string           `json:"name"`
	Buckets []agyUsageBucket `json:"buckets"`
}

type agyUsageBucket struct {
	ID                string  `json:"id"`
	Name              string  `json:"name"`
	Window            string  `json:"window"`
	RemainingFraction float64 `json:"remaining_fraction"`
	ResetTime         string  `json:"reset_time"`
}

func parseAgyUsage(raw []byte) (acpx.UsageResponse, error) {
	payload := extractJSONObject(raw)
	var u agyUsageOutput
	if err := json.Unmarshal(payload, &u); err != nil {
		return acpx.UsageResponse{}, fmt.Errorf("parse agy usage: %w", err)
	}
	if u.Status != "" && !strings.EqualFold(u.Status, "SUCCESS") {
		msg := strings.TrimSpace(u.Error)
		if msg == "" {
			msg = strings.TrimSpace(u.Response)
		}
		if msg == "" {
			msg = u.Status
		}
		return acpx.UsageResponse{}, errors.New(msg)
	}
	out := acpx.UsageResponse{Limits: []acpx.UsageLimit{}}
	if u.Command == nil || u.Command.Data == nil || len(u.Command.Data.Groups) == 0 {
		return out, nil
	}

	groups := u.Command.Data.Groups
	primaryIdx := 0
	for i, g := range groups {
		if isPrimaryAgyGroup(g) {
			primaryIdx = i
			break
		}
	}
	order := make([]int, 0, len(groups))
	order = append(order, primaryIdx)
	for i := range groups {
		if i != primaryIdx {
			order = append(order, i)
		}
	}

	for _, idx := range order {
		g := groups[idx]
		primary := idx == primaryIdx
		groupLabel := shortAgyGroup(g.Name)
		limits := make([]acpx.UsageLimit, 0, len(g.Buckets))
		for _, b := range g.Buckets {
			winLabel, winMins := agyWindow(b.Window, b.Name)
			label := winLabel
			if !primary && groupLabel != "" {
				label = winLabel + " · " + groupLabel
			}
			used := math.Round(clamp((1-b.RemainingFraction)*100, 0, 100)*10) / 10
			kind := b.ID
			if kind == "" {
				kind = b.Window
			}
			limits = append(limits, acpx.UsageLimit{
				Kind:       kind,
				Label:      label,
				Percent:    used,
				ResetsAt:   parseResetMs(b.ResetTime),
				WindowMins: winMins,
			})
		}
		// Put shorter windows first (5h before weekly), matching Claude Code and Codex.
		sort.SliceStable(limits, func(i, j int) bool {
			return windowSortKey(limits[i].WindowMins) < windowSortKey(limits[j].WindowMins)
		})
		out.Limits = append(out.Limits, limits...)
	}
	return out, nil
}

func isPrimaryAgyGroup(g agyUsageGroup) bool {
	if strings.Contains(strings.ToLower(g.Name), "gemini") {
		return true
	}
	for _, b := range g.Buckets {
		if strings.HasPrefix(strings.ToLower(b.ID), "gemini") {
			return true
		}
	}
	return false
}

func shortAgyGroup(name string) string {
	n := strings.TrimSpace(name)
	switch strings.ToLower(n) {
	case "claude and gpt models":
		return "Claude/GPT"
	case "gemini models":
		return "Gemini"
	}
	if len(n) > len(" models") && strings.EqualFold(n[len(n)-len(" models"):], " models") {
		return strings.TrimSpace(n[:len(n)-len(" models")])
	}
	return n
}

func agyWindow(window, fallback string) (string, int) {
	w := strings.ToLower(strings.TrimSpace(window))
	switch w {
	case "5h":
		return i18n.S("5 小时", "5 hours"), 5 * 60
	case "weekly", "7d", "week":
		return i18n.S("本周", "This week"), 7 * 24 * 60
	case "daily", "24h", "1d":
		return i18n.S("24 小时", "24 hours"), 24 * 60
	case "monthly", "month":
		return i18n.S("本月", "This month"), 30 * 24 * 60
	}
	if strings.HasSuffix(w, "h") {
		if n, err := strconv.Atoi(strings.TrimSuffix(w, "h")); err == nil && n > 0 {
			if i18n.IsZH() {
				return fmt.Sprintf("%d 小时", n), n * 60
			}
			if n == 1 {
				return "1 hour", 60
			}
			return fmt.Sprintf("%d hours", n), n * 60
		}
	}
	if strings.HasSuffix(w, "d") {
		if n, err := strconv.Atoi(strings.TrimSuffix(w, "d")); err == nil && n > 0 {
			if i18n.IsZH() {
				return fmt.Sprintf("%d 天", n), n * 24 * 60
			}
			if n == 1 {
				return "1 day", 24 * 60
			}
			return fmt.Sprintf("%d days", n), n * 24 * 60
		}
	}
	if fallback != "" {
		return fallback, 0
	}
	if window != "" {
		return window, 0
	}
	return i18n.S("额度", "Quota"), 0
}

func windowSortKey(mins int) int {
	if mins <= 0 {
		return math.MaxInt
	}
	return mins
}

func parseResetMs(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil || t.Unix() <= 0 {
		return 0
	}
	return t.UnixMilli()
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// extractJSONObject tolerates log lines emitted before the JSON line on stdout.
func extractJSONObject(raw []byte) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '{' {
		return trimmed
	}
	lines := bytes.Split(trimmed, []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) > 0 && line[0] == '{' && line[len(line)-1] == '}' {
			return line
		}
	}
	return trimmed
}

func agyErrorMessage(stdout, stderr []byte) string {
	var u agyUsageOutput
	if json.Unmarshal(extractJSONObject(stdout), &u) == nil {
		if msg := strings.TrimSpace(u.Error); msg != "" {
			return msg
		}
		if u.Status != "" && !strings.EqualFold(u.Status, "SUCCESS") {
			if msg := strings.TrimSpace(u.Response); msg != "" {
				return msg
			}
		}
	}
	for _, buf := range [][]byte{stderr, stdout} {
		lines := strings.Split(strings.TrimSpace(string(buf)), "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			line := strings.TrimSpace(lines[i])
			if line == "" || strings.HasPrefix(line, "|") || strings.HasPrefix(line, "-- ") || strings.HasPrefix(line, "Error types:") {
				continue
			}
			return line
		}
	}
	return ""
}
