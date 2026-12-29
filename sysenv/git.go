package sysenv

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// How Gerdr itself runs git (panels, add-on stores, the UI's own repository, worktrees, listing a repository's files).
// In one place because every caller needs the same three things, and each was missing somewhere:
//
//   - nobody is there to answer a prompt: a question for a password or a host key has to fail, not wait for ever;
//   - "git isn't installed" and git's own errors have to say what to do, to someone who may never have used git;
//   - on a Mac without Apple's developer tools /usr/bin/git exists, and running it only opens a system dialog.
//
// What the agents run in their shells is not this: that is the person's git, with their prompts and settings.

// Line endings: repositories Gerdr makes for itself (a panel, a store, the UI) are checked out as they were committed.
// Git for Windows sets core.autocrlf=true by default, and CRLF broke shell scripts in them and made hashes differ from
// the published ones. Written into the new repository (`clone -c`, `config`), not passed on every command: a copy
// cloned before this keeps its CRLF files, which would otherwise all turn up as changed. Never set in a repository of
// the person's.
const GitKeepEOL = "core.autocrlf=false"

// Git is `git args…` in dir ("" = this process's directory), unable to ask anything. extra: more environment.
// ctx may be nil.
func Git(ctx context.Context, dir string, args ...string) *exec.Cmd {
	if ctx == nil {
		ctx = context.Background()
	}
	if dir != "" {
		args = append([]string{"-C", dir}, args...)
	}
	cmd := exec.CommandContext(ctx, "git", args...)
	// An empty GIT_ASKPASS also switches core.askPass and SSH_ASKPASS off
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=", "SSH_ASKPASS=")
	return cmd
}

// GitNet is Git for a command that talks to a remote (clone, fetch, pull): ssh can't ask either, and what it prints is
// in English, for GitError to read.
func GitNet(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := Git(ctx, dir, args...)
	cmd.Env = append(cmd.Env, "LC_ALL=C")
	// Their own ssh (a jump host, another key) stays: the variable would override core.sshCommand
	if os.Getenv("GIT_SSH_COMMAND") == "" && os.Getenv("GIT_SSH") == "" && GitReady() {
		if out, _ := Git(ctx, dir, "config", "--get", "core.sshCommand").Output(); len(strings.TrimSpace(string(out))) == 0 {
			cmd.Env = append(cmd.Env, "GIT_SSH_COMMAND=ssh -o BatchMode=yes")
		}
	}
	return cmd
}

// GitQuiet: nor may the credential manager open its sign-in window. For what runs in the background: a private
// repository nobody is signed in to would pop one up every few hours.
func GitQuiet(cmd *exec.Cmd) *exec.Cmd {
	cmd.Env = append(cmd.Env, "GCM_INTERACTIVE=never")
	return cmd
}

var gitSeen atomic.Bool

// GitReady: git runs here. macOS has a /usr/bin/git without the developer tools too, and running it only opens a
// system dialog offering to install them, which nobody asked for, so whether they are there is asked first. Only a
// yes is remembered: git installed while Gerdr runs is found the next time.
func GitReady() bool {
	if gitSeen.Load() {
		return true
	}
	p, err := exec.LookPath("git")
	if err != nil {
		return false
	}
	if runtime.GOOS == "darwin" && p == "/usr/bin/git" && exec.Command("/usr/bin/xcode-select", "-p").Run() != nil {
		return false
	}
	gitSeen.Store(true)
	return true
}

// ErrNoGit: git isn't on this computer; its text says how to get it.
var ErrNoGit = errors.New("git isn't installed")

func noGit() error {
	how := i18n.S("用系统的包管理器装上 git 再试", "install git with your package manager and try again")
	switch runtime.GOOS {
	case "darwin":
		how = i18n.S("在终端里运行 xcode-select --install，装完再试", "run xcode-select --install in a terminal, then try again")
	case "windows":
		how = i18n.S("到 https://git-scm.com/download/win 下载安装，装完再试，不用重启", "get it from https://git-scm.com/download/win, then try again (no restart needed)")
	}
	return &toldError{fmt.Sprintf(i18n.S("这台电脑没有装 git：%s", "git isn't installed on this computer: %s"), how), ErrNoGit}
}

type toldError struct {
	text string
	err  error
}

func (e *toldError) Error() string { return e.text }
func (e *toldError) Unwrap() error { return e.err }

