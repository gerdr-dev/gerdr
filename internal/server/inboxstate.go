package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/awake"
)

// The inbox's state, one for every device (ui/src/lib/inbox.ts). One person uses all of them, so what was dealt with
// on the phone is dealt with on the desktop too. It used to live in each page's localStorage: a conversation that
// failed while no page was open never reached any inbox, and an item ×'d on one device stayed on the others.
//
//   - events: what only the server sees happen, kept until ×'d: a session that went from running / waiting to error
//     (onSession in appwatch.go) and this computer's battery running low (inboxBatteryLoop). A session failing the same
//     way again is one event, the latest, with how many times (mergeInboxErrors).
//   - gone: ids ×'d whose source still lists them (a request still pending, a panel's item the panel keeps), so the
//     next fetch doesn't bring them back.
//   - quiet: ids that came in while a device was looking at their conversation: listed, but no red dot.
//   - seenAt: when the inbox was last opened on any device. The red dot is an item newer than that, not quiet.
//
// Approvals / questions (GET /api/pending) and panels' items (inbox.go) stay where they are; pages put the list
// together. On disk as <dir>/inbox-state.json; to pages as GET /api/inbox/state and an "inbox_state" message.

const (
	inboxEventsMax = 100
	inboxIDsMax    = 500
)

type inboxEvent struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"` // error | battery
	At      int64  `json:"at"`
	Session string `json:"session,omitempty"`
	Title   string `json:"title,omitempty"` // the session's name when it happened; pages show the current one
	Body    string `json:"body,omitempty"`
	Percent int    `json:"percent,omitempty"` // battery: the level, shown in the page's language
	Count   int    `json:"count,omitempty"`   // error: how many times it happened, missing = once
}

type inboxStateData struct {
	Events []inboxEvent `json:"events"`
	Gone   []string     `json:"gone"`
	Quiet  []string     `json:"quiet"`
	SeenAt int64        `json:"seenAt"`
	// Low battery fires once per discharge: armed again once plugged in or back above the line
	BatFired bool `json:"batFired,omitempty"`
}

type inboxState struct {
	mu     sync.Mutex
	loaded bool
	d      inboxStateData
	once   sync.Once
}

func (s *Server) inboxStatePath() string { return filepath.Join(s.Dir, "inbox-state.json") }

func (s *Server) inboxStateLoadLocked() {
	st := &s.inboxSt
	if st.loaded {
		return
	}
	st.loaded = true
	if s.Dir != "" {
		if data, err := os.ReadFile(s.inboxStatePath()); err == nil {
			_ = json.Unmarshal(data, &st.d)
		}
	}
	st.d.Events = mergeInboxErrors(st.d.Events) // kept one by one before they were merged
	if st.d.Gone == nil {
		st.d.Gone = []string{}
	}
	if st.d.Quiet == nil {
		st.d.Quiet = []string{}
	}
}

// inboxStateChangedLocked saves and tells every page. Broadcast under the lock, so frames go out in the order the
// changes were made (pages apply each frame whole).
func (s *Server) inboxStateChangedLocked() {
	st := &s.inboxSt
	if s.Dir != "" {
		if data, err := json.Marshal(st.d); err == nil {
			tmp := s.inboxStatePath() + ".tmp"
			if os.WriteFile(tmp, data, 0o600) == nil {
				_ = os.Rename(tmp, s.inboxStatePath())
			}
		}
	}
	if s.Hub != nil {
		s.Hub.Broadcast("inbox_state", s.inboxStateCopyLocked()) // a copy: subscribers encode it later
	}
}

func (s *Server) inboxStateCopyLocked() inboxStateData {
	d := s.inboxSt.d
	d.Events = slices.Clone(d.Events)
	d.Gone = slices.Clone(d.Gone)
	d.Quiet = slices.Clone(d.Quiet)
	return d
}

// InboxState: a copy of the state as pages get it.
func (s *Server) InboxState() inboxStateData {
	s.inboxSt.mu.Lock()
	defer s.inboxSt.mu.Unlock()
	s.inboxStateLoadLocked()
	return s.inboxStateCopyLocked()
}

// addInboxEvent: newest first, at most inboxEventsMax. quiet: nobody needs to be pointed at it (do not disturb).
func (s *Server) addInboxEvent(ev inboxEvent, quiet bool) {
	st := &s.inboxSt
	st.mu.Lock()
	defer st.mu.Unlock()
	s.inboxStateLoadLocked()
	st.d.Events = mergeInboxErrors(append([]inboxEvent{ev}, st.d.Events...))
	if len(st.d.Events) > inboxEventsMax {
		st.d.Events = st.d.Events[:inboxEventsMax]
	}
	if quiet {
		st.d.Quiet = addIDs(st.d.Quiet, []string{ev.ID})
	}
	s.inboxStateChangedLocked()
}

// mergeInboxErrors: of a session's failures with the same words only the newest stays, counting the others (events are
// newest first). An agent out of quota that messages keep waking failed 70 times in a day: that buried the inbox and
// pushed other sessions' failures out of the events kept. The newest keeps its own id, so it notifies as any failure.
func mergeInboxErrors(events []inboxEvent) []inboxEvent {
	type key struct{ session, body string }
	at := map[key]int{}
	out := make([]inboxEvent, 0, len(events))
	for _, e := range events {
		if e.Kind == "error" {
			k := key{e.Session, e.Body}
			if i, ok := at[k]; ok {
				out[i].Count = max(out[i].Count, 1) + max(e.Count, 1)
				continue
			}
			at[k] = len(out)
		}
		out = append(out, e)
	}
	return out
}

