package server

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/version"
	"github.com/gerdr-dev/gerdr/internal/work"
)

// The default panels (work/defaults.go) install in the background as Gerdr starts. The rail shows each as a spinning
// button in its place meanwhile (GET /api/work/panels "installing"; "panel_installs" tells pages to read it again), so
// a new user sees something is coming instead of finding a button that wasn't there. One that can't be downloaded says
// so on the same button: click to try again, or its menu to do without.

const defaultPanelRetry = 30 * time.Minute

type installingPanel struct {
	Key   string `json:"key"`
	Title string `json:"title"`
	// Error: the last try failed; it is tried again by itself later. Empty: being installed now.
	Error string `json:"error,omitempty"`
}

type defaultPanels struct {
	mu   sync.Mutex
	now  []installingPanel
	wake map[string]chan bool // by key, while one waits to be retried: true = the person doesn't want it
}

func (d *defaultPanels) list(project string) []installingPanel {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := []installingPanel{}
	for _, p := range d.now {
		if pr, _ := work.SplitKey(p.Key); pr == project {
			out = append(out, p)
		}
	}
	return out
}

// put shows p on the rail, or with gone takes it off.
func (d *defaultPanels) put(p installingPanel, gone bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	kept := []installingPanel{}
	for _, x := range d.now {
		if x.Key != p.Key {
			kept = append(kept, x)
		}
	}
	if !gone {
		kept = append(kept, p)
	}
	d.now = kept
}

// RunDefaultPanels installs the default panels this computer hasn't been given yet; returns when none is left.
func (s *Server) RunDefaultPanels(ctx context.Context) {
	if s.Work == nil {
		return
	}
	for _, d := range s.Work.PendingDefaults() {
		s.runDefaultPanel(ctx, d)
	}
}

func (s *Server) runDefaultPanel(ctx context.Context, d work.DefaultPanel) {
	p := installingPanel{Key: d.Key(), Title: d.Title}
	show := func(gone bool) {
		s.defPanels.put(p, gone)
		s.Hub.Broadcast("panel_installs", nil)
	}
	wake := make(chan bool, 1)
	s.defPanels.mu.Lock()
	if s.defPanels.wake == nil {
		s.defPanels.wake = map[string]chan bool{}
	}
	s.defPanels.wake[p.Key] = wake
	s.defPanels.mu.Unlock()
	defer func() {
		s.defPanels.mu.Lock()
		delete(s.defPanels.wake, p.Key)
		s.defPanels.mu.Unlock()
		show(true)
	}()
	for {
		p.Error = ""
		show(false)
		key, err := s.installDefault(ctx, d)
		if err == nil {
			s.Log.Info("panel: default panel installed", "key", key)
			// Mounted before its placeholder goes, so the button turns into one that works
			if _, err := s.mountWork(key); err != nil {
				s.Log.Warn("panel: mount default panel", "key", key, "err", err)
			}
			return
		}
		if ctx.Err() != nil {
			return
		}
		s.Log.Warn("panel: installing a default panel failed", "key", p.Key, "err", err)
		if errors.Is(err, work.ErrNeedsNewer) {
			return // nothing to do about it here: a newer Gerdr tries again as it starts
		}
		p.Error = err.Error()
		show(false)
		select {
		case <-ctx.Done():
			return
		case skip := <-wake:
			if skip {
				if err := s.Work.MarkOffered(d.Name); err != nil {
					s.Log.Warn("panel: default panel", "err", err)
				}
				return
			}
		case <-time.After(defaultPanelRetry):
		}
		// Installed by hand meanwhile
		pending := false
		for _, x := range s.Work.PendingDefaults() {
			pending = pending || x.Name == d.Name
		}
		if !pending {
			return
		}
	}
}

// installDefault tries a few times before it counts as failed: at login the network often comes up after Gerdr.
func (s *Server) installDefault(ctx context.Context, d work.DefaultPanel) (key string, err error) {
	for _, wait := range []time.Duration{0, 3 * time.Second, 10 * time.Second} {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(wait):
		}
		if d.Addon != "" {
			key, err = s.Work.InstallDefaultAddon(ctx, s.Addons, d)
		} else {
			key, err = s.Work.InstallDefault(ctx, d, version.Version)
		}
		if err == nil || errors.Is(err, work.ErrNeedsNewer) {
			return key, err
		}
	}
	return "", err
}

// retryDefaultPanel: the person clicked a failed one (skip: they don't want it). False when it isn't waiting.
func (s *Server) retryDefaultPanel(key string, skip bool) bool {
	s.defPanels.mu.Lock()
	defer s.defPanels.mu.Unlock()
	wake := s.defPanels.wake[key]
	if wake == nil {
		return false
	}
	for _, p := range s.defPanels.now {
		if p.Key == key && p.Error != "" {
			select {
			case wake <- skip:
			default: // clicked twice: the first counts
			}
			return true
		}
	}
	return false
}
