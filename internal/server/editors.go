package server

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/gerdr-dev/gerdr/internal/auth"
)

// EditorInfo is an IDE installed on this machine, offered in a pane's directory menu.
type EditorInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type editorSpec struct {
	id       string
	name     string
	macApps  []string
	winPaths []string // relative to LOCALAPPDATA or ProgramFiles
	bins     []string
}

type resolvedEditor struct {
	spec   editorSpec
	macApp bool
	target string
}

var knownEditors = []editorSpec{
	{
		id:       "cursor",
		name:     "Cursor",
		macApps:  []string{"Cursor.app"},
		winPaths: []string{`Programs\cursor\Cursor.exe`},
		bins:     []string{"cursor"},
	},
	{
		id:       "vscode",
		name:     "VS Code",
		macApps:  []string{"Visual Studio Code.app"},
		winPaths: []string{`Programs\Microsoft VS Code\Code.exe`, `Microsoft VS Code\Code.exe`},
		bins:     []string{"code"},
	},
	{
		id:       "vscode-insiders",
		name:     "VS Code Insiders",
		macApps:  []string{"Visual Studio Code - Insiders.app"},
		winPaths: []string{`Programs\Microsoft VS Code Insiders\Code - Insiders.exe`},
		bins:     []string{"code-insiders"},
	},
	{
		id:      "antigravity",
		name:    "Antigravity",
		macApps: []string{"Antigravity.app"},
		bins:    []string{"antigravity"},
	},
	{
		id:       "windsurf",
		name:     "Windsurf",
		macApps:  []string{"Windsurf.app"},
		winPaths: []string{`Programs\Windsurf\Windsurf.exe`},
		bins:     []string{"windsurf"},
	},
	{
		id:      "zed",
		name:    "Zed",
		macApps: []string{"Zed.app"},
		bins:    []string{"zed"},
	},
	{
		id:       "trae",
		name:     "Trae",
		macApps:  []string{"Trae.app"},
		winPaths: []string{`Programs\Trae\Trae.exe`},
		bins:     []string{"trae"},
	},
	{
		id:      "goland",
		name:    "GoLand",
		macApps: []string{"GoLand.app"},
		bins:    []string{"goland"},
	},
	{
		id:      "webstorm",
		name:    "WebStorm",
		macApps: []string{"WebStorm.app"},
		bins:    []string{"webstorm"},
	},
	{
		id:      "idea",
		name:    "IntelliJ IDEA",
		macApps: []string{"IntelliJ IDEA.app", "IntelliJ IDEA Ultimate.app", "IntelliJ IDEA CE.app"},
		bins:    []string{"idea"},
	},
	{
		id:      "pycharm",
		name:    "PyCharm",
		macApps: []string{"PyCharm.app", "PyCharm Professional.app", "PyCharm CE.app"},
		bins:    []string{"pycharm"},
	},
	{
		id:      "rustrover",
		name:    "RustRover",
		macApps: []string{"RustRover.app"},
		bins:    []string{"rustrover"},
	},
	{
		id:      "xcode",
		name:    "Xcode",
		macApps: []string{"Xcode.app"},
	},
	{
		id:       "sublime",
		name:     "Sublime Text",
		macApps:  []string{"Sublime Text.app"},
		winPaths: []string{`Sublime Text\subl.exe`, `Sublime Text 3\subl.exe`},
		bins:     []string{"subl"},
	},
}

func resolveEditor(spec editorSpec, goos, home string, lookPath func(string) (string, error)) (resolvedEditor, bool) {
	switch goos {
	case "darwin":
		roots := []string{"/Applications"}
		if home != "" {
			roots = append(roots, filepath.Join(home, "Applications"), filepath.Join(home, "Applications", "JetBrains Toolbox"))
		}
		for _, app := range spec.macApps {
			for _, root := range roots {
				p := filepath.Join(root, app)
				if st, err := os.Stat(p); err == nil && st.IsDir() {
					return resolvedEditor{spec: spec, macApp: true, target: p}, true
				}
			}
		}
	case "windows":
		var roots []string
		for _, env := range []string{"LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"} {
			if v := os.Getenv(env); v != "" {
				roots = append(roots, v)
			}
		}
		for _, rel := range spec.winPaths {
			for _, root := range roots {
				p := filepath.Join(root, rel)
				if st, err := os.Stat(p); err == nil && !st.IsDir() {
					return resolvedEditor{spec: spec, target: p}, true
				}
			}
		}
	}
	for _, bin := range spec.bins {
		if p, err := lookPath(bin); err == nil && p != "" {
			return resolvedEditor{spec: spec, target: p}, true
		}
	}
	return resolvedEditor{}, false
}

func detectEditors() []resolvedEditor {
	home, _ := os.UserHomeDir()
	out := make([]resolvedEditor, 0, 4)
	for _, spec := range knownEditors {
		if r, ok := resolveEditor(spec, runtime.GOOS, home, exec.LookPath); ok {
			out = append(out, r)
		}
	}
	return out
}

// listEditors returns the IDEs installed on this machine. Empty for remote (phone/relay) clients, since launching a
// desktop window on another computer isn't useful there.
func (s *Server) listEditors(w http.ResponseWriter, r *http.Request) {
	if auth.FromRemote(r) {
		writeJSON(w, map[string]any{"editors": []EditorInfo{}})
		return
	}
	found := detectEditors()
	editors := make([]EditorInfo, 0, len(found))
	for _, e := range found {
		editors = append(editors, EditorInfo{ID: e.spec.id, Name: e.spec.name})
	}
	writeJSON(w, map[string]any{"editors": editors})
}

// openInEditor launches one of the detected IDEs on a local directory.
func (s *Server) openInEditor(w http.ResponseWriter, r *http.Request) {
	if auth.FromRemote(r) {
		httpError(w, http.StatusForbidden, "local only")
		return
	}
	var body struct {
		Editor string `json:"editor"`
		Path   string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpError(w, http.StatusBadRequest, "invalid json")
		return
	}
	p := strings.TrimSpace(body.Path)
	if p == "" || body.Editor == "" {
		httpError(w, http.StatusBadRequest, "editor and path required")
		return
	}
	home, _ := os.UserHomeDir()
	if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) || p == "~" {
		p = filepath.Join(home, strings.TrimPrefix(p, "~"))
	}
	p = filepath.Clean(p)
	st, err := os.Stat(p)
	if err != nil {
		code := http.StatusBadRequest
		if os.IsNotExist(err) {
			code = http.StatusNotFound
		}
		httpError(w, code, err.Error())
		return
	}
	if !st.IsDir() {
		httpError(w, http.StatusBadRequest, "not a directory")
		return
	}
	var chosen *resolvedEditor
	for _, spec := range knownEditors {
		if spec.id != body.Editor {
			continue
		}
		if r, ok := resolveEditor(spec, runtime.GOOS, home, exec.LookPath); ok {
			chosen = &r
		}
		break
	}
	if chosen == nil {
		httpError(w, http.StatusNotFound, "editor not found")
		return
	}
	var cmd *exec.Cmd
	if chosen.macApp {
		cmd = exec.Command("open", "-a", chosen.target, p)
	} else {
		cmd = exec.Command(chosen.target, p)
	}
	if err := cmd.Start(); err != nil {
		httpError(w, http.StatusInternalServerError, err.Error())
		return
	}
	go func() { _ = cmd.Wait() }()
	writeJSON(w, map[string]any{"ok": true})
}
