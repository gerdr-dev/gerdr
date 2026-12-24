package work

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/iconfile"
)

// A panel's icon can be a file beside its ui.json; the person's pick goes over it, and clearing the pick brings the
// panel's own back. A picture they picked is kept whole.
func TestPanelIconFile(t *testing.T) {
	r := New(t.TempDir(), nil)
	key, err := r.NewPanel("p", "board")
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := r.Dir(key)
	put := func(name, s string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, "ui", name), []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	icon := func() string {
		c, _ := r.UIConfig(key)
		s, _ := c["icon"].(string)
		return s
	}
	put("icon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>`)
	put("ui.json", `{"icon":"icon.svg","color":"red"}`)
	own := icon()
	if !strings.HasPrefix(own, "data:image/svg+xml;base64,") {
		t.Fatalf("own icon %q", own)
	}
	pic := "data:image/png;base64," + strings.Repeat("A", 5000)
	if err := r.SetUIPrefs(key, map[string]string{"icon": pic, "color": ""}); err != nil {
		t.Fatal(err)
	}
	if icon() != pic {
		t.Fatal("a picked picture was not kept")
	}
	if err := r.SetUIPrefs(key, map[string]string{"icon": "", "color": ""}); err != nil {
		t.Fatal(err)
	}
	if c, _ := r.UIConfig(key); icon() != own || c["color"] != "red" {
		t.Fatalf("back to the default: %.40q %v", icon(), c["color"])
	}

	// Files outside ui/, by path or by link, and pictures too big or unreadable: the default icon
	os.WriteFile(filepath.Join(dir, "secret.png"), []byte("x"), 0o644)
	_ = os.Symlink(filepath.Join(dir, "secret.png"), filepath.Join(dir, "ui", "link.png"))
	put("big.png", strings.Repeat("x", iconfile.MaxBytes+1))
	put("bare.svg", `<svg viewBox="0 0 24 24"/>`)
	for _, bad := range []string{"../secret.png", "link.png", "big.png", "bare.svg", "none.svg"} {
		put("ui.json", `{"icon":"`+bad+`"}`)
		if icon() != "" {
			t.Errorf("%s was used", bad)
		}
	}
	put("ui.json", `{"icon":"orbit"}`)
	if icon() != "orbit" {
		t.Error("a built-in icon changed")
	}
}
