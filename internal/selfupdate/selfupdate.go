package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/andybalholm/brotli"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Package selfupdate keeps a desktop shell's backend up to date (internal/desktop, the Electron App's Go side, on macOS and
// Windows). Ported from desktop/updater.js (docs/dev/UPDATE.md): the backend-only half. A release publishes the
// brotli-compressed backend alone (~10MB) next to the Electron dmgs; it is downloaded into <data>/backend/<version>/
// (on macOS moved to <data>/backend/gerdr when it starts: fixedPath) and run instead of the bundle's (never written into the bundle: its signature, and App Management). Restarting the
// backend is how it takes effect: our `gerdr --app` attacher, started on the new binary, moves the background service
// over (cmd/gerdr appAttach), and is only restarted when /api/busy says nothing would be cut off, or the person said
// "now".
//
// The other half, the whole package (a new shell): when the release's shell id (tools/shell-id.sh) isn't the one
// this shell was built with, its package for this platform (update.json "app": the dmg / the installer) is downloaded
// into <data>/update/ and waits as a Pending of kind "app"; the shell installs it on a click (InstallApp).

const (
	updateRepo  = "gerdr-dev/gerdr"
	defaultFeed = "https://github.com/" + updateRepo + "/releases/latest/download/update.json"
)

var verRe = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)(?:-(\d+)-g[0-9a-f]+)?(?:-dirty)?$`)

// ParseVer: a release (x.y.z) or a local build (git describe: x.y.z-N-gabc[-dirty]) as [x, y, z, N]. A local build is
// behind the next release, ahead of the one it was built on. Anything else (0.1.0-dev) doesn't update.
func ParseVer(v string) []int {
	m := verRe.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return nil
	}
	out := make([]int, 4)
	for i := 0; i < 4; i++ {
		out[i], _ = strconv.Atoi(m[i+1])
	}
	return out
}

func Newer(a, b string) bool {
	x, y := ParseVer(a), ParseVer(b)
	if x == nil || y == nil {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			return x[i] > y[i]
		}
	}
	return false
}

// PlatKey: the key in update.json, Node's naming (desktop/updater.js process.platform-process.arch): darwin-arm64,
// darwin-x64, win32-x64.
func PlatKey() string {
	arch, osName := runtime.GOARCH, runtime.GOOS
	if arch == "amd64" {
		arch = "x64"
	}
	if osName == "windows" {
		osName = "win32"
	}
	return osName + "-" + arch
}

// exeName: the backend binary's name in a download directory.
func exeName() string {
	if runtime.GOOS == "windows" {
		return "gerdr.exe"
	}
	return "gerdr"
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// Enabled: whether this build updates itself (a packaged release or local build, not 0.1.0-dev, no GERDR_BIN /
// GERDR_NO_UPDATE).
func (u *Updater) Enabled() bool { return u.enabled }

type Pending struct {
	Kind    string `json:"kind"` // backend | app
	Version string `json:"version"`
	File    string `json:"-"` // kind app: the downloaded package
}

// asset: a file of the release, as update.json lists it.
type asset struct {
	File   string `json:"file"`
	Size   int64  `json:"size"`
	Sha256 string `json:"sha256"`
}

// Notes: what a version changed, for the people who use it, in the publisher's words by language ("zh", "en").
// Optional in update.json. Kept on disk: a backend update goes in by itself, so the person reads about it afterwards,
// often after the App has started again.
type Notes struct {
	Version string            `json:"version"`
	Text    map[string]string `json:"text"`
}

// maxNotes per language: a few sentences. They go to every window with every status, and into a toast.
const maxNotes = 2000

func (u *Updater) notesFile() string { return filepath.Join(u.data, "update-notes.json") }

// setNotes keeps the release's notes, also of the version already running (an App just installed has none yet).
func (u *Updater) setNotes(version string, text map[string]string) {
	n := &Notes{Version: version, Text: map[string]string{}}
	for lang, s := range text {
		if s = strings.TrimSpace(s); s != "" && len([]rune(s)) <= maxNotes {
			n.Text[lang] = s
		}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if len(n.Text) == 0 {
		return // the last version that said something stays; shown only for that version
	}
	u.notes = n
	b, _ := json.Marshal(n)
	if err := os.WriteFile(u.notesFile(), b, 0o644); err != nil {
		log.Printf("update: keep the notes: %v", err)
	}
}

type Updater struct {
	mu       sync.Mutex
	data     string // <data>: backend/, update-prefs.json
	bundled  string // the bundle's backend
	app      string // the shell's version (its Info.plist)
	shell    string // the shell's id (tools/shell-id.sh, put in by package.sh); "" = backend updates only
	enabled  bool
	feed     string
	onChange func()

	phase       string // idle | checking | downloading
	progress    int
	downloading string
	errMsg      string
	checkedAt   int64
	pending     *Pending
	notes       *Notes

	seenKey, seenVersion string // the bundle's backend version, by its file's mtime + size
	fixedKey, fixedVer   string // the same for the fixed-path backend (fixedPath)
}

// New: data is where downloads and the automatic-updates switch go; bundled the backend shipped with the shell;
// appVersion and shellID the shell's version and id; packaged whether this is an installed App (else nothing updates).
func New(data, bundled, appVersion, shellID string, packaged bool) *Updater {
	u := &Updater{data: data, bundled: bundled, app: appVersion, shell: shellID, phase: "idle", feed: defaultFeed, onChange: func() {}}
	if e := edition.Current(); e != nil {
		u.feed = e.UpdateFeed // none: it doesn't update; Gerdr's release would put Gerdr in its place
	}
	if f := os.Getenv("GERDR_UPDATE_FEED"); f != "" {
		u.feed = f
	}
	u.enabled = packaged && u.feed != "" && ParseVer(appVersion) != nil && os.Getenv("GERDR_BIN") == "" && os.Getenv("GERDR_NO_UPDATE") == ""
	var n Notes
	if b, err := os.ReadFile(u.notesFile()); err == nil && json.Unmarshal(b, &n) == nil && n.Version != "" {
		u.notes = &n
	}
	return u
}

func (u *Updater) root() string { return filepath.Join(u.data, "backend") }

// fixedPath: on macOS a downloaded backend runs from one path that never changes, <data>/backend/gerdr, not from
// its download directory <data>/backend/<version>/gerdr. Privacy grants (Downloads folder, controlling Finder,
// Accessibility…) for a binary outside any .app are keyed by its path: with the version in the path, every update was
// a new program to macOS and the person was asked again. The fixed signing identity (desktop/sign-id.sh) keeps the
// grant valid across the file's replacements; the path is the other half. Windows has no such grants and can't replace
// a running exe, so it keeps running from the download directory.
var fixedPath = runtime.GOOS == "darwin"

func (u *Updater) fixed() string { return filepath.Join(u.root(), exeName()) }

// versionOf asks a backend binary for its version (`gerdr version`), again only when the file changed (mtime + size,
// cached in *key / *ver). The file is the truth: a bundle swapped under the running shell (make install, an App
// installed by hand) has to win over an older download, and the fixed-path backend is whatever was last moved there.
func versionOf(path string, key, ver *string) string {
	st, err := os.Stat(path)
	if err != nil {
		return *ver
	}
	k := fmt.Sprintf("%d:%d", st.ModTime().UnixNano(), st.Size())
	if k != *key {
		cmd := exec.Command(path, "version")
		hideConsole(cmd)
		out, err := cmd.Output()
		v := strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
		if err == nil && ParseVer(v) != nil {
			*key, *ver = k, v
		}
	}
	return *ver
}

func (u *Updater) bundledVersion() string { return versionOf(u.bundled, &u.seenKey, &u.seenVersion) }

type Choice struct {
	Path, Version string
	Bundled       bool
}

// backend: the binary to run: a downloaded one if Newer than the bundle's, else the bundle's.
func (u *Updater) Backend() Choice {
	b := Choice{Path: u.bundled, Version: u.bundledVersion(), Bundled: true}
	if !u.enabled {
		return b
	}
	var cur struct{ Version string }
	if raw, err := os.ReadFile(filepath.Join(u.root(), "current.json")); err != nil || json.Unmarshal(raw, &cur) != nil {
		return b
	}
	if !Newer(cur.Version, b.Version) {
		return b
	}
	if fixedPath && fileExists(u.fixed()) && versionOf(u.fixed(), &u.fixedKey, &u.fixedVer) == cur.Version {
		return Choice{Path: u.fixed(), Version: cur.Version}
	}
	p := filepath.Join(u.root(), cur.Version, exeName())
	if fileExists(p) {
		return Choice{Path: p, Version: cur.Version}
	}
	return b
}

// Place: the path to start for c (from Backend), moving a downloaded backend to the fixed path first (fixedPath).
// Called only right before starting it: replacing the fixed file is what makes an attacher still running from it
// (cmd/gerdr appAttach re-reads its own binary every round) restart the service, and that must wait until the update
// is being applied. A rename, not a write into the file: the service may be running the old one, which keeps its
// inode, and macOS kills a process whose signed binary is modified in place. Failing, it runs from the download.
func (u *Updater) Place(c Choice) string {
	if !fixedPath || c.Bundled || c.Path == u.fixed() {
		return c.Path
	}
	if err := os.Rename(c.Path, u.fixed()); err != nil {
		log.Printf("update: move %s to %s: %v", c.Path, u.fixed(), err)
		return c.Path
	}
	if d := filepath.Dir(c.Path); !isOwnDir(d) {
		_ = os.Remove(d) // now empty
	}
	return u.fixed()
}

// ownExe: this process's executable as it was started. A var so a test can play the core that was handed over to a
// download directory.
var ownExe = func() string { p, _ := os.Executable(); return p }

// isOwnDir: whether dir holds this process's executable. That directory must stay while the process runs: macOS's
// Security framework fails SecPolicyCreateSSL (NULL, "tls: failed to verify certificate: SecPolicyCreateSSL error: 0")
// in a process whose executable's directory is gone, so every HTTPS request it makes afterwards fails (golang/go#68557;
// the file itself may be moved away, only the directory counts, measured). The App's core is that process: relaunched
// for an update, it is handed over to <data>/backend/<version>/gerdr, then Place moved that file to the fixed path and
// removed the directory, and every update check failed until the App was quit (a user report). Left empty, the
// directory goes at the next start's cleanup, when the core runs from the fixed path.
func isOwnDir(dir string) bool {
	exe := ownExe()
	if exe == "" {
		return false
	}
	a, err1 := filepath.EvalSymlinks(dir)
	b, err2 := filepath.EvalSymlinks(filepath.Dir(exe))
	if err1 != nil || err2 != nil {
		return filepath.Clean(dir) == filepath.Dir(exe)
	}
	return a == b
}

// cleanup: drop downloaded backends other than the one in use, and never the directory this process runs from
// (isOwnDir). (Windows can't delete a running exe: that one stays
// until the next start.)
func (u *Updater) cleanup() {
	keep := u.Backend().Version
	names, _ := os.ReadDir(u.root())
	for _, n := range names {
		d := filepath.Join(u.root(), n.Name())
		if ParseVer(n.Name()) == nil || isOwnDir(d) {
			continue
		}
		if n.Name() != keep {
			_ = os.RemoveAll(d)
		} else {
			_ = os.Remove(d) // only if empty: the one in use, left behind by Place once moved to the fixed path
		}
	}
}

func (u *Updater) emit() { go u.onChange() }

// check looks for a release and downloads its backend. Returns a line for the "Check for Updates" menu item.
func (u *Updater) Check() string {
	if !u.enabled {
		return i18n.S("这个版本不自动更新（本地构建）。", "This build doesn't update itself (local build).")
	}
	u.mu.Lock()
	if u.phase != "idle" {
		u.mu.Unlock()
		return i18n.S("正在检查。", "Already checking.")
	}
	u.phase, u.errMsg = "checking", ""
	u.mu.Unlock()
	u.emit()
	defer func() {
		u.mu.Lock()
		u.phase, u.progress, u.downloading = "idle", 0, ""
		u.mu.Unlock()
		u.emit()
	}()

	var feed struct {
		Version string            `json:"version"`
		Shell   string            `json:"shell"`
		Backend map[string]asset  `json:"backend"`
		App     map[string]asset  `json:"app"`
		Notes   map[string]string `json:"notes"`
	}
	if err := getJSON(u.feed, &feed); err != nil {
		return u.failed(err)
	}
	u.setNotes(feed.Version, feed.Notes)
	u.mu.Lock()
	u.checkedAt = time.Now().UnixMilli()
	have := u.Backend().Version
	u.dropStaleApp(have)
	waiting := u.pending != nil && !Newer(feed.Version, u.pending.Version)
	pv := ""
	if u.pending != nil {
		pv = u.pending.Version
	}
	u.mu.Unlock()
	if waiting { // downloaded before (maybe by the automatic check a moment ago), not applied yet: not "up to date"
		return fmt.Sprintf(i18n.S("%s 已下载好，等待更新。", "%s is downloaded, waiting to be applied."), pv)
	}
	if !Newer(feed.Version, have) {
		return fmt.Sprintf(i18n.S("已经是最新版（%s）。", "Up to date (%s)."), have)
	}
	b, hasBackend := feed.Backend[PlatKey()]
	a, hasApp := feed.App[PlatKey()]
	sameShell := u.shell == "" || feed.Shell == u.shell
	// Same shell, no backend for this platform: its build didn't make it into the release (v0.2.80's macOS job got
	// no runner, the release went out with Windows alone). The app entry then is the package this shell came from,
	// carried over from an older release (0.2.54), and installing it would go back to that version: nothing to do.
	if sameShell && !hasBackend {
		hasApp = false
	}
	if !(sameShell && hasBackend) && !hasApp {
		return fmt.Sprintf(i18n.S("%s 没有 %s 的安装包。", "%s has no package for %s."), feed.Version, PlatKey())
	}
	u.mu.Lock()
	u.phase, u.progress, u.downloading = "downloading", 0, feed.Version
	u.mu.Unlock()
	u.emit()
	var p *Pending
	if sameShell && hasBackend {
		if err := u.fetchBackend(feed.Version, b); err != nil {
			return u.failed(err)
		}
		p = &Pending{Kind: "backend", Version: feed.Version}
	} else {
		file, err := u.fetchApp(feed.Version, a)
		if err != nil {
			return u.failed(err)
		}
		p = &Pending{Kind: "app", Version: feed.Version, File: file}
	}
	u.mu.Lock()
	u.pending = p
	u.mu.Unlock()
	u.emit()
	return fmt.Sprintf(i18n.S("%s 已下载好。", "Downloaded %s."), feed.Version)
}

func (u *Updater) failed(err error) string {
	u.mu.Lock()
	u.errMsg = err.Error()
	u.mu.Unlock()
	log.Printf("update: %v", err)
	return i18n.S("检查更新失败：", "Update check failed: ") + err.Error()
}

// retryDelays: the waits between tries of a request (getJSON, download). GitHub's release downloads time out now and
// then (504s for minutes, "a surge in anonymous users"): one failed try used to end the check until the next one,
// hours later. A test sets them short.
var retryDelays = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second}

// final: an error that another try won't change (a 4xx: the file isn't there).
type final struct{ error }

// retry runs try until it succeeds, fails with a final error, or the tries run out.
func retry(try func() error) error {
	err := try()
	for _, d := range retryDelays {
		var f final
		if err == nil || errors.As(err, &f) {
			break
		}
		log.Printf("update: %v; again in %v", err, d)
		time.Sleep(d)
		err = try()
	}
	var f final
	if errors.As(err, &f) {
		return f.error
	}
	return err
}

// statusErr: a response that isn't 200, final unless the server's side (5xx) or rate limited (429).
func statusErr(what string, resp *http.Response) error {
	err := fmt.Errorf("%s: %s", what, resp.Status)
	if resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests {
		return err
	}
	return final{err}
}

func getJSON(url string, v any) error {
	return retry(func() error {
		c := http.Client{Timeout: 30 * time.Second}
		resp, err := c.Get(url)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return statusErr(url, resp)
		}
		return json.NewDecoder(resp.Body).Decode(v)
	})
}

// releaseURL: where a file of the feed is. Beside the feed, or at an address of its own: a site can be fine for a small
// list and not for packages, which then live in some file storage under names we don't choose.
func (u *Updater) releaseURL(version, file string) (string, error) {
	if at, err := url.Parse(file); err == nil && at.Host != "" {
		// Never less protected than the feed: over plain http the sha256 is all there is, and it comes from the feed
		if at.Scheme != "https" && (at.Scheme != "http" || strings.HasPrefix(u.feed, "https:")) {
			return "", final{fmt.Errorf("%s: not https", file)}
		}
		return file, nil
	}
	if u.feed != defaultFeed {
		return u.feed[:strings.LastIndex(u.feed, "/")+1] + file, nil
	}
	return fmt.Sprintf("https://github.com/%s/releases/download/v%s/%s", updateRepo, version, file), nil
}

// packageName: what a downloaded package is called here. A storage's address may have lost the extension, and the
// installer is started / the image mounted by it.
func packageName(file string) string {
	if at, err := url.Parse(file); err == nil && at.Host != "" {
		file = at.Path
	}
	name, ext := path.Base(file), ".dmg"
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	if !strings.EqualFold(path.Ext(name), ext) {
		name += ext
	}
	return name
}

// download streams url into dest, checking size and sha256 (the feed and the file come from the same release: this
// catches truncation, not forgery). Progress goes to Settings. What a broken try left in dest is where the next one goes
// on, and tries that got further don't count: a CDN that cuts large files off every 10 or 20MB (2026-12-30) would
// otherwise use up the tries of a 130MB package, each from the start.
func (u *Updater) download(url, dest string, a asset) error {
	for {
		before := fileSize(dest)
		err := retry(func() error { return u.downloadOnce(url, dest, a) })
		if err == nil || fileSize(dest) <= before {
			return err
		}
	}
}

func fileSize(path string) int64 {
	st, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return st.Size()
}

// partial opens what is there of dest to go on with it, h having read it; from 0 when there is nothing to use.
func partial(dest string, a asset, h io.Writer) (*os.File, int64, error) {
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return nil, 0, err
	}
	f, err := os.OpenFile(dest, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, 0, err
	}
	var have int64
	if n := fileSize(dest); n > 0 && n < a.Size {
		have, err = io.Copy(h, f)
	} else {
		err = f.Truncate(0)
	}
	if err != nil {
		f.Close()
		return nil, 0, err
	}
	return f, have, nil
}

// downloadStall: a download that gets no byte for this long is dropped (and retried). Not a timeout on the whole
// download: the App's package is large and a slow line is fine, a dead one isn't (http.Get has no timeout at all,
// and a half-open connection left Check() hanging with the phase stuck on checking).
const downloadStall = 60 * time.Second

func (u *Updater) downloadOnce(url, dest string, a asset) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stall := time.AfterFunc(downloadStall, cancel)
	defer stall.Stop()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	h := sha256.New()
	f, got, err := partial(dest, a, h)
	if err != nil {
		return err
	}
	defer f.Close()
	if got > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", got))
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch {
	case got > 0 && resp.StatusCode == http.StatusPartialContent && strings.HasPrefix(resp.Header.Get("Content-Range"), fmt.Sprintf("bytes %d-", got)):
	case got > 0 && (resp.StatusCode == http.StatusPartialContent || resp.StatusCode == http.StatusRequestedRangeNotSatisfiable):
		f.Close()
		os.Remove(dest) // not the rest of this file: the next try starts over
		return fmt.Errorf("%s: can't go on from %d bytes (%s)", a.File, got, resp.Status)
	case resp.StatusCode == http.StatusOK: // also a server that doesn't do ranges
		if got > 0 {
			if err := f.Truncate(0); err != nil {
				return err
			}
			if _, err := f.Seek(0, io.SeekStart); err != nil {
				return err
			}
			h.Reset()
			got = 0
		}
	default:
		return statusErr(a.File, resp)
	}
	buf := make([]byte, 256<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			stall.Reset(downloadStall)
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				os.Remove(dest)
				return werr
			}
			h.Write(buf[:n])
			got += int64(n)
			if a.Size > 0 {
				if pct := int(got * 100 / a.Size); pct != u.progress {
					u.mu.Lock()
					u.progress = pct
					u.mu.Unlock()
					if pct%5 == 0 {
						u.emit()
					}
				}
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr // what came stays for the next try
		}
	}
	if err := f.Close(); err != nil {
		os.Remove(dest)
		return err
	}
	if (a.Size > 0 && got != a.Size) || (a.Sha256 != "" && hex.EncodeToString(h.Sum(nil)) != a.Sha256) {
		os.Remove(dest)
		return fmt.Errorf("%s: download corrupted (%d bytes)", a.File, got)
	}
	return nil
}

// fetchApp downloads the release's whole package for this platform into <data>/update/ (kept there until installed:
// a second check doesn't download it again).
func (u *Updater) fetchApp(version string, a asset) (string, error) {
	stage := filepath.Join(u.data, "update")
	file := filepath.Join(stage, packageName(a.File))
	if st, err := os.Stat(file); err == nil && st.Size() == a.Size {
		return file, nil
	}
	from, err := u.releaseURL(version, a.File)
	if err != nil {
		return "", err
	}
	// Other versions' go; what a check before this one got of the same file is gone on with
	old, _ := os.ReadDir(stage)
	for _, e := range old {
		if e.Name() != filepath.Base(file)+".part" {
			_ = os.RemoveAll(filepath.Join(stage, e.Name()))
		}
	}
	if err := u.download(from, file+".part", a); err != nil {
		return "", err
	}
	return file, os.Rename(file+".part", file)
}

// fetchBackend downloads and unpacks the backend, and only then points current.json at it: a half-written directory
// is never picked.
func (u *Updater) fetchBackend(version string, a asset) error {
	_ = os.MkdirAll(u.root(), 0o755)
	packed := filepath.Join(u.root(), "."+version+".br")
	defer os.Remove(packed)
	from, err := u.releaseURL(version, a.File)
	if err != nil {
		return err
	}
	if err := u.download(from, packed, a); err != nil {
		return err
	}
	dir := filepath.Join(u.root(), version)
	_ = os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	in, err := os.Open(packed)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := filepath.Join(dir, exeName()+".tmp")
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, brotli.NewReader(in)); err != nil {
		out.Close()
		return fmt.Errorf("unpack %s: %w", a.File, err)
	}
	out.Close()
	if err := os.Rename(tmp, filepath.Join(dir, exeName())); err != nil {
		return err
	}
	cur := filepath.Join(u.root(), "current.json")
	b, _ := json.Marshal(map[string]string{"version": version})
	if err := os.WriteFile(cur+".tmp", b, 0o644); err != nil {
		return err
	}
	return os.Rename(cur+".tmp", cur)
}

// noteRunning: the version the running gerdr reports. Behind what we'd run means a restart is due, also when nothing
// was downloaded (the background service still on the version before an App installed by hand).
func (u *Updater) NoteRunning(running string) {
	want := u.Backend().Version
	u.mu.Lock()
	changed := u.dropStaleApp(want)
	if u.pending != nil && u.pending.Kind == "app" { // a whole new App waits for a click; the backend can't settle it
		u.mu.Unlock()
		return
	}
	if Newer(want, running) {
		if u.pending == nil || u.pending.Version != want {
			u.pending, changed = &Pending{Kind: "backend", Version: want}, true
		}
	} else if u.pending != nil {
		u.pending, changed = nil, true
	}
	u.mu.Unlock()
	if changed {
		u.emit()
	}
}

// dropStaleApp (u.mu held): forget a downloaded whole App that is no longer newer than what we run. The pending App
// lives in the shell's memory, and the bundle can be swapped under that shell (make install, an App installed by
// hand): a 0.2.26 App downloaded the evening before, clicked after `make install` put 0.2.26-13 in, replaced that
// local build with the older release. want: Backend().Version.
func (u *Updater) dropStaleApp(want string) bool {
	if u.pending == nil || u.pending.Kind != "app" || Newer(u.pending.Version, want) {
		return false
	}
	log.Printf("update: dropping the downloaded %s App, already running %s", u.pending.Version, want)
	if u.pending.File != "" {
		_ = os.Remove(u.pending.File)
	}
	u.pending = nil
	return true
}

// AppStillNewer: whether the pending whole-App update is still worth installing, checked again right before the
// install (the bundle may have changed since the last poll).
func (u *Updater) AppStillNewer() bool {
	want := u.Backend().Version
	u.mu.Lock()
	dropped := u.dropStaleApp(want)
	ok := u.pending != nil && u.pending.Kind == "app"
	u.mu.Unlock()
	if dropped {
		u.emit()
	}
	return ok
}

// auto: Settings → 版本's automatic updates (on by default), kept by the shell (it decides before any page is up).
func (u *Updater) Auto() bool {
	var p struct {
		Auto *bool `json:"auto"`
	}
	if b, err := os.ReadFile(filepath.Join(u.data, "update-prefs.json")); err == nil && json.Unmarshal(b, &p) == nil && p.Auto != nil {
		return *p.Auto
	}
	return true
}

func (u *Updater) SetAuto(on bool) {
	b, _ := json.Marshal(map[string]bool{"auto": on})
	_ = os.WriteFile(filepath.Join(u.data, "update-prefs.json"), b, 0o644)
	if on {
		go func() { log.Printf("update: %s", u.Check()) }() // turned back on: don't wait hours for the next round
	}
	u.emit()
}

// start: the first check 20s after launch, then every 4 hours, while automatic updates are on.
func (u *Updater) Start(changed func()) {
	u.onChange = changed
	u.cleanup()
	if !u.enabled {
		return
	}
	go func() {
		time.Sleep(20 * time.Second)
		for {
			if u.Auto() {
				log.Printf("update: %s", u.Check())
			}
			time.Sleep(4 * time.Hour)
		}
	}()
}

func (u *Updater) Pending() *Pending {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.pending
}

// Busy: GET /api/busy of the running gerdr.
type Busy struct {
	Version string `json:"version"`
	Turns   int    `json:"turns"`
	Waiting int    `json:"waiting"`
	Tasks   int    `json:"tasks"`
	Terms   int    `json:"terms"`
}

func (b *Busy) Idle() bool { return b != nil && b.Turns+b.Waiting+b.Tasks+b.Terms == 0 }

// status: what Settings → 版本 shows (ui/src/lib/native.ts AppUpdateStatus; desktop/main.js updateStatus).
func (u *Updater) Status(busy *Busy, applying bool) map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	phase := u.phase
	if applying {
		phase = "applying"
	}
	st := map[string]any{
		"enabled": u.enabled, "auto": u.Auto(), "app": u.app, "backend": u.Backend().Version,
		"running": "", "busy": nil, "pending": nil, "phase": phase, "progress": u.progress,
		"downloading": u.downloading, "error": u.errMsg, "checkedAt": u.checkedAt,
	}
	if busy != nil {
		st["running"], st["busy"] = busy.Version, busy
	}
	if u.pending != nil {
		st["pending"] = u.pending
	}
	if u.notes != nil {
		st["notes"] = u.notes
	}
	return st
}
