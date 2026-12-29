package sysenv

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// A list of Windows folders holds colons: splitting it at them glued the fallback folders onto its last entry, which
// then named nothing (whatever was installed there went missing).
func TestMergeListsWindows(t *testing.T) {
	split := func(s string) []string { return strings.Split(s, ";") }
	got := mergeLists(split(`C:\Windows\system32;C:\Program Files\nodejs\;`), split(`c:\program files\nodejs;C:\Users\me\.local\bin`), true, ";")
	if want := `C:\Windows\system32;C:\Program Files\nodejs\;C:\Users\me\.local\bin`; got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	if got := mergeLists([]string{"/a", "/A"}, []string{"/a", "/b"}, false, ":"); got != "/a:/A:/b" {
		t.Fatalf("case matters outside Windows: %s", got)
	}
}

func TestWinFallbackDirs(t *testing.T) {
	env := map[string]string{"APPDATA": "AD", "ProgramFiles": "PF", "LOCALAPPDATA": "LA", "USERPROFILE": "UP"}
	got := winFallbackDirs("H", func(k string) string { return env[k] })
	want := []string{
		filepath.Join("H", ".local", "bin"), filepath.Join("AD", "npm"), filepath.Join("PF", "Git", "cmd"),
		filepath.Join("LA", "Programs", "Git", "cmd"), filepath.Join("UP", "scoop", "apps", "git", "current", "cmd"),
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %v\nwant %v", got, want)
	}
}

func TestGitError(t *testing.T) {
	base := errors.New("exit status 128")
	for out, want := range map[string]string{
		"fatal: could not read Username for 'https://github.com': terminal prompts disabled":            "没有权限",
		"git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.": "没有权限",
		"remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found":          "找不到这个仓库",
		"fatal: unable to access 'https://x/': Could not resolve host: x":                               "连不上",
		"fatal: unable to access 'https://x/': The requested URL returned error: 403":                   "没有权限",
		"Host key verification failed.\nfatal: Could not read from remote repository.":                  "指纹",
		"fatal: Remote branch v9 not found in upstream origin":                                          "分支或标签",
		"error: could not apply 1a2b3c... change\nCONFLICT (content): Merge conflict in ui/ui.json":     "git: u:",
		"error: unable to create file a: Permission denied\nfatal: unable to checkout working tree":     "git: u:",
	} {
		err := GitError("u", out, base)
		if !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), out) || !errors.Is(err, base) {
			t.Errorf("%q\n→ %v, want %q in it", out, err, want)
		}
	}
}

// Asked for a password, git fails at once instead of waiting for one, even with an askpass program configured.
func TestGitNeverAsks(t *testing.T) {
	if !GitReady() || runtime.GOOS == "windows" {
		t.Skip("needs git and sh")
	}
	dir := t.TempDir()
	asked := filepath.Join(dir, "asked")
	ask := filepath.Join(dir, "ask")
	if err := os.WriteFile(ask, []byte("#!/bin/sh\ntouch '"+asked+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"GIT_ASKPASS", "SSH_ASKPASS"} {
		t.Setenv(k, ask)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1") // the Keychain helper of Apple's git
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := Git(ctx, dir, "-c", "core.askPass="+ask, "credential", "fill")
	cmd.Stdin = strings.NewReader("protocol=https\nhost=example.invalid\n\n")
	if out, err := cmd.CombinedOutput(); err == nil {
		t.Fatalf("it got a password: %s", out)
	}
	if _, err := os.Stat(asked); err == nil {
		t.Fatal("it ran the askpass program")
	}
}
