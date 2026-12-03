package agentwire

import (
	"strings"
	"testing"

	acp "github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

func TestExternalMCPFollowsSourceAndCapabilities(t *testing.T) {
	m := ext.New(t.TempDir())
	st := m.Settings()
	st.MCP = []ext.MCPServer{
		{Name: "local", Command: "srv", Env: map[string]string{"K": "v"}, Enabled: true},
		{Name: "web", Type: "http", URL: "https://x/mcp", Headers: map[string]string{"A": "b"}, Enabled: true},
		{Name: "off", Command: "nope"},
	}
	if err := m.Save(st); err != nil {
		t.Fatal(err)
	}
	// The default source is the agent's own: gerdr's servers stay out, as for claude / codex
	if got := ExternalMCP(m, nil, acp.McpCapabilities{Http: true}); len(got) != 0 {
		t.Fatalf("source agent: %+v", got)
	}
	st.MCPSource = ext.SourceBoth
	if err := m.Save(st); err != nil {
		t.Fatal(err)
	}
	got := ExternalMCP(m, nil, acp.McpCapabilities{})
	if len(got) != 1 || got[0].Stdio == nil || got[0].Stdio.Name != "local" || got[0].Stdio.Env[0].Value != "v" || got[0].Stdio.Args == nil {
		t.Fatalf("an agent without http gets only stdio: %+v", got)
	}
	got = ExternalMCP(m, nil, acp.McpCapabilities{Http: true})
	if len(got) != 2 || got[1].Http == nil || got[1].Http.Url != "https://x/mcp" || got[1].Http.Headers[0].Name != "A" {
		t.Fatalf("with http: %+v", got)
	}
	if ExternalMCP(nil, nil, acp.McpCapabilities{}) != nil {
		t.Fatal("no manager: nothing")
	}
}

func TestExternalPromptCarriesProjectAndHints(t *testing.T) {
	m := ext.New(t.TempDir())
	meta := acpx.Meta(map[string]any{ProjectKey: "lb", acpx.ArtifactsKey: "/tmp/task-x"})
	p := ExternalPrompt(m, "sid", t.TempDir(), meta, "ROLE")
	for _, want := range []string{acpx.ProgressHint, acpx.GUIHint, `Gerdr project "lb"`, "/tmp/task-x", "# Skills", "ROLE"} {
		if !strings.Contains(p, want) {
			t.Errorf("missing %q", want)
		}
	}
}
