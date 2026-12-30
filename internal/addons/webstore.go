package addons

// Web stores: a store that is an address on a website instead of a repository. The address is a JSON file listing
// the add-ons, each with an archive of its own:
//
//	{"schema": 1, "addons": [{"id": "studio", "version": "1.2.0", "minGerdr": "0.2.112",
//	                          "url": "studio-1.2.0.tar.gz", "sha256": "…", "size": 12345}],
//	 "categories": […]}                                        (as in store.json, optional)
//
// For publishers whose people have no git (a self-hosted repository needs it) or can't reach GitHub well, and who want
// publishing to be a step of its own: what is pushed to a repository store is out at once. `gerdr addon store build`
// writes the archives and the list from a folder of add-ons.
//
// An archive per add-on, not one for the store: only what changed is downloaded, and one that is broken or needs a
// newer Gerdr leaves the others alone. They are unpacked into the same folders a repository store has in the cache, so
// everything after the download (browsing, installing, panels) is the same code. The list repeats what addon.json
// says of the version; the two must agree, or the archive isn't the one the list means.

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
	"github.com/gerdr-dev/gerdr/internal/version"
)

// webStoreSchema: the newest list this Gerdr reads. One with a higher number is refused, not guessed at.
const webStoreSchema = 1

// WebStoreFile is what `gerdr addon store build` names the list. Not store.json: a repository store has that already,
// for its categories.
const WebStoreFile = "addon-store.json"

type webStore struct {
	Schema     int             `json:"schema"`
	Addons     []webAddon      `json:"addons"`
	Categories []StoreCategory `json:"categories,omitempty"`
}

type webAddon struct {
	ID       string `json:"id"`
	Version  string `json:"version,omitempty"`
	MinGerdr string `json:"minGerdr,omitempty"`
	URL      string `json:"url"` // absolute, or relative to the list
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
}

var sha256RE = regexp.MustCompile(`^[0-9a-f]{64}$`)

// isWeb: the address of a list. A repository named x.json on GitHub stays a repository.
func isWeb(source string) bool {
	u, err := url.Parse(source)
	return err == nil && safeURL(u) && u.Fragment == "" && strings.HasSuffix(u.Path, ".json") && u.Hostname() != "github.com"
}

// safeURL: https only, an add-on runs programs. Plain http from this computer itself, to try a store before it's out.
func safeURL(u *url.URL) bool {
	if u.Hostname() == "" || u.User != nil {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || ip != nil && ip.IsLoopback())
}

var webClient = &http.Client{Timeout: 5 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) > 8 || !safeURL(req.URL) {
		return errors.New("the store redirects to an address that isn't https")
	}
	return nil
}}

func webGet(ctx context.Context, u string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Cache-Control", "no-cache")
	resp, err := webClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("%s: %s", u, resp.Status)
	}
	return resp.Body, nil
}

func readWebStore(ctx context.Context, source string) (*webStore, error) {
	body, err := webGet(ctx, source)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	b, err := io.ReadAll(io.LimitReader(body, 1<<20+1))
	if err != nil {
		return nil, err
	}
	var s webStore
	if len(b) > 1<<20 || json.Unmarshal(b, &s) != nil || s.Schema < 1 {
		return nil, fmt.Errorf(i18n.S("%s 不是扩展商店的清单", "%s isn't an add-on store's list"), source)
	}
	if s.Schema > webStoreSchema {
		return nil, errors.New(i18n.S("这个商店需要更新的 Gerdr，请先更新", "This store needs a newer Gerdr: update it first"))
	}
	base, err := url.Parse(source)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var total int64
	for i := range s.Addons {
		a := &s.Addons[i]
		u, err := base.Parse(a.URL)
		total += a.Size
		if err != nil || a.URL == "" || !safeURL(u) || !validID(a.ID) || seen[a.ID] || !sha256RE.MatchString(a.SHA256) || a.Size <= 0 || total > maxStoreBytes {
			return nil, fmt.Errorf(i18n.S("商店清单里的 %q 无效（id、https 地址、sha256 或大小）", "The store's list has an invalid entry %q (id, https address, sha256 or size)"), a.ID)
		}
		seen[a.ID], a.URL = true, u.String()
	}
	return &s, nil
}

// tooOld: this Gerdr is older than min. A build that isn't a release of anything (0.1.0-dev) takes everything.
func tooOld(min string) bool {
	return min != "" && !strings.HasSuffix(version.Version, "-dev") && CompareVersions(version.Version, min) < 0
}

func needsGerdr(name, min string) error {
	return fmt.Errorf(i18n.S("%s 需要 Gerdr %s 或更新的版本", "%s needs Gerdr %s or newer"), name, min)
}

// partial: some of a store's add-ons couldn't be had, the rest is there. The store is used, and shows this.
type partial struct{ error }

