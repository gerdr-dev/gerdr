package addons

// A command belongs to the declaring add-on, not to the user's shell. Resolve
// again when a panel asks for it: a version manager can replace a CLI or its
// interpreter after installation. Fallbacks are shared by digest outside the
// store checkout so downloading one never makes an add-on look locally edited.

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/mod/semver"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/sysenv"
)

type CommandSpec struct {
	Min        string                  `json:"min"`
	Before     string                  `json:"before"`
	VersionEnv map[string]string       `json:"versionEnv,omitempty"`
	Assets     map[string]CommandAsset `json:"assets"`
}

type CommandAsset struct {
	URL          string `json:"url"`
	SHA256       string `json:"sha256"`
	Member       string `json:"member"`
	BinarySHA256 string `json:"binarySha256"`
}

type ResolvedCommand struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Source  string `json:"source"`
}

var (
	versionLine      = regexp.MustCompile(`^(?:[a-zA-Z0-9_.+-]+[ \t]+)?(?:version[ \t]+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:\+[a-zA-Z0-9.-]+)?)$`)
	digestRE         = regexp.MustCompile(`^[0-9a-f]{64}$`)
	envKey           = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	commandDownloads sync.Map // absolute cache path -> channel closed when that download finishes
)

func validRelease(v string) bool {
	return semver.IsValid("v"+v) && semver.Canonical("v"+v) == "v"+v && semver.Prerelease("v"+v) == ""
}

func (s CommandSpec) validate(name string) error {
	if !validID(name) || !filepath.IsLocal(name) || !validRelease(s.Min) || !validRelease(s.Before) || semver.Compare("v"+s.Min, "v"+s.Before) >= 0 || len(s.Assets) == 0 {
		return fmt.Errorf(i18n.S("命令 %q 的名称、版本范围或下载声明无效", "Invalid command name, version range or assets for %q"), name)
	}
	for k, v := range s.VersionEnv {
		if !envKey.MatchString(k) || strings.ContainsRune(v, 0) {
			return fmt.Errorf("versionEnv: %q", k)
		}
	}
	for platform, a := range s.Assets {
		u, err := url.Parse(a.URL)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" ||
			!(strings.HasSuffix(u.Path, ".tar.gz") || strings.HasSuffix(u.Path, ".zip")) ||
			!fs.ValidPath(a.Member) || a.Member == "." || strings.Contains(a.Member, "\\") ||
			!digestRE.MatchString(a.SHA256) || !digestRE.MatchString(a.BinarySHA256) {
			return fmt.Errorf(i18n.S("命令 %s 的 %s 下载地址、成员路径或 SHA-256 无效", "Invalid URL, member or SHA-256 for %s (%s)"), name, platform)
		}
	}
	return nil
}

func (m *Manifest) validateCommands() error {
	for name, s := range m.CommandDependencies {
		if err := s.validate(name); err != nil {
			return err
		}
	}
	return nil
}

// Bound both probe time and output. No shell evaluation and no execution
// while browsing a store or checking an uninstalled manifest.
type versionOutput []byte

func (b *versionOutput) Write(p []byte) (int, error) {
	if len(*b)+len(p) > 4096 {
		return 0, errors.New("version output too large")
	}
	*b = append(*b, p...)
	return len(p), nil
}

func (s CommandSpec) probe(ctx context.Context, path string) string {
	probe, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(probe, path, "--version")
	cmd.WaitDelay = time.Second
	setProcGroup(cmd)
	cmd.Cancel = func() error { killGroup(cmd); return nil }
	var extra []string
	for k, v := range s.VersionEnv {
		extra = append(extra, k+"="+v)
	}
	cmd.Env = sysenv.ChildEnv(extra...)
	var b versionOutput
	cmd.Stdout = &b
	if cmd.Run() != nil {
		return ""
	}
	match := versionLine.FindStringSubmatch(strings.TrimSpace(string(b)))
	if match == nil {
		return ""
	}
	v := "v" + match[1]
	if !semver.IsValid(v) || semver.Compare(v, "v"+s.Min) < 0 || semver.Compare(v, "v"+s.Before) >= 0 {
		return ""
	}
	return match[1]
}

