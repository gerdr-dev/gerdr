package sysenv

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestLookCommandFallsBackToTheApp(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the App's layout on macOS")
	}
	contents := filepath.Join(t.TempDir(), "Gerdr.app", "Contents")
	res, app := filepath.Join(contents, "Resources"), filepath.Join(contents, "MacOS", "Gerdr")
	for _, d := range []string{res, filepath.Dir(app)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(app, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := findElectron([]string{"", res}); got != "" {
		t.Fatalf("an App that isn't Electron: %s", got)
	}
	if err := os.MkdirAll(filepath.Join(contents, "Frameworks", "Electron Framework.framework"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GERDR_SHELL_RESOURCES", res)
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	if path, env, err := LookCommand("node"); err != nil || path != app || len(env) != 1 || env[0] != "ELECTRON_RUN_AS_NODE=1" {
		t.Fatal(path, env, err)
	}
	if _, _, err := LookCommand("npm"); err == nil {
		t.Fatal("only node comes from the App")
	}
	own := filepath.Join(bin, "node")
	if err := os.WriteFile(own, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	if path, env, err := LookCommand("node"); err != nil || path != own || env != nil {
		t.Fatal("the person's own Node wins:", path, env, err)
	}
}