// fetchWeb puts a web store's add-ons into dst, laid out like a repository's. have: what the last download (in old)
// was made from, by id; an add-on whose archive is the same is copied from there. One that can't be had keeps its old
// copy. Returns what dst was made from.
func fetchWeb(ctx context.Context, source, dst, old string, have map[string]string) (map[string]string, error) {
	s, err := readWebStore(ctx, source)
	if err != nil {
		return nil, err
	}
	got := map[string]string{}
	var bad []error
	for _, a := range s.Addons {
		to, from := filepath.Join(dst, a.ID), filepath.Join(old, a.ID)
		_, err := os.Stat(from)
		kept := err == nil
		if !kept || have[a.ID] != a.SHA256 {
			if err = fetchWebAddon(ctx, a, to); err == nil {
				got[a.ID] = a.SHA256
				continue
			}
			bad = append(bad, fmt.Errorf("%s: %w", a.ID, err))
			_ = os.RemoveAll(to)
		}
		if kept {
			if err := copyTree(from, to); err != nil {
				return nil, err
			}
			got[a.ID] = have[a.ID]
		}
	}
	if len(s.Categories) > 0 {
		b, _ := json.Marshal(map[string]any{"categories": s.Categories})
		if err := os.WriteFile(filepath.Join(dst, "store.json"), b, 0o644); err != nil {
			return nil, err
		}
	}
	if len(bad) > 0 {
		return got, partial{errors.Join(bad...)}
	}
	return got, nil
}

func fetchWebAddon(ctx context.Context, a webAddon, dst string) error {
	if tooOld(a.MinGerdr) {
		return needsGerdr(a.Version, a.MinGerdr)
	}
	body, err := webGet(ctx, a.URL)
	if err != nil {
		return err
	}
	defer body.Close()
	f, err := os.CreateTemp("", "gerdr-addon-*.tar.gz")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(body, a.Size+1))
	if err != nil {
		return err
	}
	// Checked before anything of it is unpacked
	if n != a.Size || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return errors.New(i18n.S("下载的文件和清单对不上（大小或 SHA-256）", "The download doesn't match the list (size or SHA-256)"))
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := unpack(f, dst); err != nil {
		return err
	}
	mf, err := readManifest(dst)
	if err != nil {
		return err
	}
	if mf == nil || mf.Version != a.Version {
		return errors.New(i18n.S("压缩包里 addon.json 的版本和清单不一致", "addon.json in the archive has another version than the list"))
	}
	return nil
}

// BuildWebStore writes a web store from a folder of add-ons (a store like any other): an archive of each and the list,
// with addresses relative to it. The same files always make the same archive, or every build would be an update for
// everyone.
func BuildWebStore(src, out string) ([]string, error) {
	list := scanStore(src)
	if len(list) == 0 {
		return nil, fmt.Errorf("%s: no add-ons (folders with an addon.json)", src)
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		return nil, err
	}
	s := webStore{Schema: webStoreSchema, Categories: readCatalog(src)}
	var files []string
	for _, a := range list {
		dir := filepath.Join(src, filepath.FromSlash(a.Path))
		mf, err := readManifest(dir)
		if err != nil {
			return nil, err
		}
		if a.Version == "" {
			return nil, fmt.Errorf("%s: addon.json needs a version", a.ID)
		}
		name := a.ID + "-" + a.Version + ".tar.gz"
		if url.PathEscape(name) != name {
			return nil, fmt.Errorf("%s: version %q can't be part of a file name", a.ID, a.Version)
		}
		sum, size, err := pack(dir, filepath.Join(out, name))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", a.ID, err)
		}
		s.Addons = append(s.Addons, webAddon{ID: a.ID, Version: a.Version, MinGerdr: mf.MinGerdr, URL: name, SHA256: sum, Size: size})
		files = append(files, name)
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return nil, err
	}
	// Last: a list never names an archive that isn't there
	return append(files, WebStoreFile), os.WriteFile(filepath.Join(out, WebStoreFile), append(b, '\n'), 0o644)
}

// pack: a folder as .tar.gz, its files at the top. Order, times, owners and modes come from nothing of this computer.
func pack(dir, out string) (sum string, size int64, err error) {
	var files []string
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
			return filepath.SkipDir
		}
		if d.Type().IsRegular() && d.Name() != ".DS_Store" {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return "", 0, err
	}
	sort.Strings(files)
	f, err := os.Create(out)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	gz := gzip.NewWriter(io.MultiWriter(f, h))
	tw := tar.NewWriter(gz)
	for _, p := range files {
		b, err := os.ReadFile(p)
		if err != nil {
			return "", 0, err
		}
		if len(b) > maxStoreFile {
			return "", 0, fmt.Errorf("%s is over %d MB", p, maxStoreFile>>20)
		}
		st, err := os.Stat(p)
		if err != nil {
			return "", 0, err
		}
		mode := int64(0o644)
		if st.Mode()&0o111 != 0 {
			mode = 0o755
		}
		rel, _ := filepath.Rel(dir, p)
		if err := tw.WriteHeader(&tar.Header{Name: path.Clean(filepath.ToSlash(rel)), Mode: mode, Size: int64(len(b)), Typeflag: tar.TypeReg, Format: tar.FormatPAX}); err != nil {
			return "", 0, err
		}
		if _, err := tw.Write(b); err != nil {
			return "", 0, err
		}
	}
	if err := errors.Join(tw.Close(), gz.Close()); err != nil {
		return "", 0, err
	}
	st, err := f.Stat()
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), st.Size(), nil
}
