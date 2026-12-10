package chromeext

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

// background.js writes its own version instead of reading the manifest's, so Gerdr can tell when Chrome runs an old
// service worker under a new manifest (Conn.Files). That only works while the two are bumped together.
func TestExtensionVersionMatchesManifest(t *testing.T) {
	raw, err := os.ReadFile("../../browser-extension/extension/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	js, err := os.ReadFile("../../browser-extension/extension/background.js")
	if err != nil {
		t.Fatal(err)
	}
	got := regexp.MustCompile(`(?m)^const VERSION = '([^']+)'`).FindSubmatch(js)
	if got == nil {
		t.Fatal("background.js: no `const VERSION = '…'` line")
	}
	if string(got[1]) != m.Version {
		t.Fatalf("background.js VERSION %s, manifest.json %s: bump both", got[1], m.Version)
	}
}
