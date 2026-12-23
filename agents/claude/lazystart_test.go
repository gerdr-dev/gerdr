package claude

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
)

// A lazy session has no process until it is spoken to (or warmed); a plain new one starts it ahead.
func TestLazyStart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script")
	}
	dir := t.TempDir()
	ran := filepath.Join(dir, "ran")
	bin := filepath.Join(dir, "claude")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\ntouch '"+ran+"'\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	a := New(slog.New(slog.NewTextHandler(io.Discard, nil)), Options{Bin: bin, Env: []string{"CLAUDE_CONFIG_DIR=" + dir}})
	defer a.Close()
	started := func(d time.Duration) bool {
		for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			if _, err := os.Stat(ran); err == nil {
				return true
			}
		}
		return false
	}
	res, err := a.NewSession(context.Background(), acp.NewSessionRequest{Cwd: dir, Meta: acpx.Meta(map[string]any{acpx.MetaLazyStart: true})})
	if err != nil || res.SessionId == "" {
		t.Fatal(res, err)
	}
	if started(500 * time.Millisecond) {
		t.Fatal("a lazy session started its process")
	}
	s, err := a.session(res.SessionId)
	if err != nil {
		t.Fatal(err)
	}
	_ = s.ensure(context.Background()) // what Prompt and MethodWarm do; the fake exits at once
	if !started(5 * time.Second) {
		t.Fatal("ensure didn't start it")
	}
	_ = os.Remove(ran)
	if _, err := a.NewSession(context.Background(), acp.NewSessionRequest{Cwd: dir}); err != nil {
		t.Fatal(err)
	}
	if !started(5 * time.Second) {
		t.Fatal("a plain new session should start ahead")
	}
}
