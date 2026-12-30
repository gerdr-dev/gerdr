// Package sysenv 管「子进程在什么环境里跑」：PATH 从哪来、claude / codex 在哪、
// 哪些环境变量不能往下传。
package sysenv

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

var (
	pathMu   sync.Mutex
	pathDone bool          // got the login shell's PATH; never ask again
	pathLast time.Time     // last attempt, to space out retries after a failure
	pathBase string        // PATH this process started with, before any merge
	pathErr  error         // last attempt's error, nil once it worked (for the diagnosis page)
	pathWait time.Duration // delay of the pending background retry; 0 when none is scheduled
)

// AdoptLoginPath merges the login shell's PATH into this process's.
//
// A mac App started from Finder / Dock, or the launchd service, gets only /usr/bin:/bin:/usr/sbin:/sbin:
// claude lives in ~/.local/bin, codex / node in nvm / volta / version-fox dirs, and none of them are found
// ("installed but says it isn't", or a stale copy in /usr/local/bin wins over the one the user actually uses).
// So ask a login shell once (-l reads the profile, -i the rc; most people set PATH in .zshrc).
// A process started from a terminal already has the full PATH; merging again is harmless.
//
// Asking can fail: a busy machine right after the service restarts can blow the timeout. A failure used to
// stick for the life of the process (sync.Once) and leave every agent with the bare PATH, so now the
// common fallback dirs are still added, and the next call retries after pathRetry.
func AdoptLoginPath() error {
	pathMu.Lock()
	defer pathMu.Unlock()
	if pathDone || !pathLast.IsZero() && time.Since(pathLast) < pathRetry {
		return nil
	}
	return adoptLocked()
}

// ReloadLoginPath asks the login shell again even if it already worked, e.g. after the user edited .zshrc
// or installed something into a new dir. Only processes started afterwards see the new PATH.
func ReloadLoginPath() error {
	pathMu.Lock()
	defer pathMu.Unlock()
	return adoptLocked()
}

// PathStatus: how the last attempt to read the login shell's PATH went.
type PathStatus struct {
	OK    bool      `json:"ok"`
	Error string    `json:"error,omitempty"`
	At    time.Time `json:"at"`
	Base  string    `json:"base"` // what this process started with
}

func LoginPathStatus() PathStatus {
	pathMu.Lock()
	defer pathMu.Unlock()
	st := PathStatus{OK: pathDone && pathErr == nil, At: pathLast, Base: pathBase}
	if pathErr != nil {
		st.Error = pathErr.Error()
	}
	return st
}

func adoptLocked() error {
	if pathLast.IsZero() {
		pathBase = os.Getenv("PATH")
	}
	pathLast = time.Now()
	login, err := LoginShellPath()
	pathErr = err
	if err == nil {
		pathDone = true
	} else {
		scheduleRetryLocked()
	}
	applyLocked(login)
	return err
}

// applyLocked merges login (the login shell's PATH, "" when it couldn't be read) and the fallback dirs into PATH.
func applyLocked(login string) {
	// The login shell's order wins over the bare system PATH launchd hands us: it is what decides that
	// ~/.version-fox/shims beats an old /usr/local/bin/codex. A real inherited PATH (started from a
	// terminal, maybe inside a venv) keeps going first.
	merged := mergePath(pathBase, login)
	if isBarePath(pathBase) {
		merged = mergePath(login, pathBase)
	}
	os.Setenv("PATH", mergePath(merged, strings.Join(FallbackDirs(), string(os.PathListSeparator))))
}