// RunGitNet runs a GitNet command and explains its failure; url is the repository, for the message. It returns what
// git printed.
func RunGitNet(cmd *exec.Cmd, url string) (string, error) {
	if !GitReady() {
		return "", noGit()
	}
	out, err := cmd.CombinedOutput()
	s := strings.TrimSpace(string(out))
	if err != nil {
		return s, GitError(url, s, err)
	}
	return s, nil
}

// GitError says in words why git couldn't reach a repository. out: what it printed. Git's own text goes along: it is
// what someone who knows git, or an agent, needs.
func GitError(url, out string, err error) error {
	if out == "" && err != nil {
		out = err.Error()
	}
	low := strings.ToLower(out)
	has := func(l ...string) bool {
		for _, s := range l {
			if strings.Contains(low, s) {
				return true
			}
		}
		return false
	}
	why := ""
	switch {
	case has("host key verification failed"):
		why = i18n.S("这台电脑还没连过这个服务器：在终端里用 ssh 连一次，确认它的指纹", "this computer has never connected to that server: connect once with ssh in a terminal to accept its key")
	case has("authentication failed", "could not read username", "could not read password", "permission denied (", "terminal prompts disabled", "error: 403", "error: 401"):
		why = i18n.S("没有权限读这个仓库。私有仓库要先在这台电脑的 git 里登录（在终端里 git clone 它一次，或配好 SSH key）", "no access to this repository. For a private one, sign in with git on this computer first (git clone it once in a terminal, or set up an SSH key)")
	case has("repository not found", "does not appear to be a git repository", "error: 404") || has("fatal: repository") && has("not found", "does not exist"):
		why = i18n.S("找不到这个仓库：看看地址对不对。没登录的私有仓库也会这样报", "no such repository: check the address. A private one you aren't signed in to says the same")
	case has("remote branch") && has("not found"):
		why = i18n.S("仓库里没有这个分支或标签", "the repository has no such branch or tag")
	case has("could not resolve host", "could not resolve hostname", "failed to connect", "connection timed out", "timed out", "connection refused", "couldn't connect", "operation too slow", "connection was reset", "connection reset"):
		why = i18n.S("连不上这个仓库所在的服务器：检查网络或代理", "can't reach the repository's server: check the network or proxy")
	case has("filename too long"):
		why = i18n.S("有文件的路径太长，Windows 放不下", "a file's path is too long for Windows")
	}
	if why == "" {
		return &toldError{fmt.Sprintf("git: %s: %s", url, out), err}
	}
	return &toldError{fmt.Sprintf("%s: %s\n%s", url, why, out), err}
}

// GitBash is Git for Windows' bash.exe: next to the git on PATH, else in the default install places; "" elsewhere or
// without one. A git with no bash (the one inside GitHub Desktop or Visual Studio) doesn't end the search.
func GitBash() string {
	if runtime.GOOS != "windows" {
		return ""
	}
	// the variable Claude Code reads for a bash somewhere else
	if b := os.Getenv("CLAUDE_CODE_GIT_BASH_PATH"); b != "" && isFile(b) {
		return b
	}
	if g, err := exec.LookPath("git"); err == nil {
		// <root>\cmd\git.exe or <root>\mingw64\bin\git.exe
		d := filepath.Dir(g)
		for range 3 {
			if b := filepath.Join(d, "bin", "bash.exe"); isFile(b) {
				return b
			}
			d = filepath.Dir(d)
		}
	}
	for _, root := range append(winGitRoots(os.Getenv), OwnGit()) {
		if b := filepath.Join(root, "bin", "bash.exe"); isFile(b) {
			return b
		}
	}
	return ""
}

// winGitRoots: where Git for Windows installs itself: for everyone, for one user, with scoop.
func winGitRoots(env func(string) string) []string {
	var out []string
	add := func(base string, parts ...string) {
		if v := env(base); v != "" {
			out = append(out, filepath.Join(append([]string{v}, parts...)...))
		}
	}
	add("ProgramFiles", "Git")
	add("ProgramW6432", "Git")
	add("ProgramFiles(x86)", "Git")
	add("LOCALAPPDATA", "Programs", "Git")
	add("USERPROFILE", "scoop", "apps", "git", "current")
	return out
}

// OwnGit is where Gerdr puts a portable Git for a computer without one (internal/portablegit), there or not. Last in
// every search: the person's own comes first.
func OwnGit() string {
	dir := os.Getenv("GERDR_DIR")
	if dir == "" {
		dir = edition.DataDir()
	}
	return filepath.Join(dir, "git")
}

func isFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}
