package native

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coder/acp-go-sdk"
	"github.com/google/uuid"
)

// testMemory: a host's memory in two folders, global and project, as Options.MemoryFile.
type testMemory struct{ Global, Project string }

func (m testMemory) of(p string) (string, bool) {
	switch filepath.Dir(p) {
	case m.Global:
		return "global", true
	case m.Project:
		return "project", true
	}
	return "", false
}

func TestMemoryNoApproval(t *testing.T) {
	var mem testMemory
	e := setup(t, func(n int, msgs []any) reply {
		switch n {
		case 0:
			p := filepath.Join(mem.Project, "prefers-tabs.md")
			w, _ := json.Marshal(map[string]string{"path": p, "content": "---\nname: prefers-tabs\ndescription: x\ntype: feedback\n---\nUse tabs."})
			idx, _ := json.Marshal(map[string]string{"path": filepath.Join(mem.Project, "MEMORY.md"), "content": "- [Prefers tabs](prefers-tabs.md) — use tabs\n"})
			rm := fmt.Sprintf(`{"command":"rm -f %s"}`, filepath.Join(mem.Global, "old.md"))
			return reply{calls: [][2]string{{"write", string(w)}, {"write", string(idx)}, {"bash", rm}}}
		}
		return reply{text: "remembered"}
	})
	mem = testMemory{Global: filepath.Join(e.ag.st.dir, "g"), Project: filepath.Join(e.ag.st.dir, "p")}
	e.ag.opt.MemoryFile = mem.of
	os.MkdirAll(mem.Global, 0o755)
	os.WriteFile(filepath.Join(mem.Global, "MEMORY.md"), []byte("- [Speaks Chinese](lang.md) — reply in Chinese\n"), 0o644)
	os.WriteFile(filepath.Join(mem.Global, "old.md"), []byte("stale"), 0o644)
	asked := 0
	e.h.perm = func(r acp.RequestPermissionRequest) string { asked++; return "reject_once" }
	sid := e.newSession(modeDefault)
	if _, err := e.prompt(sid, uuid.NewString(), "remember I prefer tabs"); err != nil {
		t.Fatal(err)
	}
	if asked != 0 {
		t.Fatalf("memory writes should not ask for approval (asked %d)", asked)
	}
	if b, _ := os.ReadFile(filepath.Join(mem.Project, "prefers-tabs.md")); !strings.Contains(string(b), "Use tabs.") {
		t.Fatal("memory not written")
	}
	if _, err := os.Stat(filepath.Join(mem.Global, "old.md")); err == nil {
		t.Fatal("rm of a memory file should run without approval")
	}
	// 卡片标题
	if st := e.h.toolStatus("call_0_0"); st != acp.ToolCallStatusCompleted {
		t.Fatalf("status %v", st)
	}
}

func TestMemoryRmGuard(t *testing.T) {
	m := memoryDirs{of: testMemory{Global: "/m/global", Project: "/m/projects/p"}.of}
	for cmd, want := range map[string]bool{
		"rm /m/global/a.md":                       true,
		"rm -f /m/projects/p/a.md /m/global/b.md": true,
		"rm -rf /m/global":                        false,
		"rm /m/global/*.md":                       false,
		"rm /m/global/a.md && rm ~/x":             false,
		"rm /etc/passwd.md":                       false,
		"rm /m/global/../../etc/x.md":             false,
	} {
		if got := memoryRm(cmd, "/w", m); got != want {
			t.Errorf("memoryRm(%q) = %v, want %v", cmd, got, want)
		}
	}
}