// FallbackDirs: where claude / codex / brew usually live, added even when the login shell can't be read.
// On Windows also npm's and Git's folders, there or not: an installer's change to PATH reaches only programs started
// after it, so without them git or codex installed while Gerdr runs stayed missing until a restart.
func FallbackDirs() []string {
	home, _ := os.UserHomeDir()
	dirs := []string{filepath.Join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"}
	if runtime.GOOS == "windows" {
		dirs = append(winFallbackDirs(home, os.Getenv), filepath.Join(OwnGit(), "cmd"))
	}
	// Programs an edition ships (a command its add-on needs): last, the person's own copy wins
	if e := edition.Current(); e != nil {
		dirs = append(dirs, filepath.Join(e.Dir, "bin"))
	}
	return dirs
}

func winFallbackDirs(home string, env func(string) string) []string {
	dirs := []string{filepath.Join(home, ".local", "bin")}
	if d := env("APPDATA"); d != "" {
		dirs = append(dirs, filepath.Join(d, "npm"))
	}
	for _, root := range winGitRoots(env) {
		dirs = append(dirs, filepath.Join(root, "cmd"))
	}
	return dirs
}

const pathRetry = 30 * time.Second

// scheduleRetryLocked retries a failed read in the background. Waiting for the next caller isn't enough: the read
// right after login (machine still busy) times out, and nothing may call again for a long while — the diagnosis
// page keeps showing the failure and anything that already read PATH keeps the bare one. Backs off 30s → 10min so a
// shell that can never be read doesn't spawn one every 30s forever.
func scheduleRetryLocked() {
	if pathWait != 0 {
		return
	}
	pathWait = pathRetry
	var retry func()
	retry = func() {
		pathMu.Lock()
		defer pathMu.Unlock()
		if pathDone {
			pathWait = 0
			return
		}
		if time.Since(pathLast) >= pathRetry {
			pathLast = time.Now()
			login, err := LoginShellPath()
			pathErr = err
			if err == nil {
				pathDone = true
				pathWait = 0
				applyLocked(login)
				return
			}
		}
		pathWait = min(pathWait*2, 10*time.Minute)
		time.AfterFunc(pathWait, retry)
	}
	time.AfterFunc(pathWait, retry)
}

// LoginShellPath runs the user's login shell (-l -i, so .zprofile and .zshrc both apply) and returns its PATH.
// Windows has no such thing: a program started from the desktop has the full PATH already, so that is the answer
// ($SHELL there, set by Git Bash, isn't a path Windows can run).
func LoginShellPath() (string, error) {
	if runtime.GOOS == "windows" {
		return os.Getenv("PATH"), nil
	}
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// Wrapped in markers so welcome banners / errors printed by the rc don't get mixed in.
	cmd := exec.CommandContext(ctx, shell, "-l", "-i", "-c", `printf '\n__GERDR_PATH__%s__GERDR_PATH__\n' "$PATH"`)
	cmd.Stdin = nil
	// Something the rc starts in the background can hold stdout open after the shell exits.
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	s := string(out)
	i := strings.Index(s, "__GERDR_PATH__")
	if i < 0 {
		if err == nil {
			err = errors.New("no PATH in output")
		}
		return "", fmt.Errorf("login shell %s: %w", shell, err)
	}
	s = s[i+len("__GERDR_PATH__"):]
	j := strings.Index(s, "__GERDR_PATH__")
	if j < 0 {
		return "", fmt.Errorf("login shell %s: truncated output", shell)
	}
	// An rc that exits non-zero after PATH is set up still gave us what we need.
	return s[:j], nil
}

// isBarePath: only the system dirs, i.e. what launchd gives an App / service.
func isBarePath(p string) bool {
	for _, d := range filepath.SplitList(p) {
		switch d {
		case "", "/usr/bin", "/bin", "/usr/sbin", "/sbin":
		default:
			return false
		}
	}
	return true
}

func mergePath(a, b string) string {
	return mergeLists(filepath.SplitList(a), filepath.SplitList(b), runtime.GOOS == "windows", string(os.PathListSeparator))
}

// mergeLists: fold = the same folder in another case, or with a slash at its end, is one (Windows).
func mergeLists(a, b []string, fold bool, sep string) string {
	seen := map[string]bool{}
	var out []string
	for _, p := range append(append([]string{}, a...), b...) {
		k := p
		if fold {
			k = strings.ToLower(strings.TrimRight(p, `\/`))
		}
		if p == "" || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, p)
	}
	return strings.Join(out, sep)
}

