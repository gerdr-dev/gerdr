package addons

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/sysenv"
)

// What `sample-tool` is for an agent: the edition's copy when the person's is of another version, theirs when it
// fits, and always theirs in Gerdr itself.
func TestEditionPinsItsCommand(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fixture CLI uses /bin/sh")
	}
	root, own, ed := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PATH", own+string(os.PathListSeparator)+os.Getenv("PATH"))
	put := func(dir, version string) {
		t.Helper()
		write(t, filepath.Join(dir, "sample-tool"), "#!/bin/sh\necho 'sample-tool "+version+"'\n")
		if err := os.Chmod(filepath.Join(dir, "sample-tool"), 0755); err != nil {
			t.Fatal(err)
		}
	}
	put(filepath.Join(ed, "bin"), "1.2.0")
	raw, err := json.Marshal(Manifest{Name: "demo", Version: "1", CommandDependencies: map[string]CommandSpec{"sample-tool": {
		Min: "1.2.0", Before: "1.3.0",
		Assets: map[string]CommandAsset{"plan9-arm": {URL: "https://example.org/a.zip", SHA256: strings.Repeat("0", 64), Member: "a", BinarySHA256: strings.Repeat("0", 64)}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	m := New(root, nil)
	write(t, filepath.Join(m.dir, "demo", "addon.json"), string(raw))
	sysenv.SetGerdrContext(root)
	defer sysenv.SetCommandDir("demo/sample-tool", "")
	defer edition.Set(nil)

	first := func() string {
		t.Helper()
		m.PinCommands(t.Context())
		for _, kv := range sysenv.ChildEnv() {
			if path, ok := strings.CutPrefix(kv, "PATH="); ok {
				for _, d := range filepath.SplitList(path) {
					if sysenv.ExecAt(filepath.Join(d, "sample-tool")) != "" {
						return d
					}
				}
			}
		}
		return ""
	}
	put(own, "1.4.0")
	edition.Set(nil)
	if got := first(); got != own {
		t.Fatalf("Gerdr itself: %s", got)
	}
	edition.Set(&edition.Edition{Dir: ed, DefaultPanels: []string{"other/one"}})
	if got := first(); got != own {
		t.Fatalf("an add-on that isn't the edition's: %s", got)
	}
	edition.Set(&edition.Edition{Dir: ed, DefaultPanels: []string{"demo/one"}})
	if got := first(); got != filepath.Join(ed, "bin") {
		t.Fatalf("the person's copy is too new, got %s", got)
	}
	put(own, "1.2.5")
	if got := first(); got != own {
		t.Fatalf("the person's copy fits, got %s", got)
	}
}
