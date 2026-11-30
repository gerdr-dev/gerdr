package server

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/config"
)

func pauseLayout(paused bool) string {
	p := ""
	if paused {
		p = `,"paused":true`
	}
	return `{"version":1,"active":"w1","spaces":[{"id":"default","name":"default"},{"id":"lb","name":"lb"` + p + `}],
"workspaces":[{"id":"w1","name":"a","tabs":[{"id":"t1","root":{"type":"pane","id":"p1","sessionId":"w2"}}]},
{"id":"w2","name":"b","space":"lb","tabs":[{"id":"t2","root":{"type":"pane","id":"p2","sessionId":"boss"}}]}]}`
}

// Messages Gerdr sends a session of a paused project are held, and go on resume joined per sender, in order;
// another project's sessions aren't held.
func TestPausedProjectHoldsMessages(t *testing.T) {
	layout := config.NewStore(filepath.Join(t.TempDir(), "layout.json"), `null`)
	if err := layout.Set([]byte(pauseLayout(true))); err != nil {
		t.Fatal(err)
	}
	s := &Server{Hub: reportHub(t), Layout: layout}
	var got []sent
	s.held.send = func(id, text, from string) error {
		got = append(got, sent{id, text, from})
		return nil
	}
	if !s.spacePaused("lb") || s.spacePaused("") || !s.sessionPaused("boss") || s.sessionPaused("w2") {
		t.Fatal("wrong paused state")
	}
	for _, m := range []sent{{"boss", "a", "w1"}, {"boss", "b", "w1"}, {"w2", "now", ""}, {"boss", "c", ""}} {
		if err := s.sendAuto(m.target, m.text, m.from); err != nil {
			t.Fatal(err)
		}
	}
	if want := []sent{{"w2", "now", ""}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("while paused sent %+v, want %+v", got, want)
	}
	s.releaseNow()
	if len(got) != 1 {
		t.Fatalf("released while still paused: %+v", got)
	}
	if err := layout.Set([]byte(pauseLayout(false))); err != nil {
		t.Fatal(err)
	}
	s.releaseNow()
	want := []sent{{"w2", "now", ""}, {"boss", "a\n\n---\n\nb", "w1"}, {"boss", "c", ""}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("after resume sent %+v, want %+v", got, want)
	}
	s.releaseNow()
	if len(got) != 3 {
		t.Fatal("delivered twice")
	}
}

func TestProjectPauseOp(t *testing.T) {
	out, res, err := ApplyLayout([]byte(pauseLayout(false)), nil, "", "", "project.pause", LayoutParams{ID: "lb"})
	if err != nil || !PausedSpaces(out)["lb"] {
		t.Fatalf("pause: %v %s", err, out)
	}
	if v := res.(node)["project"].(node); v["paused"] != true {
		t.Fatalf("view %+v", v)
	}
	out, _, err = ApplyLayout(out, nil, "", "", "project.resume", LayoutParams{ID: "lb"})
	if err != nil || len(PausedSpaces(out)) != 0 {
		t.Fatalf("resume: %v %s", err, out)
	}
	if _, _, err := ApplyLayout(out, nil, "", "", "project.pause", LayoutParams{ID: "nope"}); err == nil {
		t.Fatal("paused a project that isn't there")
	}
}