// ChildEnv 是给 agent 子进程的环境：本进程的环境去掉会让它们认错身份的那几个。
//
//   - CLAUDECODE / CLAUDE_CODE_ENTRYPOINT / CLAUDE_CODE_SSE_PORT 和 claudeChildMarkers 那几个：gerdr 常常是在一个
//     claude 会话里被起的（终端 pane 里敲 gerdr），这些是那个 claude 给**它自己的**子进程打的身份标记。
//     子 claude 带着 CLAUDE_CODE_CHILD_SESSION 会把自己当成别人的子会话：**不写会话记录**（底部一行
//     「Transcript saving is off」，stream-json 模式下没人看得见），resume / 回退 / 追上全部静默失效；
//     带着 CLAUDE_CODE_SESSION_ID，它跑的 `gerdr session current` 会认成外面那个会话；CLAUDE_EFFORT 会把外面
//     那个的思考强度带进来；MESSAGING_TOKEN 是外面那个的凭据。用户自己配的 CLAUDE_*（CLAUDE_CONFIG_DIR、
//     CLAUDE_CODE_USE_BEDROCK……）照常传 —— 所以按名字点，不按前缀砍。
//   - HERDR_*：在 herdr 的 pane 里起 gerdr 时会继承到。带着它的子 claude 会通过 herdr 的
//     hook 把**自己的**会话报成那个 pane 的会话（herdr-web 踩过：chat 里出现别人的对话）；
//   - GERDR_*：本服务的登录令牌、远程访问的 DNS 凭据（GERDR_CLOUDFLARE_DNS_API_TOKEN 这种），agent 跑的命令不该看得见。
//   - the variables native providers take their API keys from (apiKeyEnv, SetSecretEnv): only gerdr itself
//     calls those APIs, so agents and terminals have no use for them, and an `env` in a transcript would leak them.
var claudeChildMarkers = map[string]bool{
	"CLAUDE_CODE_CHILD_SESSION": true, "CLAUDE_CODE_SESSION_ID": true, "CLAUDE_CODE_SESSION_ATTENDED": true,
	"CLAUDE_CODE_MESSAGING_SOCKET": true, "CLAUDE_CODE_MESSAGING_TOKEN": true, "CLAUDE_CODE_EXECPATH": true,
	"CLAUDE_PID": true, "CLAUDE_EFFORT": true,
}

func ChildEnv(extra ...string) []string {
	var env []string
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		switch {
		case k == "CLAUDECODE", k == "CLAUDE_CODE_ENTRYPOINT", k == "CLAUDE_CODE_SSE_PORT", claudeChildMarkers[k],
			strings.HasPrefix(k, "HERDR_"), strings.HasPrefix(k, "GERDR_"), secretEnv(k):
			continue
		// Windows calls it Path
		case (k == "PATH" || runtime.GOOS == "windows" && strings.EqualFold(k, "PATH")) && gerdrBinDir != "":
			// agent 跑的命令里能直接敲 gerdr（多个会话之间互相调用，内置的 gerdr skill 靠它）
			kv = k + "=" + strings.Join(append([]string{gerdrBinDir}, append(commandPath(), v)...), string(os.PathListSeparator))
		}
		env = append(env, kv)
	}
	env = append(env, gerdrEnv...)
	// Claude Code on Windows won't start without a bash; it only looks beside the git on PATH, which can be one that has
	// none, or in an install made after Gerdr started
	if b := GitBash(); b != "" && os.Getenv("CLAUDE_CODE_GIT_BASH_PATH") == "" {
		env = append(env, "CLAUDE_CODE_GIT_BASH_PATH="+b)
	}
	return append(env, extra...)
}

var (
	commandMu   sync.Mutex
	commandDirs = map[string]string{}
)

// SetCommandDir puts dir ahead of the person's PATH for everything started from here on, "" takes it back out. key:
// the command it is for. An edition's add-on works with one version of its command, while an agent that types the
// command's name gets whichever copy the person installed for themselves (addons.pinCommand).
func SetCommandDir(key, dir string) {
	commandMu.Lock()
	defer commandMu.Unlock()
	if dir == "" {
		delete(commandDirs, key)
	} else {
		commandDirs[key] = dir
	}
}

func commandPath() []string {
	commandMu.Lock()
	defer commandMu.Unlock()
	dirs := slices.Sorted(maps.Values(commandDirs))
	return slices.Compact(dirs)
}

var (
	secretMu   sync.Mutex
	secretEnvs = map[string]bool{}
)

// SetSecretEnv names the environment variables that hold secrets (config.json's llm.providers[].apiKeyEnv);
// ChildEnv leaves them out. Replaces the previous list.
func SetSecretEnv(names []string) {
	m := map[string]bool{}
	for _, n := range names {
		m[n] = true
	}
	secretMu.Lock()
	secretEnvs = m
	secretMu.Unlock()
}

func secretEnv(k string) bool {
	secretMu.Lock()
	defer secretMu.Unlock()
	return secretEnvs[k]
}

var (
	gerdrEnv    []string
	gerdrBinDir string
)

