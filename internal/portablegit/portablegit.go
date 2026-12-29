// Package portablegit puts Git for Windows on a computer without one: the project's own portable build, unpacked into
// the data directory. Agents need its bash more than its git (doctor's tool:shell says why), and the usual installer is
// a download page, a dozen questions and, for all users, an administrator. This changes nothing outside our directory.
//
// It isn't in the package: 60 MB for everyone, and shipping GPL programs brings duties of its own.
package portablegit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// The build, pinned: the hash is what makes a mirror fine to use. To move it on, take the new asset's digest from
// GitHub's release and check that the mirror has the version. The x64 one, on Arm too (as Gerdr itself, emulated).
const (
	release = "v2.56.1.windows.2"
	file    = "PortableGit-2.56.1.2-64-bit.7z.exe"
	sum     = "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391"
	size    = 69576064
)

// urls: GitHub is often unreachable or very slow in China, so its mirror comes first there. GERDR_GIT_URL: another
// place for the same file.
func urls() []string {
	gh := "https://github.com/git-for-windows/git/releases/download/" + release + "/" + file
	cn := "https://registry.npmmirror.com/-/binary/git-for-windows/" + release + "/" + file
	out := []string{gh, cn}
	if i18n.S("zh", "en") == "zh" {
		out = []string{cn, gh}
	}
	if u := os.Getenv("GERDR_GIT_URL"); u != "" {
		out = append([]string{u}, out...)
	}
	return out
}

// State is what `gerdr git status` and the start page show.
type State struct {
	Supported bool   `json:"supported"` // Windows
	Bash      string `json:"bash,omitempty"`
	Stage     string `json:"stage,omitempty"` // "download", "unpack"; "" = nothing going on
	Done      int64  `json:"done,omitempty"`
	Total     int64  `json:"total,omitempty"`
	Error     string `json:"error,omitempty"` // of the last try
}

var (
	mu  sync.Mutex
	cur State // Stage, Done, Total, Error
)

func Status() State {
	mu.Lock()
	defer mu.Unlock()
	s := cur
	s.Supported = runtime.GOOS == "windows"
	s.Bash = sysenv.GitBash()
	return s
}

func set(f func(*State)) {
	mu.Lock()
	defer mu.Unlock()
	f(&cur)
}

// Install downloads and unpacks it; nothing to do when there is a bash already. One at a time in this process: a
// second call while one runs returns at once, Status says how far it is.
func Install(ctx context.Context) error {
	if runtime.GOOS != "windows" {
		return errors.New(i18n.S("只有 Windows 需要这个", "only Windows needs this"))
	}
	if sysenv.GitBash() != "" {
		return nil
	}
	mu.Lock()
	if cur.Stage != "" {
		mu.Unlock()
		return nil
	}
	cur = State{Stage: "download", Total: size}
	mu.Unlock()
	err := install(ctx, sysenv.OwnGit())
	set(func(s *State) {
		*s = State{}
		if err != nil {
			s.Error = err.Error()
		}
	})
	return err
}

func install(ctx context.Context, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	// Beside where it ends up, so the last step is a rename: a folder half unpacked must never be found as a git
	tmp, err := os.MkdirTemp(filepath.Dir(dst), "git-new-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	exe := filepath.Join(tmp, file)
	var last error
	for _, u := range urls() {
		if last = download(ctx, u, exe, sum, func(n int64) { set(func(s *State) { s.Done = n }) }); last == nil || ctx.Err() != nil {
			break
		}
	}
	if last != nil {
		return fmt.Errorf(i18n.S("下载 Git 失败：%w", "downloading Git failed: %w"), last)
	}
	set(func(s *State) { s.Stage, s.Done = "unpack", 0 })
	out := filepath.Join(tmp, "git")
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	if err := unpack(ctx, exe, out); err != nil {
		return fmt.Errorf(i18n.S("解压 Git 失败：%w", "unpacking Git failed: %w"), err)
	}
	if b, err := exec.CommandContext(ctx, filepath.Join(out, "bin", "bash.exe"), "-c", "git --version").CombinedOutput(); err != nil {
		return fmt.Errorf(i18n.S("装好的 Git 跑不起来：%w：%s", "the Git just unpacked doesn't run: %w: %s"), err, strings.TrimSpace(string(b)))
	}
	// Windows refuses while something still has a file in it open (a virus scanner, its own last step)
	for i := 0; ; i++ {
		_ = os.RemoveAll(dst)
		if err = os.Rename(out, dst); err == nil || i == 20 {
			return err
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// stalled: how long a download may bring nothing before the next address is tried.
var stalled = 30 * time.Second

// download fetches u into path and checks its hash; told how much has come as it goes.
func download(ctx context.Context, u, path, sum string, progress func(int64)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	idle := time.AfterFunc(stalled, cancel)
	defer idle.Stop()
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", u, res.Status)
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	w := io.MultiWriter(f, h)
	buf := make([]byte, 256<<10)
	var n int64
	for {
		k, err := res.Body.Read(buf)
		if k > 0 {
			idle.Reset(stalled)
			if _, err := w.Write(buf[:k]); err != nil {
				return err
			}
			n += int64(k)
			progress(n)
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("%s: %w", u, err)
		}
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != sum {
		return fmt.Errorf(i18n.S("%s：文件不对（校验值 %s）", "%s: not the expected file (sha256 %s)"), u, got)
	}
	return f.Close()
}
