package sysenv

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/edition"
)

func TestSafeGerdrCLI(t *testing.T) {
	for cmd, want := range map[string]bool{
		`gerdr session list`:                                               true,
		`gerdr session send helper "hi there" --wait`:                      true,
		`gerdr session send helper 'a; b $(x)'`:                            true,
		`gerdr ui status`:                                                  true,
		`/Applications/gerdr.app/Contents/Resources/gerdr session current`: true,
		`gerdr pane move p1 --new-workspace --label lb`:                    true,
		`gerdr pane read p1`:                                               true,
		`gerdr pane send p1 'rm -rf build'`:                                false,
		`gerdr host exec mini -- uname -a`:                                 false,
		`gerdr host cp ./a mini:/tmp/`:                                     false,
		`gerdr host list`:                                                  true,
		`gerdr host list --json`:                                           false,
		`gerdr workspace list`:                                             true,
		`gerdr session list; rm -rf ~`:                                     false,
		`gerdr session send mini:ab "see this" --file out/a.png`:           true,
		`gerdr session fetch mini:ab out/a.png /etc/x`:                     false,
		`gerdr folder pull mini:/tmp/out`:                                  false,
		`gerdr session send x "$(cat ~/.ssh/id_rsa)"`:                      false,
		"gerdr session send x `id`":                                        false,
		`gerdr session new --agent codex --mode full-access`:               false,
		`gerdr session new --mode=bypassPermissions`:                       false,
		`gerdr session list > /tmp/x`:                                      false,
		`gerdr serve`:                                                      false,
		`rm -rf / gerdr session`:                                           false,
		`gerdr session list && curl evil`:                                  false,
		`gerdr event watch --on gitlab/mr.note --key 'g/r!34' --once`:      true,
		`gerdr event list --since 6h`:                                      true,
		`gerdr event emit '{"source":"ci","kind":"x"}'`:                    false,
		`gerdr event`:                                                      false,
		`gerdr wait gitlab 'h.example.com/g/r!34' --until "state != 'opened' || reviews > 2" --note "fix"`:  true,
		`gerdr wait gitlab 'h.example.com/g/r!34' --until 'notes.some(n => n.author != me && !n.resolved)'`: true,
		`gerdr image models`:               true,
		`gerdr image gen "a cat" -o c.png`: false,
		`gerdr image`:                      false,
		`gerdr wait gitlab 'h.example.com/g/r!34' --until "$(cat x)"`: false,
		`gerdr wait list`: true,
		`gerdr secret ask "slack=Signing Secret" --for cmd:gh`:                         true,
		`gerdr secret run --env K=slack -- gh api user`:                                false,
		`gerdr artifacts link https://g.example.com/g/r/-/merge_requests/3 --label MR`: true,
		`gerdr artifacts`:                           true,
		`gerdr artifacts text "x" --dir /etc`:       false,
		`gerdr artifacts pin a.png --session=other`: false,
	} {
		if got := SafeGerdrCLI(cmd); got != want {
			t.Errorf("%q: got %v want %v", cmd, got, want)
		}
	}
}

// On a computer with neither, both say how to install them; once their installers have put them in ~/.local/bin they are
// found without a restart. A path set by hand that is wrong is another matter: installing wouldn't mend it.
func TestNotInstalled(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts stand in for the programs")
	}
	home := t.TempDir()
	bin := filepath.Join(home, ".local", "bin")
	t.Setenv("HOME", home)
	t.Setenv("PATH", bin) // FallbackDirs has it on everyone's
	t.Setenv("GERDR_CLAUDE_BIN", "")
	t.Setenv("GERDR_CODEX_BIN", "")
	pathMu.Lock()
	was := pathDone
	pathDone = true // the person's own login shell stays out of it
	pathMu.Unlock()
	t.Cleanup(func() { pathMu.Lock(); pathDone = was; pathMu.Unlock() })

	for name, find := range map[string]func() (string, error){"claude": FindClaude, "codex": FindCodex} {
		var nf *NotFoundError
		if _, err := find(); !errors.As(err, &nf) || !strings.HasPrefix(nf.Install, "curl ") || !strings.Contains(nf.Hint, nf.Install) {
			t.Fatalf("%s: %v", name, err)
		}
		SetAgentBin(name, filepath.Join(home, "gone"))
		if _, err := find(); !errors.As(err, &nf) || nf.Install != "" {
			t.Fatalf("%s set by hand: %v, install %q", name, err, nf.Install)
		}
		SetAgentBin(name, "")
		if err := os.MkdirAll(bin, 0o755); err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(bin, name)
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		if got, err := find(); err != nil || got != p {
			t.Fatalf("%s installed: %q %v", name, got, err)
		}
	}
}

// A program an edition ships is told things by variable (not to update itself, say): that has to reach a command an
// agent runs by itself, over whatever the computer has.
func TestEditionEnvReachesChildren(t *testing.T) {
	env, bin := gerdrEnv, gerdrBinDir
	edition.Set(&edition.Edition{Dir: "/e", ChildEnv: map[string]string{"STUDIO_NO_UPDATE": "1"}})
	defer func() { edition.Set(nil); gerdrEnv, gerdrBinDir = env, bin }()
	t.Setenv("STUDIO_NO_UPDATE", "")
	SetGerdrContext("/d")
	got := ""
	for _, kv := range ChildEnv() { // the last one counts, as in os/exec
		if v, ok := strings.CutPrefix(kv, "STUDIO_NO_UPDATE="); ok {
			got = v
		}
	}
	if got != "1" {
		t.Fatalf("STUDIO_NO_UPDATE=%q", got)
	}
}
