package work

import (
	"context"
	"time"
)

// A paused project (the rail's "Pause", `gerdr project pause`): none of its Works' automation runs, so nothing wakes an
// agent there and spends tokens while the person is away — a board's secretary handed the messages that came in,
// workers woken when their wait_for timed out, conversations compacted on a schedule. All of that is panel code run by
// schedules, triggers and streams, so holding those holds every wake at its source, where the panel's own bookkeeping
// still makes sense afterwards: held, not dropped.
//
//   - schedules don't come due; on resume each runs once (a missed run is caught up once, as after sleep)
//   - a trigger's queued events wait, in order, and run on resume (a conversation's changes keep folding into one run)
//   - a stream's `on` waits; what came meanwhile is one run with the latest message
//
// What the person does by hand still runs: a function the panel's page calls, "run now", `gerdr panel run`. Held events
// live in memory, like the queue they wait in: a restart while paused drops them (the panel's schedules catch up).
// The server holds the wakes that don't go through a panel (reports, event watches, `gerdr wait`): server/pause.go.

// pausePoll: how often a held run looks whether its project was resumed (a var for tests).
var pausePoll = 2 * time.Second

// paused: is the project of this Work (a project's or one of its panels') paused?
func (r *Runner) paused(key string) bool {
	if r.Paused == nil {
		return false
	}
	project, _ := SplitKey(r.Canon(key))
	return r.Paused(project)
}

// holdWhilePaused returns once key's project isn't paused (at once when it isn't); false when ctx ended first.
func (r *Runner) holdWhilePaused(ctx context.Context, key string) bool {
	for r.paused(key) {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(pausePoll):
		}
	}
	return true
}
