package addons

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// An add-on whose service runs, in its folder and from a program in it, can be updated, removed and installed again.
// Windows is where that failed (nobody could update one there); the test says nothing elsewhere but that it still works.
func TestReplaceWhileRunning(t *testing.T) {
	if os.Getenv("ADDON_TEST_SERVICE") != "" {
		time.Sleep(time.Minute)
		return
	}
	m, folder := New(t.TempDir(), slog.Default()), t.TempDir()
	src := filepath.Join(folder, "svc")
	write := func(version string) {
		t.Helper()
		for f, s := range map[string]string{"addon.json": `{"name":"Svc","version":"` + version + `"}`, "lib/a.txt": version, "only-" + version: ""} {
			p := filepath.Join(src, filepath.FromSlash(f))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	write("1.0.0")
	self, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "svc.exe"), self, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := m.AddStore(context.Background(), folder)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.InstallFromStore(store, "svc", false); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(m.dir, "svc")
	run := func() {
		t.Helper()
		cmd := exec.Command(filepath.Join(dir, "svc.exe"), "-test.run=TestReplaceWhileRunning")
		cmd.Dir, cmd.Env = dir, append(os.Environ(), "ADDON_TEST_SERVICE=1")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	}
	run()

	write("2.0.0")
	_ = os.Remove(filepath.Join(src, "only-1.0.0"))
	if err := m.InstallFromStore(store, "svc", false); err != nil {
		t.Fatal("update:", err)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "lib", "a.txt")); string(b) != "2.0.0" {
		t.Fatalf("lib/a.txt: %q", b)
	}
	if _, err := os.Stat(filepath.Join(dir, "only-1.0.0")); err == nil {
		t.Fatal("a file of the old version stayed")
	}
	if got, want := hashDir(dir), m.readState().Installed["svc"].Hash; got != want {
		t.Fatalf("hash %s, recorded %s: the next update would take it for changed by hand", got, want)
	}

	run()
	if err := m.Uninstall("svc"); err != nil {
		t.Fatal("uninstall:", err)
	}
	if !isEmptyDir(dir) {
		t.Fatal("files left after uninstalling")
	}
	if err := m.InstallFromStore(store, "svc", false); err != nil {
		t.Fatal("install again:", err)
	}
}

func TestMoveFiles(t *testing.T) {
	from, to := filepath.Join(t.TempDir(), "a"), filepath.Join(t.TempDir(), "b")
	if err := os.MkdirAll(filepath.Join(from, "x", "y"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"1", "x/2", "x/y/3"} {
		if err := os.WriteFile(filepath.Join(from, filepath.FromSlash(f)), []byte(f), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := hashDir(from)
	if err := moveFiles(from, to); err != nil || hashDir(to) != h || !isEmptyDir(from) {
		t.Fatal(err, hashDir(to), h)
	}
}