func (m *Manager) ResolveCommand(ctx context.Context, id, name string) (ResolvedCommand, error) {
	if !validID(id) || m.readState().disabled(id) {
		return ResolvedCommand{}, fmt.Errorf(i18n.S("扩展 %s 未启用", "Add-on %s is not enabled"), id)
	}
	mf, err := readManifest(filepath.Join(m.dir, id))
	if err != nil {
		return ResolvedCommand{}, err
	}
	if mf != nil && mf.supported() {
		if s, ok := mf.CommandDependencies[name]; ok {
			c, err := m.resolveCommand(ctx, name, s)
			if err == nil {
				pinCommand(id, name, c)
			}
			return c, err
		}
	}
	return ResolvedCommand{}, fmt.Errorf(i18n.S("扩展 %s 未声明此命令 %s", "Add-on %s does not declare command %s"), id, name)
}

// pinCommand: in an edition, an agent that types the name of a command its own add-ons declare gets the copy chosen
// here. The add-on's instructions name the full path, but an agent also calls it from memory, and then the person's
// own copy answered, in a version the add-on may not work with. Only in an edition: in Gerdr itself an add-on is one
// of many, and conversations that have nothing to do with it keep the person's.
func pinCommand(id, name string, c ResolvedCommand) {
	e := edition.Current()
	if e == nil || !slices.ContainsFunc(e.DefaultPanels, func(p string) bool { return strings.HasPrefix(p, id+"/") }) {
		return
	}
	dir := filepath.Dir(c.Path)
	if c.Source == "system" {
		dir = "" // what PATH finds first already; its folder has other programs in it, whose order stays the person's
	}
	sysenv.SetCommandDir(id+"/"+name, dir)
}

// PinCommands resolves the commands of an edition's add-ons at the start, so its first conversation has them too.
func (m *Manager) PinCommands(ctx context.Context) {
	e := edition.Current()
	if e == nil {
		return
	}
	for _, p := range e.DefaultPanels {
		id, _, _ := strings.Cut(p, "/")
		mf, err := readManifest(filepath.Join(m.dir, id))
		if err != nil || mf == nil {
			continue // not installed yet: installing it does this (prepareCommands)
		}
		for name := range mf.CommandDependencies {
			if _, err := m.ResolveCommand(ctx, id, name); err != nil {
				m.logWarn("edition command", "addon", id, "command", name, "err", err)
			}
		}
	}
}

func (m *Manager) prepareCommands(id string, mf *Manifest) error {
	for name, s := range mf.CommandDependencies {
		c, err := m.resolveCommand(context.Background(), name, s)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		pinCommand(id, name, c)
	}
	return nil
}

