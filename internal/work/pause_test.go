package work

import (
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	ev "github.com/gerdr-dev/gerdr/internal/events"
)

// A paused project's schedules don't come due and its triggers' events wait; on resume the events run (a
// conversation's changes folded into one run) and the overdue schedule runs once.
func TestPausedProjectHoldsRuns(t *testing.T) {
	pausePoll = 20 * time.Millisecond
	t.Cleanup(func() { pausePoll = 2 * time.Second })
	r, dir := newProject(t, map[string]string{"w.ts": `export async function on() { return 1 }`})
	var paused atomic.Bool
	paused.Store(true)
	r.Paused = func(project string) bool { return project == DefaultProject && paused.Load() }
	writeSchedule(t, dir, "tick", `{"fn":"w.on","every":"5m"}`)
	writeTrigger(t, dir, "s", `{"on":"gerdr/session.*","fn":"w.on"}`)
	for i, st := range []string{"running", "idle", "running", "idle"} {
		r.DispatchSession("", ev.Event{ID: fmt.Sprint(i), Source: SessionSource, Kind: "session." + st, Key: "s1"})
	}
	r.tickSchedules(time.Now())
	time.Sleep(200 * time.Millisecond)
	state := func() (sched *ScheduleRun, runs int) {
		l, _ := r.Schedules("")
		for _, s := range l {
			if s.ID == "tick" {
				sched = s.Last
			}
		}
		tl, _ := r.Triggers("")
		for _, x := range tl {
			if x.ID == "s" {
				runs = x.Runs
			}
		}
		return
	}
	if last, runs := state(); last != nil || runs != 0 {
		t.Fatalf("ran while paused: schedule %+v, trigger runs %d", last, runs)
	}
	paused.Store(false)
	r.tickSchedules(time.Now())
	for i := 0; i < 200; i++ {
		if last, runs := state(); last != nil && runs >= 1 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	if last, runs := state(); last == nil || !last.OK || runs != 1 {
		t.Fatalf("after resume: schedule %+v, trigger runs %d (want 1: the changes folded)", last, runs)
	}
}
