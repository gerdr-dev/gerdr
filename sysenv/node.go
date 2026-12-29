package sysenv

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/gerdr-dev/gerdr/internal/edition"
)

// LookCommand finds a command an add-on or a panel names, on PATH like exec.LookPath. When there is no `node` on this
// computer it is the Gerdr App: Electron run with ELECTRON_RUN_AS_NODE=1 is a plain Node, so add-ons written for Node
// work without the person installing it. env is what the command then needs (its children too: they start Node again
// through process.execPath). Only node, no npm / npx; the person's own Node always wins.
func LookCommand(name string) (path string, env []string, err error) {
	path, err = exec.LookPath(name)
	if err == nil || name != "node" {
		return path, nil, err
	}
	if app := findElectron(appResources()); app != "" {
		return app, []string{"ELECTRON_RUN_AS_NODE=1"}, nil
	}
	return "", nil, err
}

// appResources: where the App's resource directory may be, likeliest first. The backend often isn't in it: a
// downloaded update runs from the data directory, and the background service is started by launchd, not by the App.
func appResources() []string {
	dirs := []string{os.Getenv("GERDR_SHELL_RESOURCES")}
	if exe, err := os.Executable(); err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		dirs = append(dirs, filepath.Dir(exe))
	}
	if e := edition.Current(); e != nil {
		return append(dirs, filepath.Dir(e.Dir)) // its App's, never a Gerdr installed beside it
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		const in = "Applications/Gerdr.app/Contents/Resources"
		dirs = append(dirs, "/"+in, filepath.Join(home, in))
	case "windows":
		dirs = append(dirs, filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Gerdr", "resources"))
	}
	return dirs
}

// findElectron: the App's executable for the first of these directories that belongs to an Electron App. Checked by
// what Electron ships, not by name: an App from before the move to Electron would open a window instead.
func findElectron(resources []string) string {
	for _, res := range resources {
		if !filepath.IsAbs(res) {
			continue
		}
		root := filepath.Dir(res)
		app, mark := filepath.Join(root, edition.Name()+".exe"), filepath.Join(res, "app.asar")
		if runtime.GOOS != "windows" {
			app = filepath.Join(root, "MacOS", edition.Name())
			mark = filepath.Join(root, "Frameworks", "Electron Framework.framework")
		}
		if _, err := os.Stat(mark); err != nil {
			continue
		}
		if st, err := os.Stat(app); err == nil && !st.IsDir() {
			return app
		}
	}
	return ""
}
