package ext

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Each entry fails independently, so a missing executable doesn't disable the skills.
func parsePluginMCP(b []byte, id, root, data string) ([]MCPServer, []string) {
	var cfg struct {
		Schema  string                     `json:"$schema"`
		Servers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := strictJSON(b, &cfg); err != nil {
		return nil, []string{err.Error()}
	}
	if cfg.Schema != mcpSchema || cfg.Servers == nil {
		return nil, []string{fmt.Sprintf(i18n.S("mcp.json 需要 mcpServers 和 $schema %s", "mcp.json requires mcpServers and $schema %s"), mcpSchema)}
	}
	var servers []MCPServer
	var warnings []string
	for _, key := range slices.Sorted(maps.Keys(cfg.Servers)) {
		s, e := pluginServer(cfg.Servers[key], id, key, root, data)
		if e != nil {
			warnings = append(warnings, key+": "+e.Error())
			continue
		}
		servers = append(servers, s)
	}
	return servers, warnings
}

func pluginServer(raw []byte, id, key, root, data string) (MCPServer, error) {
	var kind struct{ Type string }
	var s MCPServer
	err := errors.New(i18n.S("不支持的 MCP 名称、类型或配置", "unsupported MCP name, transport or configuration"))
	if json.Unmarshal(raw, &kind) != nil || !ValidName(key) {
		return s, err
	}
	s.Name = "ap_" + strings.ReplaceAll(id, ".", "_") + "_" + key
	s.Enabled = true
	switch kind.Type {
	case "stdio":
		var v struct {
			Type, Command, Cwd string
			Args               []string
			Env                map[string]string
		}
		if strictJSON(raw, &v) != nil || v.Command == "" {
			return s, err
		}
		if strings.HasPrefix(v.Command, "./") {
			if !filepath.IsLocal(v.Command) {
				return s, err
			}
			v.Command = filepath.Join(root, v.Command)
			if st, e := os.Stat(v.Command); e != nil || !st.Mode().IsRegular() {
				return s, err
			}
		} else if strings.ContainsAny(v.Command, "/\\: \r\n\t") || !filepath.IsLocal(v.Command) {
			return s, err
		}
		exp := strings.NewReplacer("${PLUGIN_ROOT}", root, "${PLUGIN_DATA}", data)
		for i, a := range v.Args {
			v.Args[i] = exp.Replace(a)
		}
		for k, a := range v.Env {
			v.Env[k] = exp.Replace(a)
		}
		base, rel := root, v.Cwd
		switch {
		case rel == "":
			rel = "."
		case strings.HasPrefix(rel, "./"):
		case rel == "${PLUGIN_ROOT}" || strings.HasPrefix(rel, "${PLUGIN_ROOT}/"):
			rel = "." + strings.TrimPrefix(rel, "${PLUGIN_ROOT}")
		case rel == "${PLUGIN_DATA}" || strings.HasPrefix(rel, "${PLUGIN_DATA}/"):
			base = data
			rel = "." + strings.TrimPrefix(rel, "${PLUGIN_DATA}")
		default:
			return s, err
		}
		if !filepath.IsLocal(rel) {
			return s, err
		}
		cwd := filepath.Join(base, rel)
		// Neither Claude's config nor ACP carries a stdio cwd. A Gerdr child
		// changes directory and launches the executable without a shell.
		exe, e := os.Executable()
		if e != nil {
			return s, e
		}
		s.Type = "stdio"
		s.Command = exe
		s.Env = v.Env
		s.Args = append([]string{"plugin-exec", cwd, v.Command}, v.Args...)
	case "streamable-http", "sse":
		var v struct {
			Type, URL string
			Headers   map[string]string
		}
		if strictJSON(raw, &v) != nil {
			return s, err
		}
		u, e := url.Parse(v.URL)
		if e != nil || u.Hostname() == "" || u.User != nil || strings.Contains(v.URL, "#") {
			return s, err
		}
		if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())) {
			return s, err
		}
		seen := map[string]bool{}
		for k, v := range v.Headers {
			n := strings.ToLower(k)
			if seen[n] || k == "" || strings.ContainsAny(k, " \t\r\n:") || strings.ContainsAny(v, "\r\n") {
				return s, err
			}
			seen[n] = true
		}
		s.URL = v.URL
		s.Headers = v.Headers
		s.Type = "http"
		if kind.Type == "sse" {
			s.Type = "sse"
		}
	default:
		return s, err
	}
	return s, nil
}
