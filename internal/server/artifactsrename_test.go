package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/artifacts"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

// A panel renaming a thing's folder (ctx.artifacts.rename) takes the conversations working in it along: their cwd and
// artifacts folder point at the new path, not at the link left at the old one.
func TestArtifactsRenameMovesSessions(t *testing.T) {
	arts := t.TempDir()
	s := &Server{Artifacts: artifacts.New(func() string { return arts })}
	o := artifacts.Owner{Panel: "default/content", Task: "c1"}
	old := s.Artifacts.ForOwner("default", "default", o, "内容", "旧名字")
	if _, err := s.Artifacts.Ensure(old, o, "default"); err != nil {
		t.Fatal(err)
	}

	hdir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(hdir, "sessions"), 0o700)
	// The temp dir is under a symlink on macOS (/var → /private/var): a cwd is recorded resolved
	realOld := old
	if r, err := filepath.EvalSymlinks(filepath.Dir(old)); err == nil {
		realOld = filepath.Join(r, filepath.Base(old))
	}
	recs := []hub.Record{
		{ID: "w", Agent: "claude", Cwd: old, ArtifactsDir: old},
		{ID: "resolved", Agent: "claude", Cwd: realOld},
		{ID: "sub", Agent: "claude", Cwd: filepath.Join(old, "视频")},
		{ID: "x", Agent: "claude", Cwd: old + "x"},
	}
	b, _ := json.Marshal(recs)
	_ = os.WriteFile(filepath.Join(hdir, "sessions", "index.json"), b, 0o600)
	h, err := hub.New(hub.Options{Dir: hdir})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.Close)
	s.Hub = h

	to, err := workHost{s}.ArtifactsRename("default/content", "c1", "c1")
	if err != nil || to != filepath.Join(filepath.Dir(old), "c1") {
		t.Fatalf("rename = %q, %v", to, err)
	}
	rec := func(id string) hub.Record {
		x, _ := h.Session(id)
		return x.Record()
	}
	if r := rec("w"); r.Cwd != to || r.ArtifactsDir != to {
		t.Errorf("w: cwd %s, artifacts %s; want %s", r.Cwd, r.ArtifactsDir, to)
	}
	if r := rec("resolved"); r.Cwd != filepath.Join(filepath.Dir(realOld), "c1") {
		t.Errorf("resolved: cwd %s", r.Cwd)
	}
	if r := rec("sub"); r.Cwd != filepath.Join(to, "视频") {
		t.Errorf("sub: cwd %s", r.Cwd)
	}
	if r := rec("x"); r.Cwd != old+"x" {
		t.Errorf("a sibling with the same prefix moved: %s", r.Cwd)
	}
}