// addIDs: ids in front of list, no duplicates, at most inboxIDsMax (the oldest go).
func addIDs(list, ids []string) []string {
	out := make([]string, 0, len(list)+len(ids))
	seen := map[string]bool{}
	for _, x := range append(slices.Clone(ids), list...) {
		if x != "" && !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	if len(out) > inboxIDsMax {
		out = out[:inboxIDsMax]
	}
	return out
}

// POST /api/inbox/state {op, ids, from, to}
//
//	dismiss {ids}: ×'d. An event leaves; any other id (a request, a panel's item) is remembered as gone.
//	quiet {ids}:   came in while being looked at: no red dot for them.
//	seen:          the inbox was opened: the red dot goes everywhere.
//	rename {from, to}: a panel's key changed: its gone / quiet ids move with it. The server does it itself when it
//	renames a panel (panelrename.go); this is for a page that finds it was missed.
func (s *Server) postInboxState(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Op   string   `json:"op"`
		IDs  []string `json:"ids"`
		From string   `json:"from"`
		To   string   `json:"to"`
	}
	if err := decode(r, &b); err != nil {
		httpError(w, 400, err.Error())
		return
	}
	st := &s.inboxSt
	st.mu.Lock()
	defer st.mu.Unlock()
	s.inboxStateLoadLocked()
	switch b.Op {
	case "dismiss":
		drop := map[string]bool{}
		for _, id := range b.IDs {
			drop[id] = true
		}
		var gone []string
		for _, id := range b.IDs {
			if !slices.ContainsFunc(st.d.Events, func(e inboxEvent) bool { return e.ID == id }) {
				gone = append(gone, id)
			}
		}
		st.d.Events = slices.DeleteFunc(st.d.Events, func(e inboxEvent) bool { return drop[e.ID] })
		st.d.Quiet = slices.DeleteFunc(st.d.Quiet, func(id string) bool { return drop[id] })
		st.d.Gone = addIDs(st.d.Gone, gone)
		s.dropNotices(func(n appNotice) bool { return drop[n.Item] }) // a panel's item ×'d: off the phone too
	case "quiet":
		st.d.Quiet = addIDs(st.d.Quiet, b.IDs)
	case "seen":
		st.d.SeenAt = time.Now().UnixMilli()
	case "rename":
		if b.From == "" || b.To == "" {
			httpError(w, 400, "need from and to")
			return
		}
		s.inboxStateRenameLocked(b.From, b.To)
	default:
		httpError(w, 400, "unknown op")
		return
	}
	s.inboxStateChangedLocked()
	writeJSON(w, map[string]any{"ok": true})
}

// inboxStateRenameLocked: ids of panel from's items become panel to's.
func (s *Server) inboxStateRenameLocked(from, to string) {
	pre, npre := "pan:"+from+":", "pan:"+to+":"
	for _, list := range [][]string{s.inboxSt.d.Gone, s.inboxSt.d.Quiet} {
		for i, id := range list {
			if rest, ok := strings.CutPrefix(id, pre); ok {
				list[i] = npre + rest
			}
		}
	}
}

// RenameInboxState: panelrename.go, before the panel's items move, so pages don't take them for new ones.
func (s *Server) RenameInboxState(from, to string) {
	s.inboxSt.mu.Lock()
	defer s.inboxSt.mu.Unlock()
	s.inboxStateLoadLocked()
	s.inboxStateRenameLocked(from, to)
	s.inboxStateChangedLocked()
}

// inboxErrorEvent: a session that failed in the middle of a turn (appwatch.go onSession).
func (s *Server) inboxErrorEvent(session, title, body string, muted bool) {
	now := time.Now().UnixMilli()
	s.addInboxEvent(inboxEvent{
		ID: "err:" + session + ":" + strconv.FormatInt(now, 10), Kind: "error", At: now,
		Session: session, Title: title, Body: body,
	}, muted)
}

// batteryAlert: Settings → Inbox → low battery (config.json batteryAlert; missing = on at 20%).
func (s *Server) batteryAlert() (on bool, percent int) {
	var c struct {
		BatteryAlert *struct {
			On      bool `json:"on"`
			Percent int  `json:"percent"`
		} `json:"batteryAlert"`
	}
	if s.Config != nil {
		_ = json.Unmarshal(s.Config.Get(), &c)
	}
	if c.BatteryAlert == nil {
		return true, 20
	}
	return c.BatteryAlert.On, c.BatteryAlert.Percent
}

// inboxBatteryCheck: one look at the battery. Fires once per discharge.
func (s *Server) inboxBatteryCheck(b awake.Battery) {
	on, line := s.batteryAlert()
	if !on || b.Percent < 0 {
		return
	}
	low := b.OnBattery && b.Percent <= line
	st := &s.inboxSt
	st.mu.Lock()
	s.inboxStateLoadLocked()
	fired := st.d.BatFired
	if !low {
		if fired {
			st.d.BatFired = false
			s.inboxStateChangedLocked()
		}
		st.mu.Unlock()
		return
	}
	if fired {
		st.mu.Unlock()
		return
	}
	st.d.BatFired = true
	st.mu.Unlock()
	now := time.Now().UnixMilli()
	s.addInboxEvent(inboxEvent{ID: "bat:" + strconv.FormatInt(now, 10), Kind: "battery", At: now, Percent: b.Percent}, false)
}

// startInboxWatch: the session watch that turns failures into events (appwatch.go) and the battery check, once
// per server, whether or not any page is open.
func (s *Server) startInboxWatch() {
	s.inboxSt.once.Do(func() {
		if s.Hub == nil {
			return
		}
		s.watch()
		go func() {
			for {
				s.inboxBatteryCheck(awake.ReadBattery())
				time.Sleep(time.Minute)
			}
		}()
	})
}
