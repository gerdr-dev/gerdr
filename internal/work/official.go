package work

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Official panels move with Gerdr's releases. The Superagent panel lives in its own repository but runs on Gerdr's
// panel API (ctx, cards, events, the add-ons it talks through), so a new Gerdr with an old Superagent (or the other
// way round) breaks in ways nobody can tell from the outside: on 2026-12-02 send_message needed the slack-me add-on of
// the same day. Other panels only get a reminder (server/panelupdates.go: the person didn't want updates applied under
// them); an official one updates with Gerdr instead, as Code does (the person, 2026-12-02: "随主体的版本发布更新").
//
// How: the first start of a new Gerdr version pulls every installed panel cloned from one of these repositories, as
// `gerdr panel update` does (the person's own changes rebased on top, a conflict undone and left reminding). From
// GitHub's main as it is then, not a commit written into the binary at release (tried first and dropped the same day:
// "不用把它写到二进制里面去，就直接从 Github 拉下来"). A panel installed from another address (a fork, a local clone
// someone develops in) isn't one, and neither moves.
//
// Never ahead of Gerdr: a panel's ui/ui.json may say the oldest Gerdr it runs on ("minGerdr": "0.2.73"). When the
// panel's latest needs a newer Gerdr than this one, it stays as it is until Gerdr catches up (the person: "如果它本体的
// 版本低，那就不要覆盖"); and an older Gerdr than the last one that updated them (a downgrade) moves nothing.
var officialRepos = []string{
	"https://github.com/gerdr-dev/gerdr-panel-superagent",
}

// officialStamp: the Gerdr version whose start last brought the official panels up to date.
const officialStamp = "official-panels.version"

// SyncResult: what SyncOfficial did with one panel.
type SyncResult struct {
	Key string `json:"key"`
	// Commits: how many came in (0: it was up to date)
	Commits int `json:"commits"`
	// Needs: not updated, as its latest wants this Gerdr version or newer
	Needs string `json:"needs,omitempty"`
	Err   string `json:"error,omitempty"`
}

// SyncOfficial updates every installed official panel once per Gerdr version (version: the running one; a build
// without one, go run's "0.1.0-dev", never does). A panel that couldn't be reached (offline, a conflict) is tried
// again at the next start.
func (r *Runner) SyncOfficial(ctx context.Context, version string) []SyncResult {
	if version == "" || strings.HasSuffix(version, "-dev") {
		return nil
	}
	r.adoptArchives(ctx)
	stamp := filepath.Join(r.Root, officialStamp)
	if b, _ := os.ReadFile(stamp); strings.TrimSpace(string(b)) != "" && compareVersions(version, strings.TrimSpace(string(b))) <= 0 {
		return nil // this version did it already, or Gerdr went back to an older one
	}
	var out []SyncResult
	failed := false
	for _, key := range r.Projects() {
		src, err := r.Source(key)
		if err != nil || !src.Git || !(isOfficial(src.Web) || isOfficial(strings.TrimSuffix(src.Remote, ".git"))) {
			continue
		}
		res := SyncResult{Key: key}
		// Counted against what the panel had: Update measures from the upstream as it finds it, which a fetch (this
		// one, or one that found a newer Gerdr needed) has already moved
		dir, _ := r.Dir(key)
		before, _ := git(dir, "rev-parse", "HEAD")
		if err := r.FetchUpdates(ctx, key); err != nil {
			res.Err, failed = err.Error(), true
		} else if need := r.upstreamMinGerdr(key); need != "" && compareVersions(version, need) < 0 {
			// Held, not failed: the next Gerdr version tries again, as it would anyway
			res.Needs = need
		} else if _, _, err := r.Update(ctx, key); err != nil {
			res.Err, failed = err.Error(), true
		} else if before != "" {
			if c, err := git(dir, "rev-list", "--count", before+"..@{u}"); err == nil {
				res.Commits, _ = strconv.Atoi(c)
			}
		}
		out = append(out, res)
	}
	if !failed {
		_ = os.WriteFile(stamp, []byte(version+"\n"), 0o644)
	}
	return out
}

func isOfficial(web string) bool {
	for _, o := range officialRepos {
		if web != "" && strings.EqualFold(o, strings.TrimSuffix(web, "/")) {
			return true
		}
	}
	return false
}

// upstreamMinGerdr: the oldest Gerdr the panel's fetched upstream says it runs on (ui/ui.json minGerdr), "" = any.
func (r *Runner) upstreamMinGerdr(key string) string {
	dir, err := r.Dir(key)
	if err != nil {
		return ""
	}
	b, err := git(dir, "show", "@{u}:ui/ui.json")
	if err != nil {
		return ""
	}
	var c struct {
		MinGerdr string `json:"minGerdr"`
	}
	_ = json.Unmarshal([]byte(b), &c)
	return strings.TrimSpace(c.MinGerdr)
}

// compareVersions compares dotted versions as addons.CompareVersions does ("0.2.10" > "0.2.9", a leading v dropped);
// git describe's "v0.2.72-5-gabc" counts as 0.2.72.5, after the release it builds on.
func compareVersions(x, y string) int {
	parts := func(v string) []int {
		var out []int
		for _, p := range strings.FieldsFunc(strings.TrimPrefix(v, "v"), func(r rune) bool { return r == '.' || r == '-' || r == '+' }) {
			n, _ := strconv.Atoi(p)
			out = append(out, n)
		}
		return out
	}
	a, b := parts(x), parts(y)
	for i := 0; i < max(len(a), len(b)); i++ {
		var p, q int
		if i < len(a) {
			p = a[i]
		}
		if i < len(b) {
			q = b[i]
		}
		if p != q {
			return p - q
		}
	}
	return 0
}