// SetGerdrContext：这个 gerdr 服务的数据目录。之后起的 agent 都带上 GERDR_ENV=1 和 GERDR_DIR，
// 它们跑的 `gerdr session …` 靠这两个找到这个服务（端口在 <dir>/server.json、令牌在 <dir>/token）。
// GERDR_* 其余的（令牌、端口……）一律不往下传。
func SetGerdrContext(dir string) {
	gerdrEnv = []string{"GERDR_ENV=1", "GERDR_DIR=" + dir}
	if e := edition.Current(); e != nil {
		gerdrEnv = append(gerdrEnv, edition.Env+"="+e.Dir)
		for k, v := range e.ChildEnv {
			gerdrEnv = append(gerdrEnv, k+"="+v)
		}
	}
	if exe, err := os.Executable(); err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		gerdrBinDir = filepath.Dir(exe)
	}
}

var (
	binMu       sync.Mutex
	binOverride = map[string]string{}
)

// SetAgentBin pins which install of a built-in agent ("claude" / "codex") is used: config.json's agentBins,
// set from Settings → Labs → Diagnosis when PATH picks a stale or blocked copy. "" clears it.
// GERDR_CLAUDE_BIN / GERDR_CODEX_BIN still win (they're set by whoever started gerdr, on purpose).
func SetAgentBin(agent, path string) {
	binMu.Lock()
	defer binMu.Unlock()
	if path == "" {
		delete(binOverride, agent)
	} else {
		binOverride[agent] = path
	}
}

func agentBin(agent string) string {
	binMu.Lock()
	defer binMu.Unlock()
	return binOverride[agent]
}

// FindClaude 找 claude 可执行文件。GERDR_CLAUDE_BIN 优先，然后是设置里指定的那一份。
func FindClaude() (string, error) {
	if p := os.Getenv("GERDR_CLAUDE_BIN"); p != "" {
		return p, nil
	}
	if p := agentBin("claude"); p != "" {
		return FindBin(p)
	}
	AdoptLoginPath()
	if p, err := exec.LookPath("claude"); err == nil {
		return p, nil
	}
	home, _ := os.UserHomeDir()
	for _, p := range []string{filepath.Join(home, ".local/bin/claude"), filepath.Join(home, ".claude/local/claude")} {
		if p, err := exec.LookPath(p); err == nil { // claude.exe on Windows
			return p, nil
		}
	}
	return "", notInstalled("claude", "Claude Code", "GERDR_CLAUDE_BIN")
}

// Its maker's installer for each built-in agent: on macOS / Linux, on Windows. They need nothing installed before them
// (npm, brew). Windows' name PowerShell, as the shell there may be Git Bash (native.Shell).
var installers = map[string][2]string{
	"claude": {"curl -fsSL https://claude.ai/install.sh | bash", `powershell -ExecutionPolicy ByPass -c "irm https://claude.ai/install.ps1 | iex"`},
	"codex":  {"curl -fsSL https://chatgpt.com/codex/install.sh | sh", `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"`},
}

// notInstalled: built-in agent `name` was found nowhere. env: the variable that says where it is.
func notInstalled(name, title, env string) error {
	cmd := installers[name][0]
	if runtime.GOOS == "windows" {
		cmd = installers[name][1]
	}
	return &NotFoundError{Name: name, Install: cmd, Hint: fmt.Sprintf(i18n.S("安装 %s：%s，或设 %s", "Install %s: %s, or set %s"), title, cmd, env)}
}

// FindBin 找设置里配的可执行文件：绝对路径（~/ 展开）直接用，光秃秃的名字按登录 shell 的 PATH 找。
func FindBin(name string) (string, error) {
	if strings.HasPrefix(name, "~/") {
		home, _ := os.UserHomeDir()
		name = filepath.Join(home, name[2:])
	}
	if strings.ContainsRune(name, '/') || filepath.Base(name) != name {
		if p := ExecAt(name); p != "" {
			return p, nil
		}
		return "", &NotFoundError{Name: name, Hint: i18n.S("这个路径不存在或不能执行", "the path doesn't exist or isn't executable")}
	}
	AdoptLoginPath()
	p, err := exec.LookPath(name)
	if err != nil {
		return "", &NotFoundError{Name: name, Hint: i18n.S("PATH 里找不到它", "not found on PATH")}
	}
	return p, nil
}

