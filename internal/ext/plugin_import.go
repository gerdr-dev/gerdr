package ext

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

const (
	maxSkillFile   = 1 << 20
	maxSkillBundle = 16 << 20
	maxSkillZip    = 32 << 20
)

type skillSource struct {
	url    string
	github bool
	folder string // path in the repository, empty at the root
	slug   string // skills.sh identifies a skill by name rather than by path
}

var pluginSeparators = regexp.MustCompile(`[-_]+`)
var githubPart = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]*$`)

func parseSkillSource(raw string) (skillSource, error) {
	bad := errors.New(i18n.S("请粘贴公开 GitHub Skill 目录、skills.sh 页面或 HTTPS SKILL.md 直链", "Paste a public GitHub skill folder, a skills.sh page or a direct HTTPS SKILL.md link"))
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Port() != "" && u.Port() != "443" {
		return skillSource{}, bad
	}
	name := strings.Trim(u.Path, "/")
	if !fs.ValidPath(name) || strings.ContainsAny(name, "\\\x00") {
		return skillSource{}, bad
	}
	parts := strings.Split(name, "/")
	host := strings.ToLower(u.Hostname())
	if host != "github.com" && host != "www.github.com" && host != "raw.githubusercontent.com" && host != "skills.sh" {
		if path.Base(name) != "SKILL.md" {
			return skillSource{}, bad
		}
		u.Fragment = ""
		return skillSource{url: u.String()}, nil
	}
	if len(parts) < 2 || !githubPart.MatchString(parts[0]) || !githubPart.MatchString(parts[1]) {
		return skillSource{}, bad
	}
	src := skillSource{github: true}
	ref := "HEAD"
	switch {
	case host == "skills.sh":
		if len(parts) != 3 || !ValidName(parts[2]) {
			return skillSource{}, bad
		}
		src.slug = parts[2]
	case host == "raw.githubusercontent.com":
		if len(parts) < 4 || path.Base(name) != "SKILL.md" {
			return skillSource{}, bad
		}
		rest := parts[2:]
		if len(rest) >= 4 && rest[0] == "refs" && (rest[1] == "heads" || rest[1] == "tags") {
			rest = rest[2:]
		}
		ref = rest[0]
		src.folder = strings.Join(rest[1:len(rest)-1], "/")
	case len(parts) == 2:
	case len(parts) >= 4 && parts[2] == "tree":
		ref = parts[3]
		src.folder = strings.Join(parts[4:], "/")
	case len(parts) >= 5 && (parts[2] == "blob" || parts[2] == "raw") && path.Base(name) == "SKILL.md":
		ref = parts[3]
		src.folder = strings.Join(parts[4:len(parts)-1], "/")
	default:
		return skillSource{}, bad
	}
	if !githubPart.MatchString(ref) {
		return skillSource{}, bad
	}
	src.url = fmt.Sprintf("https://codeload.github.com/%s/%s/zip/%s", parts[0], strings.TrimSuffix(parts[1], ".git"), ref)
	return src, nil
}

// Check the resolved socket address so a direct link cannot point Gerdr at a local service.
func publicSkillAddress(_, address string, _ syscall.RawConn) error {
	a, err := netip.ParseAddrPort(address)
	ip := a.Addr().Unmap()
	if err != nil || !ip.IsGlobalUnicast() || ip.IsPrivate() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip) {
		return errors.New(i18n.S("只支持公网 Skill 链接", "Only public skill links are supported"))
	}
	return nil
}

func (m *Manager) ImportSkillPlugin(ctx context.Context, link, id string) (Plugin, error) {
	src, err := parseSkillSource(link)
	if err != nil {
		return Plugin{}, err
	}
	client := http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if !src.github {
		dial := net.Dialer{Timeout: 10 * time.Second, Control: publicSkillAddress}
		client.Transport = &http.Transport{DialContext: dial.DialContext, DisableKeepAlives: true}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src.url, nil)
	if err != nil {
		return Plugin{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return Plugin{}, errors.New(i18n.S("无法下载 Skill，请检查公开链接和网络", "Could not download skill. Check the public link and network."))
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Plugin{}, fmt.Errorf(i18n.S("下载 Skill 失败 (HTTP %d)，请检查链接是否公开且可直接访问", "Skill download failed (HTTP %d). Check that the link is public and direct."), resp.StatusCode)
	}
	return m.importSkill(src, resp.Body, id)
}

func skillTooLarge() error {
	return errors.New(i18n.S("Skill 文件超过 1 MB、目录超过 16 MB 或 512 个文件，或仓库压缩包超过 32 MB", "Skill exceeds 1 MiB for SKILL.md, 16 MiB or 512 files for a skill, or 32 MiB for the repository archive"))
}

func (m *Manager) importSkill(src skillSource, body io.Reader, id string) (Plugin, error) {
	tmp, err := os.MkdirTemp("", "gerdr-skill-")
	if err != nil {
		return Plugin{}, err
	}
	defer os.RemoveAll(tmp)
	dir := filepath.Join(tmp, "source")
	if err = os.Mkdir(dir, 0700); err != nil {
		return Plugin{}, err
	}
	file := filepath.Join(dir, "SKILL.md")
	if src.github {
		if err = src.extract(body, dir); err != nil {
			return Plugin{}, err
		}
	} else {
		b, e := io.ReadAll(io.LimitReader(body, maxSkillFile+1))
		if e != nil {
			return Plugin{}, e
		}
		if len(b) > maxSkillFile {
			return Plugin{}, skillTooLarge()
		}
		if err = os.WriteFile(file, b, 0600); err != nil {
			return Plugin{}, err
		}
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return Plugin{}, err
	}
	name, desc := Frontmatter(string(b))
	if !utf8.Valid(b) || !ValidName(name) || strings.TrimSpace(desc) == "" || bytes.IndexByte(b, 0) >= 0 {
		return Plugin{}, errors.New(i18n.S("SKILL.md 必须包含有效的 name 和 description", "SKILL.md must contain a valid name and description"))
	}
	if src.slug != "" && !strings.EqualFold(name, src.slug) {
		return Plugin{}, errors.New(i18n.S("Skill 名称与链接不符，请使用 GitHub 目录链接", "Skill name does not match the link. Use the GitHub folder URL."))
	}
	if id == "" {
		id = strings.TrimRight(pluginSeparators.ReplaceAllString(strings.ToLower(name), "-"), "-")
	}
	// Removing a plugin keeps its defaults. A link must never silently reactivate one.
	cfg, err := os.ReadFile(filepath.Join(m.dir, "config.json"))
	if err != nil && !os.IsNotExist(err) {
		return Plugin{}, err
	}
	for _, choices := range ReadPluginDefaults(cfg) {
		if slices.Contains(choices, id) {
			return Plugin{}, fmt.Errorf(i18n.S("已有设置默认启用 %s，请换一个插件 ID", "A default already enables %s. Choose another plugin ID."), id)
		}
	}
	return m.createPlugin(id, desc, dir, name)
}

// Inspect the archive index first. Only the selected skill is written to disk.
// A repository with several skills needs an explicit folder or a skills.sh slug.
func (src skillSource) extract(body io.Reader, dir string) error {
	f, err := os.CreateTemp("", "gerdr-skill-*.zip")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	size, err := io.Copy(f, io.LimitReader(body, maxSkillZip+1))
	if err != nil {
		return err
	}
	if size > maxSkillZip {
		return skillTooLarge()
	}
	z, err := zip.NewReader(f, size)
	if err != nil {
		return errors.New(i18n.S("无法读取 GitHub 仓库压缩包", "Invalid GitHub repository archive"))
	}
	var candidates []string
	var root string
	for _, entry := range z.File {
		_, rel, ok := strings.Cut(entry.Name, "/")
		if !ok || path.Base(rel) != "SKILL.md" || !fs.ValidPath(rel) {
			continue
		}
		parent := strings.TrimSuffix(strings.TrimSuffix(rel, "SKILL.md"), "/")
		if src.slug != "" {
			if parent == "" {
				root = strings.TrimSuffix(entry.Name, "SKILL.md")
				continue
			}
			if path.Base(parent) != src.slug {
				continue
			}
		} else if parent != src.folder {
			continue
		}
		candidates = append(candidates, strings.TrimSuffix(entry.Name, "SKILL.md"))
	}
	if len(candidates) == 0 && root != "" {
		candidates = append(candidates, root)
	}
	if len(candidates) != 1 {
		return errors.New(i18n.S("无法确定单个 Skill，请链接到包含 SKILL.md 的具体目录", "Link to one specific folder containing SKILL.md"))
	}
	var total uint64
	count := 0
	for _, entry := range z.File {
		rel, ok := strings.CutPrefix(entry.Name, candidates[0])
		if !ok || entry.FileInfo().IsDir() {
			continue
		}
		local, err := filepath.Localize(rel)
		if err != nil || strings.ContainsAny(rel, "\\:") || !entry.Mode().IsRegular() || (path.Base(rel) == "SKILL.md" && rel != "SKILL.md") {
			return errors.New(i18n.S("Skill 包含不安全路径、链接或嵌套 Skill", "Skill contains an unsafe path, link or nested skill"))
		}
		count++
		if count > 512 || entry.UncompressedSize64 > maxSkillBundle-total || rel == "SKILL.md" && entry.UncompressedSize64 > maxSkillFile {
			return skillTooLarge()
		}
		total += entry.UncompressedSize64
		dst := filepath.Join(dir, local)
		if err = os.MkdirAll(filepath.Dir(dst), 0700); err != nil {
			return err
		}
		if err = extractSkillFile(entry, dst); err != nil {
			return err
		}
	}
	return nil
}

func extractSkillFile(entry *zip.File, dst string) error {
	in, err := entry.Open()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600|entry.Mode().Perm()&0100)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	closeErr := out.Close()
	if err != nil {
		return err
	}
	return closeErr
}
