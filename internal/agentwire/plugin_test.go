package agentwire

import (
	"strings"
	"testing"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

func TestPluginMemoryFollowsSelection(t *testing.T) {
	m := ext.New(t.TempDir())
	if _, err := m.CreatePlugin("video", ""); err != nil {
		t.Fatal(err)
	}
	val := "Always preview at half resolution"
	if _, err := m.PluginFile("work", "video", "memory", "", &val); err != nil {
		t.Fatal(err)
	}
	prompt := SessionPrompt(m)
	for _, tc := range []struct {
		project, selected string
		want              bool
	}{{"work", "video", true}, {"work", "", false}, {"personal", "video", false}} {
		meta := acpx.Meta(map[string]any{ProjectKey: tc.project, ext.PluginTag: tc.selected})
		for range 2 {
			if text := prompt("", t.TempDir(), meta); strings.Contains(text, val) != tc.want {
				t.Fatal(text)
			}
		}
	}
}