func (m *Manager) resolveCommand(ctx context.Context, name string, s CommandSpec) (ResolvedCommand, error) {
	if err := s.validate(name); err != nil {
		return ResolvedCommand{}, err
	}
	sysenv.AdoptLoginPath()
	if path, err := exec.LookPath(name); err == nil && filepath.IsAbs(path) {
		if v := s.probe(ctx, path); v != "" {
			return ResolvedCommand{path, v, "system"}, nil
		}
	}
	// The one an edition ships for its add-on, also behind another version on PATH: nothing to download then
	if e := edition.Current(); e != nil {
		if path := sysenv.ExecAt(filepath.Join(e.Dir, "bin", name)); path != "" {
			if v := s.probe(ctx, path); v != "" {
				return ResolvedCommand{path, v, "edition"}, nil
			}
		}
	}
	platform := runtime.GOOS + "-" + runtime.GOARCH
	a, ok := s.Assets[platform]
	if !ok {
		return ResolvedCommand{}, fmt.Errorf(i18n.S("没有兼容的 %s，且未提供 %s 下载", "No compatible %s or download for %s"), name, platform)
	}
	file := name
	if runtime.GOOS == "windows" && !strings.HasSuffix(file, ".exe") {
		file += ".exe"
	}
	dir := filepath.Join(m.root, "cache", "addon-commands", a.BinarySHA256)
	path := filepath.Join(dir, file)
	if ctx.Err() != nil {
		return ResolvedCommand{}, ctx.Err()
	}
	// Serialize only callers sharing this executable. Another CLI's slow
	// download must not block an already cached command.
	for {
		done := make(chan struct{})
		pending, waiting := commandDownloads.LoadOrStore(path, done)
		if !waiting {
			defer close(done)
			defer commandDownloads.Delete(path)
			break
		}
		select {
		case <-pending.(chan struct{}):
		case <-ctx.Done():
			return ResolvedCommand{}, ctx.Err()
		}
	}
	if matchesFile(path, a.BinarySHA256) {
		if v := s.probe(ctx, path); v != "" {
			return ResolvedCommand{path, v, "cache"}, nil
		}
		return ResolvedCommand{}, fmt.Errorf(i18n.S("缓存命令 %s 无法执行或版本不兼容", "Cached %s is not executable or incompatible"), name)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return ResolvedCommand{}, err
	}
	tmp, err := os.MkdirTemp(dir, ".install-")
	if err != nil {
		return ResolvedCommand{}, err
	}
	defer os.RemoveAll(tmp)
	candidate := filepath.Join(tmp, file)
	if err := a.fetch(ctx, candidate); err != nil {
		return ResolvedCommand{}, err
	}
	if err := os.Chmod(candidate, 0700); err != nil {
		return ResolvedCommand{}, err
	}
	v := s.probe(ctx, candidate)
	if v == "" {
		return ResolvedCommand{}, fmt.Errorf(i18n.S("下载的 %s 版本不兼容", "Downloaded %s failed the version check"), name)
	}
	if err := os.Rename(candidate, path); err != nil {
		return ResolvedCommand{}, err
	}
	return ResolvedCommand{path, v, "download"}, nil
}

const maxCommandBytes = 128 << 20

func matchesFile(path, digest string) bool {
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxCommandBytes {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	_, err = io.Copy(h, io.LimitReader(f, maxCommandBytes+1))
	return err == nil && hex.EncodeToString(h.Sum(nil)) == digest
}

var commandClient = &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) > 8 || req.URL.Scheme != "https" || req.URL.User != nil {
		return errors.New("invalid command download redirect")
	}
	return nil
}}

func (a CommandAsset) fetch(ctx context.Context, dst string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept-Encoding", "identity")
	res, err := commandClient.Do(req)
	if err != nil {
		return errors.New(i18n.S("下载命令失败，请检查网络或安装兼容的本机版本", "Command download failed. Check the network or install a compatible CLI locally"))
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf(i18n.S("下载命令失败（HTTP %d）", "Command download failed (HTTP %d)"), res.StatusCode)
	}
	archive := filepath.Join(filepath.Dir(dst), ".archive")
	if err := verifiedCopy(archive, res.Body, a.SHA256); err != nil {
		return err
	}
	if strings.HasSuffix(req.URL.Path, ".zip") {
		z, err := zip.OpenReader(archive)
		if err != nil {
			return err
		}
		defer z.Close()
		for _, entry := range z.File {
			if entry.Name != a.Member || !entry.Mode().IsRegular() {
				continue
			}
			f, err := entry.Open()
			if err != nil {
				return err
			}
			defer f.Close()
			return verifiedCopy(dst, f, a.BinarySHA256)
		}
	} else {
		f, err := os.Open(archive)
		if err != nil {
			return err
		}
		defer f.Close()
		gz, err := gzip.NewReader(f)
		if err != nil {
			return err
		}
		defer gz.Close()
		tr := tar.NewReader(io.LimitReader(gz, 2*maxCommandBytes))
		for {
			entry, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			if entry.Name == a.Member && entry.Typeflag == tar.TypeReg {
				return verifiedCopy(dst, tr, a.BinarySHA256)
			}
		}
	}
	return fmt.Errorf(i18n.S("压缩包里没有指定的命令 %s", "Archive has no executable member %s"), a.Member)
}

// Extract one regular member into a private staging directory. Archive names
// never become local paths. Verify before making anything executable.
func verifiedCopy(path string, r io.Reader, digest string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, maxCommandBytes+1))
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if n > maxCommandBytes || hex.EncodeToString(h.Sum(nil)) != digest {
		return errors.New(i18n.S("命令文件过大或 SHA-256 校验失败", "Command file too large or SHA-256 mismatch"))
	}
	return nil
}
