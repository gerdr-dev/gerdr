package work

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A run whose end reached its reader is dropped after keepReceived, not held for keepDone with its whole result.
func TestRunReceivedShortensKeep(t *testing.T) {
	var got []time.Duration
	rn := &Run{wake: make(chan struct{}), forget: func(d time.Duration) { got = append(got, d) }}
	rn.Received() // not ended yet: nothing to shorten
	if len(got) != 0 {
		t.Fatalf("forgot a running run: %v", got)
	}
	rn.push(Event{Type: "result", Data: map[string]any{"value": 1}}, true)
	if v, err := rn.Wait(context.Background()); err != nil || v != 1 {
		t.Fatalf("Wait = %v, %v", v, err)
	}
	rn.Received() // a second reader: once is enough
	if len(got) != 1 || got[0] != keepReceived {
		t.Fatalf("forget calls = %v, want [%v]", got, keepReceived)
	}
}

// A run that ends well without progress or logs leaves no file; one that says something or fails keeps its log.
func TestRunLogOnlyWhenSomethingToRead(t *testing.T) {
	r := New(t.TempDir(), nil)
	end := func(id string, evs []Event, err error) {
		report, finish := r.runLog("", id, "t."+id, nil)
		for _, e := range evs {
			report(e)
		}
		finish(err)
	}
	end("r1", nil, nil)
	end("r2", []Event{{Type: "log", Data: map[string]any{"message": "hi"}}}, nil)
	end("r3", nil, errors.New("bad thing"))
	end("r4", []Event{{Type: "progress", Data: 1}}, nil)

	if _, err := os.Stat(filepath.Join(r.logDir(""), "r1.jsonl")); !os.IsNotExist(err) {
		t.Errorf("a quiet run that ended well has a log file: %v", err)
	}
	for id, want := range map[string]string{"r2": "start,log,result", "r3": "start,error", "r4": "start,progress,result"} {
		lines, err := r.LogOf("", id)
		var kinds []string
		for _, l := range lines {
			kinds = append(kinds, l.Type)
		}
		if got := strings.Join(kinds, ","); err != nil || got != want {
			t.Errorf("log of %s = %s, %v; want %s", id, got, err, want)
		}
	}
	list, _ := r.Logs("", "", 0)
	if len(list) != 3 || list[0].ID != "r4" || list[1].Status != "error" || list[1].Message != "bad thing" {
		t.Errorf("Logs = %+v", list)
	}
}

// Pruning drops logs past logFiles, oldest first, and any older than logKeep.
func TestPruneLogsCapsCount(t *testing.T) {
	dir := t.TempDir()
	name := func(i int) string { return fmt.Sprintf("r%019d.jsonl", i) }
	n := logFiles + 3
	for i := range n {
		if err := os.WriteFile(filepath.Join(dir, name(i)), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-logKeep - time.Hour)
	if err := os.Chtimes(filepath.Join(dir, name(3)), old, old); err != nil { // within the cap, but too old
		t.Fatal(err)
	}
	(&Runner{}).pruneLogs(dir)
	for i, want := range map[int]bool{0: false, 2: false, 3: false, 4: true, n - 1: true} {
		if _, err := os.Stat(filepath.Join(dir, name(i))); (err == nil) != want {
			t.Errorf("%s kept = %v, want %v", name(i), err == nil, want)
		}
	}
	if ents, _ := os.ReadDir(dir); len(ents) != logFiles-1 {
		t.Errorf("%d logs left, want %d", len(ents), logFiles-1)
	}
}