// FindCodex 找 codex。npm 装的 `codex` 是一个 node 写的壳，真正的程序是包里那个 Rust
// 二进制 —— 直接起它，省掉一个常驻的 node 进程（几十 MB），也不依赖 node 在 PATH 上。
func FindCodex() (string, error) {
	if p := os.Getenv("GERDR_CODEX_BIN"); p != "" {
		return p, nil
	}
	if p := agentBin("codex"); p != "" {
		p, err := FindBin(p)
		if err != nil {
			return "", err
		}
		if native := nativeCodex(p); native != "" {
			return native, nil
		}
		return p, nil
	}
	AdoptLoginPath()
	p, err := exec.LookPath("codex")
	if err != nil && runtime.GOOS == "windows" {
		// Its installer's folder there: the PATH it adds that to reaches only programs started later
		p, err = exec.LookPath(filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs/OpenAI/Codex/bin/codex"))
	}
	if err != nil {
		return "", notInstalled("codex", "Codex", "GERDR_CODEX_BIN")
	}
	if native := nativeCodex(p); native != "" {
		return native, nil
	}
	return p, nil
}

// Installs lists every copy of name ("claude" / "codex") found in dirs plus the usual places, resolved the
// way the Find* functions would run it (codex's npm shim → its native binary), deduplicated by real path.
// The diagnosis page shows them so a stale copy shadowing the one the user actually uses is visible.
func Installs(name string, dirs []string) []string {
	home, _ := os.UserHomeDir()
	dirs = append(append([]string{}, dirs...), FallbackDirs()...)
	if name == "claude" {
		dirs = append(dirs, filepath.Join(home, ".claude/local"))
	}
	seen := map[string]bool{}
	var out []string
	for _, d := range dirs {
		if d == "" {
			continue
		}
		p := ExecAt(filepath.Join(d, name))
		if p == "" {
			continue
		}
		if name == "codex" {
			if native := nativeCodex(p); native != "" {
				p = native
			}
		}
		real := p
		if r, err := filepath.EvalSymlinks(p); err == nil {
			real = r
		}
		if seen[real] {
			continue
		}
		seen[real] = true
		out = append(out, p)
	}
	return out
}

func nativeCodex(shim string) string {
	if !isScript(shim) {
		return ""
	}
	real, err := filepath.EvalSymlinks(shim)
	if err != nil {
		return ""
	}
	// .../@openai/codex/bin/codex.js → .../@openai/codex
	pkg := filepath.Dir(filepath.Dir(real))
	arch := map[string]string{"arm64": "aarch64", "amd64": "x86_64"}[runtime.GOARCH]
	osName := map[string]string{"darwin": "apple-darwin", "linux": "unknown-linux-musl"}[runtime.GOOS]
	plat := map[string]string{"arm64": "arm64", "amd64": "x64"}[runtime.GOARCH]
	triple := arch + "-" + osName
	for _, c := range []string{
		filepath.Join(pkg, "node_modules/@openai/codex-"+runtime.GOOS+"-"+plat, "vendor", triple, "bin/codex"),
		filepath.Join(pkg, "vendor", triple, "bin/codex"),
		filepath.Join(pkg, "vendor", triple, "codex", "codex"),
	} {
		if isExec(c) {
			return c
		}
	}
	return ""
}

func isExec(p string) bool { return ExecAt(p) != "" }

// ExecAt is the program at p, "" when there is none. On Windows, where files have no executable bit (checking it said
// that nothing is ever installed), p can leave out its extension, and the answer has it: claude → claude.exe.
func ExecAt(p string) string {
	if runtime.GOOS == "windows" {
		if !filepath.IsAbs(p) {
			p, _ = filepath.Abs(p)
		}
		if q, err := exec.LookPath(p); err == nil {
			return q
		}
		return ""
	}
	if st, err := os.Stat(p); err != nil || st.IsDir() || st.Mode()&0o111 == 0 {
		return ""
	}
	return p
}

func isScript(p string) bool {
	f, err := os.Open(p)
	if err != nil {
		return false
	}
	defer f.Close()
	line, _ := bufio.NewReader(f).ReadString('\n')
	return strings.HasPrefix(line, "#!")
}

// NotFoundError: a program that isn't where it was looked for. Install: the command that installs it, for a person to
// run in a terminal; "" where there is none to offer, or installing it isn't what is missing (a path set by hand).
type NotFoundError struct{ Name, Hint, Install string }

func (e *NotFoundError) Error() string { return e.Name + " not found: " + e.Hint }

// SafeGerdrCLI：这条 shell 命令是不是「只调了 gerdr 自己的 session / ui 命令」—— 是的话适配器直接放行，
// 不弹审批（多个会话协作时每一步都要人点一下就没法用了；codex 的沙箱连本机端口都算联网，必然会来问）。
//
// 放行的边界：
//   - 只能是一条 `gerdr session …` / `gerdr ui …` / `gerdr workspace|tab|pane …`（layout moves: they never stop an agent
//     or a terminal, closing only takes empty ones），不能用 ; && | 拼别的命令，不能有重定向、$(…)、反引号；
//     单引号里随便写（shell 不展开），双引号里不能有 $ 和反引号；
//   - 不带 --mode：开新会话时自己指定权限模式等于给自己提权（沙箱里的 agent 开一个 bypassPermissions 的会话
//     就什么都能干了），这种还是要人点头。
func SafeGerdrCLI(cmd string) bool {
	cmd = strings.TrimSpace(cmd)
	var words []string
	var cur strings.Builder
	inWord := false
	flush := func() {
		if inWord {
			words = append(words, cur.String())
			cur.Reset()
			inWord = false
		}
	}
	for i := 0; i < len(cmd); i++ {
		c := cmd[i]
		switch {
		case c == '\'':
			j := strings.IndexByte(cmd[i+1:], '\'')
			if j < 0 {
				return false
			}
			cur.WriteString(cmd[i+1 : i+1+j])
			inWord = true
			i += j + 1
		case c == '"':
			j := strings.IndexByte(cmd[i+1:], '"')
			if j < 0 {
				return false
			}
			inner := cmd[i+1 : i+1+j]
			if strings.ContainsAny(inner, "$`\\") {
				return false
			}
			cur.WriteString(inner)
			inWord = true
			i += j + 1
		case c == ' ' || c == '\t':
			flush()
		case strings.IndexByte(";&|<>`$(){}\n\r\\*?[]~#!", c) >= 0:
			return false
		default:
			cur.WriteByte(c)
			inWord = true
		}
	}
	flush()
	if len(words) < 2 || (words[0] != "gerdr" && !strings.HasSuffix(words[0], "/gerdr")) {
		return false
	}
	switch words[1] {
	case "session", "ui", "workspace", "tab", "pane":
	case "event":
		// Looking and subscribing only: emit can start triggers' functions (it's `gerdr panel run` by another door)
		if len(words) < 3 || words[2] == "emit" {
			return false
		}
	case "host":
		// Only listing the computers: `host exec` runs anything there, `host cp` writes anywhere on either side
		if len(words) != 3 || words[2] != "list" {
			return false
		}
	case "image":
		// Only listing the image models: gen costs the person money for every image, so it is asked about
		if len(words) != 3 || words[2] != "models" {
			return false
		}
	case "wait":
		// Waiting for a state, listing, removing one's own waits: nothing it does runs anything
		if len(words) < 3 {
			return false
		}
	case "secret":
		// Asking the person for one and naming the ones held; `secret run` runs anything
		if len(words) < 3 || (words[2] != "ask" && words[2] != "list") {
			return false
		}
	case "artifacts":
		// Records into the session's own artifacts folder (a writable root of its sandbox anyway). Not with --dir /
		// --session: Gerdr would write a .gerdr/ into any directory named there
		for _, w := range words[2:] {
			if w == "--dir" || strings.HasPrefix(w, "--dir=") || w == "--session" || strings.HasPrefix(w, "--session=") {
				return false
			}
		}
	default:
		// Not `gerdr folder` either: like fetch below, it writes files through Gerdr's process
		return false
	}
	// `session fetch` writes a file wherever it's told, and Gerdr writes it, not the agent: auto-approving it would
	// let a read-only sandboxed agent write outside its sandbox (docs/dev/MULTIHOST.md)
	if words[1] == "session" && len(words) > 2 && words[2] == "fetch" {
		return false
	}
	// `pane send` types into a terminal, which runs whatever it's given (on another computer too): a command like any
	// other. Same for `gerdr host exec` / `host cp`, refused above
	if words[1] == "pane" && len(words) > 2 && words[2] == "send" {
		return false
	}
	for _, w := range words[2:] {
		if w == "--mode" || strings.HasPrefix(w, "--mode=") {
			return false
		}
	}
	return true
}
