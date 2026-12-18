package events

import (
	"context"
	"encoding/json"
	"sync"
	"time"
)

// Receipts: how the add-ons that deliver an event took it. An event is fire-and-forget — a panel's reply goes out
// as an event, an add-on's service posts it to Slack — so the sender used to show "sent" the moment it emitted, and a
// post that failed on a slow network (or went out minutes late) looked sent all the same (2026-12-18: two requests to
// a channel, one lost, one late enough that the agent posted it again by hand). A service whose addon.json says
// "receipts": true answers every event it gets with {"type":"handled","event":"<id>","error"?,"data"?}; whoever
// sent the event may wait for that (ctx.events.reply's wait, `gerdr event emit --wait`).
//
// Only an event a receipt-giving service took is waited on: nobody else answers, so the wait would only time out.
// Kept in memory: a receipt is about something that just happened, and a restart ends the services that give them.

// Receipt states.
const (
	ReceiptNone    = "none"    // no service that answers took it: delivered as before, nothing to wait for
	ReceiptPending = "pending" // taken, not answered yet
	ReceiptDone    = "done"    // every service that took it answered without an error
	ReceiptFailed  = "failed"  // one answered with an error
	ReceiptTimeout = "timeout" // the wait ended before the answer (it may still come: Receipt again later)
)

// Receipt is how an event went.
type Receipt struct {
	State string          `json:"state"`
	Error string          `json:"error,omitempty"`
	By    string          `json:"by,omitempty"`   // the add-on that answered (the one that failed, when one did)
	Data  json.RawMessage `json:"data,omitempty"` // what it said about it (slack-me: the message's link)
}

// receiptKeep: how long an answer is kept after its event, for a sender that looks again after its wait ended.
const receiptKeep = time.Hour

type receipt struct {
	at      time.Time
	waiting map[string]bool // services that took it and haven't answered
	got     Receipt         // State pending until settled
	settled chan struct{}
}

type receipts struct {
	mu sync.Mutex
	m  map[string]*receipt
}

func (r *receipts) get(id string, now time.Time) *receipt {
	if r.m == nil {
		r.m = map[string]*receipt{}
	}
	x := r.m[id]
	if x == nil {
		x = &receipt{at: now, waiting: map[string]bool{}, got: Receipt{State: ReceiptPending}, settled: make(chan struct{})}
		r.m[id] = x
		for k, y := range r.m {
			if now.Sub(y.at) > receiptKeep {
				delete(r.m, k)
			}
		}
	}
	return x
}

// Expect: these services (add-on ids) took event id and will answer it. Called before the event reaches them, so an
// answer can't come first.
func (s *Store) Expect(id string, by []string) {
	if id == "" || len(by) == 0 {
		return
	}
	s.rc.mu.Lock()
	defer s.rc.mu.Unlock()
	x := s.rc.get(id, s.now())
	for _, b := range by {
		x.waiting[b] = true
	}
}

// Handled: service by answered event id (errText "" = it went fine). Settled once every service that took it has
// answered, or at the first error. An answer to an event nobody expects (not taken, or long gone) is dropped.
func (s *Store) Handled(id, by, errText string, data json.RawMessage) {
	s.rc.mu.Lock()
	defer s.rc.mu.Unlock()
	x := s.rc.m[id]
	if x == nil || !x.waiting[by] || x.got.State != ReceiptPending {
		return
	}
	delete(x.waiting, by)
	switch {
	case errText != "":
		x.got = Receipt{State: ReceiptFailed, Error: errText, By: by, Data: data}
	case len(x.waiting) == 0:
		x.got = Receipt{State: ReceiptDone, By: by, Data: data}
	default:
		return
	}
	close(x.settled)
}

// Receipt: how event id went so far, without waiting (none: no service that answers took it, or it's over an hour old).
func (s *Store) Receipt(id string) Receipt {
	s.rc.mu.Lock()
	defer s.rc.mu.Unlock()
	if x := s.rc.m[id]; x != nil {
		return x.got
	}
	return Receipt{State: ReceiptNone}
}

// AwaitReceipt waits up to timeout for event id's answer. none at once when nobody will answer; timeout (or the
// context's end) leaves it pending, to look at again with Receipt.
func (s *Store) AwaitReceipt(ctx context.Context, id string, timeout time.Duration) Receipt {
	s.rc.mu.Lock()
	x := s.rc.m[id]
	s.rc.mu.Unlock()
	if x == nil {
		return Receipt{State: ReceiptNone}
	}
	t := time.NewTimer(timeout)
	defer t.Stop()
	select {
	case <-x.settled:
	case <-t.C:
	case <-ctx.Done():
	}
	s.rc.mu.Lock()
	defer s.rc.mu.Unlock()
	if x.got.State == ReceiptPending {
		return Receipt{State: ReceiptTimeout}
	}
	return x.got
}
